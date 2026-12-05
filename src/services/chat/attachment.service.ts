// ─── services/chat/attachment.service.ts ────────────────────────────────────
// Durable storage for composer attachments.
//
// Files live under the per-user BOZ config dir (`~/.boz/attachments`), never in
// the repository or the packaged app: they are user data, and the transcript
// keeps only their small reference. Every id is a fresh UUID, so resolving one
// can never escape the store. Images are sniffed before they are accepted, and
// only text-like files are decoded for the model prompt.

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  attachmentKindFor,
  isChatAttachmentId,
  isSupportedImageMediaType,
  isTextLikeAttachment,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_TEXT_CHARS,
  MAX_ATTACHMENT_TEXT_TOTAL_CHARS,
  normalizeAttachmentMediaType,
  parseChatAttachmentRef,
  sanitizeAttachmentName,
  type ChatAttachmentContent,
  type ChatAttachmentRef,
  type ChatImageMediaType,
} from '@/shared/chat-attachments';
import { ensureConfigDir } from '@/utils/env-dir';

const ATTACHMENTS_DIR_NAME = 'attachments';
const META_VERSION = 1;

interface StoredAttachmentMeta extends ChatAttachmentRef {
  version: typeof META_VERSION;
  createdAt: number;
}

function attachmentsDir(): string {
  const dir = join(ensureConfigDir(), ATTACHMENTS_DIR_NAME);
  // Created lazily by save/read callers; `read` tolerates a missing directory.
  return dir;
}

async function ensureAttachmentsDir(): Promise<string> {
  const dir = attachmentsDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function metaPath(dir: string, id: string): string {
  return join(dir, `${id}.json`);
}

function blobPath(dir: string, id: string): string {
  return join(dir, `${id}.bin`);
}

/** Signature check so a mislabeled file is never forwarded as an image. */
export function sniffImageMediaType(bytes: Uint8Array): ChatImageMediaType | null {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 6) {
    const head = String.fromCharCode(...bytes.subarray(0, 6));
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  }
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp';
  }
  return null;
}

export class AttachmentPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AttachmentPayloadError';
  }
}

/**
 * Writes one uploaded file plus its metadata sidecar.
 * The media type is normalized, the name sanitized, and an image's declared
 * type must match its actual signature.
 */
export async function saveChatAttachment(input: {
  bytes: Uint8Array;
  name: string;
  mediaType: string;
}): Promise<ChatAttachmentRef> {
  if (input.bytes.byteLength === 0) throw new AttachmentPayloadError('Attachment is empty');
  if (input.bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new AttachmentPayloadError('Attachment is too large');
  }
  const mediaType = normalizeAttachmentMediaType(input.mediaType);
  if (isSupportedImageMediaType(mediaType)) {
    const sniffed = sniffImageMediaType(input.bytes);
    if (sniffed !== mediaType) {
      throw new AttachmentPayloadError('Image contents do not match the declared image type');
    }
  }

  const ref: ChatAttachmentRef = {
    id: randomUUID(),
    name: sanitizeAttachmentName(input.name),
    bytes: input.bytes.byteLength,
    mediaType,
    kind: attachmentKindFor(mediaType),
  };
  const meta: StoredAttachmentMeta = { ...ref, version: META_VERSION, createdAt: Date.now() };

  const dir = await ensureAttachmentsDir();
  const blob = blobPath(dir, ref.id);
  const metaFile = metaPath(dir, ref.id);
  try {
    await writeFile(blob, input.bytes, { mode: 0o600 });
    await writeFile(metaFile, JSON.stringify(meta), { mode: 0o600 });
  } catch (error) {
    await Promise.allSettled([unlink(blob), unlink(metaFile)]);
    throw error;
  }
  return ref;
}

/** Metadata only — used for text-budget decisions and previews. */
export async function readChatAttachmentMeta(id: string): Promise<ChatAttachmentRef | null> {
  if (!isChatAttachmentId(id)) return null;
  try {
    const raw = await readFile(metaPath(attachmentsDir(), id), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (record.version !== META_VERSION || record.id !== id) return null;
    const ref = parseChatAttachmentRef(record);
    return ref.id === id ? ref : null;
  } catch {
    return null;
  }
}

/** Verbatim stored bytes, checked against the metadata size. */
export async function readChatAttachmentBytes(id: string): Promise<Uint8Array | null> {
  const ref = await readChatAttachmentMeta(id);
  if (!ref) return null;
  try {
    const bytes = await readFile(blobPath(attachmentsDir(), id));
    if (bytes.byteLength !== ref.bytes) return null;
    return new Uint8Array(bytes);
  } catch {
    return null;
  }
}

export async function deleteChatAttachment(id: string): Promise<boolean> {
  if (!isChatAttachmentId(id)) return false;
  const dir = attachmentsDir();
  const results = await Promise.allSettled([
    unlink(blobPath(dir, id)),
    unlink(metaPath(dir, id)),
  ]);
  return results.some((result) => result.status === 'fulfilled');
}

/** UTF-8 decode bounded by `limit`, with a binary sniff on replacement noise. */
export function decodeAttachmentText(
  bytes: Uint8Array,
  limit = MAX_ATTACHMENT_TEXT_CHARS,
): { text: string; truncated: boolean } | null {
  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const replacementRatio = decoded.length === 0
    ? 0
    : (decoded.match(/\uFFFD/g)?.length ?? 0) / decoded.length;
  // A real text file can contain one stray bad byte; a binary file decoded as
  // UTF-8 is mostly replacement characters.
  if (replacementRatio > 0.01) return null;
  const text = decoded.replace(/\u0000/g, '');
  return { text: text.slice(0, limit), truncated: text.length > limit };
}

export interface LoadedAttachmentContents {
  entries: ChatAttachmentContent[];
  usedTextChars: number;
}

/**
 * Resolves stored refs into prompt-ready content.
 *
 * `includeImages` is the vision gate: when false, images stay as metadata so
 * the prompt can state the omission instead of pretending the model saw them.
 * Text is shared across the request through `maxTextChars`, so many large files
 * cannot balloon one provider call.
 */
export async function loadAttachmentContents(
  refs: readonly ChatAttachmentRef[],
  options: { includeImages: boolean; maxTextChars?: number },
): Promise<LoadedAttachmentContents> {
  const entries: ChatAttachmentContent[] = [];
  let remainingText = options.maxTextChars ?? MAX_ATTACHMENT_TEXT_TOTAL_CHARS;
  let usedTextChars = 0;

  for (const requested of refs) {
    const ref = await readChatAttachmentMeta(requested.id);
    if (!ref) continue;

    if (ref.kind === 'image') {
      if (!options.includeImages) {
        entries.push({ ref });
        continue;
      }
      const bytes = await readChatAttachmentBytes(ref.id);
      if (!bytes) continue;
      entries.push({ ref, base64: Buffer.from(bytes).toString('base64') });
      continue;
    }

    if (!isTextLikeAttachment(ref.mediaType, ref.name)) {
      entries.push({ ref });
      continue;
    }

    const bytes = await readChatAttachmentBytes(ref.id);
    if (!bytes) continue;
    const decoded = decodeAttachmentText(bytes, Math.min(MAX_ATTACHMENT_TEXT_CHARS, remainingText));
    if (!decoded) {
      entries.push({ ref });
      continue;
    }
    const taken = decoded.text.length;
    remainingText = Math.max(0, remainingText - taken);
    usedTextChars += taken;
    entries.push({
      ref,
      text: decoded.text,
      truncated: decoded.truncated || taken === 0,
    });
  }

  return { entries, usedTextChars };
}
