import { describe, expect, it } from 'vitest';
import {
  attachmentKindFor,
  buildAttachmentPrompt,
  formatAttachmentBytes,
  inferAttachmentMediaType,
  isChatAttachmentId,
  isTextLikeAttachment,
  MAX_CHAT_ATTACHMENTS,
  normalizeAttachmentMediaType,
  parseChatAttachmentRef,
  parseChatAttachmentRefs,
  sanitizeAttachmentName,
  supportsImageInput,
  type ChatAttachmentContent,
  type ChatAttachmentRef,
} from '../src/shared/chat-attachments';

const ID = '3f2b8c1e-5a7d-4c9b-8e1f-2a3b4c5d6e7f';

function ref(overrides: Partial<ChatAttachmentRef> = {}): ChatAttachmentRef {
  return {
    id: ID,
    name: 'data.csv',
    bytes: 128,
    mediaType: 'text/csv',
    kind: 'file',
    ...overrides,
  };
}

describe('attachment contract', () => {
  it('normalizes media types and infers common extensions', () => {
    expect(normalizeAttachmentMediaType('IMAGE/PNG; charset=binary')).toBe('image/png');
    expect(normalizeAttachmentMediaType('not a type')).toBe('application/octet-stream');
    expect(normalizeAttachmentMediaType(undefined)).toBe('application/octet-stream');
    expect(inferAttachmentMediaType('prices.CSV')).toBe('text/csv');
    expect(inferAttachmentMediaType('notes.md')).toBe('text/markdown');
    expect(inferAttachmentMediaType('photo.webp')).toBe('image/webp');
    expect(inferAttachmentMediaType('unknown-extension.zzz')).toBe('application/octet-stream');
  });

  it('sanitizes names without allowing path separators', () => {
    expect(sanitizeAttachmentName('..\\secret/report.csv')).toBe('.._secret_report.csv');
    expect(sanitizeAttachmentName('   ')).toBe('attachment');
  });

  it('classifies text-like files and images separately', () => {
    expect(isTextLikeAttachment('text/plain', 'a.txt')).toBe(true);
    expect(isTextLikeAttachment('application/json', 'a.json')).toBe(true);
    expect(isTextLikeAttachment('application/octet-stream', 'query.sql')).toBe(true);
    expect(isTextLikeAttachment('application/octet-stream', 'archive.zip')).toBe(false);
    expect(attachmentKindFor('image/png')).toBe('image');
    expect(attachmentKindFor('application/pdf')).toBe('file');
  });

  it('gates native image input conservatively per provider', () => {
    expect(supportsImageInput('offline', 'llava')).toBe(false);
    expect(supportsImageInput('anthropic', 'claude-sonnet-4')).toBe(true);
    expect(supportsImageInput('anthropic', 'claude-2.1')).toBe(false);
    expect(supportsImageInput('openai', 'gpt-4o')).toBe(true);
    expect(supportsImageInput('openai', 'gpt-3.5-turbo')).toBe(false);
    expect(supportsImageInput('custom', 'llama-4-scout')).toBe(true);
    expect(supportsImageInput('custom', 'plain-text-model')).toBe(false);
  });

  it('accepts only well-formed references', () => {
    const parsed = parseChatAttachmentRef(ref());
    expect(parsed).toEqual(ref());
    expect(isChatAttachmentId(ID)).toBe(true);
    expect(() => parseChatAttachmentRef(ref({ id: '../../etc/passwd' }))).toThrow(/invalid id/);
    expect(() => parseChatAttachmentRef(ref({ kind: 'image' }))).toThrow(/kind does not match/);
    expect(() => parseChatAttachmentRef(ref({ bytes: -1 }))).toThrow(/invalid size/);
    expect(() => parseChatAttachmentRef(ref({ bytes: 11 * 1024 * 1024 }))).toThrow(/exceeds/);
    expect(() => parseChatAttachmentRefs(Array.from({ length: MAX_CHAT_ATTACHMENTS + 1 }, () => ref())))
      .toThrow(new RegExp(String(MAX_CHAT_ATTACHMENTS)));
    expect(parseChatAttachmentRefs(undefined)).toBeUndefined();
  });

  it('formats sizes for the rail and prompt', () => {
    expect(formatAttachmentBytes(0)).toBe('0 B');
    expect(formatAttachmentBytes(1024)).toBe('1.0 KB');
    expect(formatAttachmentBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('renders text files inline and passes supported images natively', () => {
    const entries: ChatAttachmentContent[] = [
      { ref: ref(), text: 'date,close\n2026-01-02,101.5', truncated: false },
      {
        ref: ref({ id: 'f4a1b2c3-d4e5-4f60-8a7b-9c0d1e2f3a4b', name: 'chart.png', mediaType: 'image/png', kind: 'image', bytes: 2048 }),
        base64: 'AAAA',
      },
    ];
    const prompt = buildAttachmentPrompt(entries, { imageSupport: true });
    expect(prompt.text).toContain('date,close');
    expect(prompt.text).toContain('included below as image 1');
    expect(prompt.images).toEqual([{ mediaType: 'image/png', base64: 'AAAA' }]);
  });

  it('states the omission when an image cannot be sent natively', () => {
    const image = ref({
      id: 'f4a1b2c3-d4e5-4f60-8a7b-9c0d1e2f3a4b',
      name: 'chart.png',
      mediaType: 'image/png',
      kind: 'image',
      bytes: 2048,
    });
    const prompt = buildAttachmentPrompt([{ ref: image }], { imageSupport: false });
    expect(prompt.text).toContain('accepts text only');
    expect(prompt.text).toContain('pixels are not included');
    expect(prompt.images).toEqual([]);
  });

  it('does not blame the model when an earlier image is simply not re-sent', () => {
    const image = ref({
      id: 'f4a1b2c3-d4e5-4f60-8a7b-9c0d1e2f3a4b',
      name: 'chart.png',
      mediaType: 'image/png',
      kind: 'image',
      bytes: 2048,
    });
    const prompt = buildAttachmentPrompt([{ ref: image }], {
      imageSupport: true,
      imageContext: 'history',
    });
    expect(prompt.text).toContain('earlier turn');
    expect(prompt.text).toContain('not re-sent');
    expect(prompt.text).not.toContain('accepts text only');
    expect(prompt.images).toEqual([]);
  });

  it('explains binary omissions instead of pretending the file was read', () => {
    const prompt = buildAttachmentPrompt(
      [{ ref: ref({ name: 'archive.zip', mediaType: 'application/zip' }) }],
      { imageSupport: false },
    );
    expect(prompt.text).toContain('contents were not included');
  });
});
