import { NextRequest } from 'next/server';
import { errorResponse } from '@/app/lib/api-helpers';
import {
  deleteChatAttachment,
  readChatAttachmentBytes,
  readChatAttachmentMeta,
} from '@/services/chat/attachment.service';

export const runtime = 'nodejs';

interface RouteContext {
  params: Promise<{ id: string }>;
}

function contentDisposition(kind: 'inline' | 'attachment', name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** Serves a stored attachment to the transcript and image lightbox. */
export async function GET(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const ref = await readChatAttachmentMeta(id);
  if (!ref) return errorResponse('Attachment not found', 404);

  const bytes = await readChatAttachmentBytes(id);
  if (!bytes) return errorResponse('Attachment not found', 404);

  const download = new URL(request.url).searchParams.get('download') === '1';
  // Only a supported image may render inline. Anything else (HTML, SVG,
  // PDF, ...) is forced to an octet-stream download so a stored file can
  // never execute script in the app's local origin.
  const inline = ref.kind === 'image' && !download;
  // Copy out of the Node Buffer's pool so the body is a plain ArrayBuffer,
  // which is what the DOM Response type accepts.
  const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': inline ? ref.mediaType : 'application/octet-stream',
      'Content-Length': String(bytes.byteLength),
      // Ids are UUIDs and bytes are immutable once written.
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', ref.name),
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** Removes an attachment the user detached before sending. */
export async function DELETE(_request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const removed = await deleteChatAttachment(id);
  if (!removed) return errorResponse('Attachment not found', 404);
  return new Response(null, { status: 204 });
}
