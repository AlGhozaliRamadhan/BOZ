import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '../src/app/api/chat/attachments/route';
import { GET as GET_ONE, DELETE as DELETE_ONE } from '../src/app/api/chat/attachments/[id]/route';

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

async function uploadRequest(file: File): Promise<NextRequest> {
  const form = new FormData();
  form.append('file', file, file.name);
  const encoded = new Response(form);
  const contentType = encoded.headers.get('content-type') ?? 'multipart/form-data';
  const body = await encoded.arrayBuffer();
  return new NextRequest('http://127.0.0.1:3000/api/chat/attachments', {
    method: 'POST',
    headers: {
      origin: 'http://127.0.0.1:3000',
      'content-type': contentType,
      'content-length': String(body.byteLength),
    },
    body,
  });
}

function context(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

describe('chat attachment routes', { concurrent: false }, () => {
  let directory: string;
  const originalConfigDir = process.env.BOZ_CONFIG_DIR;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'boz-attachment-route-'));
    process.env.BOZ_CONFIG_DIR = directory;
  });

  afterEach(async () => {
    if (originalConfigDir === undefined) delete process.env.BOZ_CONFIG_DIR;
    else process.env.BOZ_CONFIG_DIR = originalConfigDir;
    await rm(directory, { recursive: true, force: true });
  });

  it('stores an upload and serves non-images as downloads, never inline HTML', async () => {
    const response = await POST(await uploadRequest(
      new File(['<script>alert(1)</script>'], 'report.html', { type: 'text/html' }),
    ));
    expect(response.status).toBe(201);
    const ref = await response.json() as { id: string; kind: string; name: string };
    expect(ref).toMatchObject({ kind: 'file', name: 'report.html' });

    const served = await GET_ONE(
      new NextRequest(`http://127.0.0.1:3000/api/chat/attachments/${ref.id}`),
      context(ref.id),
    );
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('application/octet-stream');
    expect(served.headers.get('content-disposition')).toContain('attachment');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await served.text()).toContain('alert(1)');
  });

  it('serves supported images inline and deletes stored copies', async () => {
    const response = await POST(await uploadRequest(
      new File([PNG.buffer as ArrayBuffer], 'chart.png', { type: 'image/png' }),
    ));
    const ref = await response.json() as { id: string; kind: string };
    expect(ref.kind).toBe('image');

    const served = await GET_ONE(
      new NextRequest(`http://127.0.0.1:3000/api/chat/attachments/${ref.id}`),
      context(ref.id),
    );
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(served.headers.get('content-disposition')).toContain('inline');

    const removed = await DELETE_ONE(
      new NextRequest(`http://127.0.0.1:3000/api/chat/attachments/${ref.id}`, { method: 'DELETE' }),
      context(ref.id),
    );
    expect(removed.status).toBe(204);
    const missing = await GET_ONE(
      new NextRequest(`http://127.0.0.1:3000/api/chat/attachments/${ref.id}`),
      context(ref.id),
    );
    expect(missing.status).toBe(404);
  });
});
