import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AttachmentPayloadError,
  decodeAttachmentText,
  deleteChatAttachment,
  loadAttachmentContents,
  readChatAttachmentBytes,
  readChatAttachmentMeta,
  saveChatAttachment,
} from '../src/services/chat/attachment.service';

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

describe('chat attachment store', () => {
  let directory: string;
  const originalConfigDir = process.env.BOZ_CONFIG_DIR;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'boz-attachments-'));
    process.env.BOZ_CONFIG_DIR = directory;
  });

  afterEach(async () => {
    if (originalConfigDir === undefined) delete process.env.BOZ_CONFIG_DIR;
    else process.env.BOZ_CONFIG_DIR = originalConfigDir;
    await rm(directory, { recursive: true, force: true });
  });

  it('stores a file with a metadata sidecar and reads it back', async () => {
    const saved = await saveChatAttachment({
      bytes: Buffer.from('date,close\n2026-01-02,101.5'),
      name: '../prices.csv',
      mediaType: 'text/csv',
    });

    expect(saved).toMatchObject({
      name: '.._prices.csv',
      mediaType: 'text/csv',
      kind: 'file',
    });
    expect(saved.id).toMatch(/^[0-9a-f-]{36}$/i);

    const names = await readdir(join(directory, 'attachments'));
    expect(names).toContain(`${saved.id}.bin`);
    expect(names).toContain(`${saved.id}.json`);

    await expect(readChatAttachmentMeta(saved.id)).resolves.toEqual(saved);
    const bytes = await readChatAttachmentBytes(saved.id);
    expect(bytes).not.toBeNull();
    expect(Buffer.from(bytes!).toString('utf8')).toContain('101.5');
  });

  it('requires an image signature to match its declared type', async () => {
    await expect(saveChatAttachment({
      bytes: PNG,
      name: 'chart.png',
      mediaType: 'image/png',
    })).resolves.toMatchObject({ kind: 'image', mediaType: 'image/png' });

    await expect(saveChatAttachment({
      bytes: JPEG,
      name: 'pretend.png',
      mediaType: 'image/png',
    })).rejects.toBeInstanceOf(AttachmentPayloadError);

    await expect(saveChatAttachment({
      bytes: new Uint8Array(),
      name: 'empty.txt',
      mediaType: 'text/plain',
    })).rejects.toBeInstanceOf(AttachmentPayloadError);
  });

  it('decodes text but refuses binary payloads', () => {
    expect(decodeAttachmentText(Buffer.from('hello, world'))).toEqual({ text: 'hello, world', truncated: false });
    expect(decodeAttachmentText(Buffer.from('abcdef'), 3)).toEqual({ text: 'abc', truncated: true });
    const binary = Uint8Array.from([0xff, 0xfe, 0xfd, 0xfc, 0xfb, 0xfa, 0x00, 0x00]);
    expect(decodeAttachmentText(binary)).toBeNull();
  });

  it('loads current text under a shared budget and keeps image bytes behind the gate', async () => {
    const csv = await saveChatAttachment({
      bytes: Buffer.from('date,close\n2026-01-02,101.5'),
      name: 'prices.csv',
      mediaType: 'text/csv',
    });
    const image = await saveChatAttachment({ bytes: PNG, name: 'chart.png', mediaType: 'image/png' });

    const loaded = await loadAttachmentContents([csv, image], {
      includeImages: false,
      maxTextChars: 10,
    });
    expect(loaded.usedTextChars).toBe(10);
    expect(loaded.entries[0]).toMatchObject({ ref: csv, text: 'date,close', truncated: true });
    expect(loaded.entries[1].ref).toEqual(image);
    expect(loaded.entries[1].base64).toBeUndefined();

    const withImage = await loadAttachmentContents([image], { includeImages: true });
    expect(withImage.entries[0].base64).toBe(Buffer.from(PNG).toString('base64'));
  });

  it('ignores unknown ids and deletes stored copies', async () => {
    const saved = await saveChatAttachment({
      bytes: Buffer.from('hello'),
      name: 'hello.txt',
      mediaType: 'text/plain',
    });
    const loaded = await loadAttachmentContents(
      [{ ...saved, id: '00000000-0000-4000-8000-000000000000' }],
      { includeImages: false },
    );
    expect(loaded.entries).toEqual([]);

    await expect(deleteChatAttachment(saved.id)).resolves.toBe(true);
    await expect(readChatAttachmentMeta(saved.id)).resolves.toBeNull();
    await expect(deleteChatAttachment('../../etc/passwd')).resolves.toBe(false);
  });
});
