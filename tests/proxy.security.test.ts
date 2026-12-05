import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '../src/proxy';
import { MAX_ATTACHMENT_UPLOAD_BYTES } from '../src/shared/chat-attachments';

function apiRequest(path: string, init: RequestInit & { host?: string } = {}): NextRequest {
  const { host = '127.0.0.1:3000', ...requestInit } = init;
  const headers = new Headers(requestInit.headers);
  headers.set('host', host);
  return new NextRequest(`http://127.0.0.1:3000${path}`, { ...requestInit, headers });
}

describe('local API proxy boundary', () => {
  it('rejects non-loopback Host headers', () => {
    expect(proxy(apiRequest('/api/settings', { host: 'attacker.example' })).status).toBe(403);
  });

  it('rejects cross-origin and opaque-origin writes', () => {
    const crossOrigin = apiRequest('/api/settings', {
      method: 'PUT',
      headers: { origin: 'http://evil.example', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(proxy(crossOrigin).status).toBe(403);

    const opaque = apiRequest('/api/chat', {
      method: 'POST',
      headers: { origin: 'null', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(proxy(opaque).status).toBe(403);
  });

  it('allows same-origin JSON and bodyless local requests', () => {
    const sameOrigin = apiRequest('/api/chat', {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:3000', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(proxy(sameOrigin).status).toBe(200);
    expect(proxy(apiRequest('/api/settings/test', { method: 'POST' })).status).toBe(200);
  });

  it('lets a bodiless DELETE reach its route without a media type', () => {
    const origin = 'http://127.0.0.1:3000';
    expect(proxy(apiRequest('/api/chat/attachments/abc', {
      method: 'DELETE',
      headers: { origin },
    })).status).toBe(200);
    expect(proxy(apiRequest('/api/chat/attachments/abc', {
      method: 'DELETE',
      headers: { origin, 'content-length': '0' },
    })).status).toBe(200);
    expect(proxy(apiRequest('/api/chat/attachments/abc', {
      method: 'DELETE',
      headers: { origin, 'content-type': 'text/plain', 'content-length': '1' },
      body: 'x',
    })).status).toBe(415);
  });

  it('rejects simple cross-origin text bodies before a route can spend provider quota', () => {
    const request = apiRequest('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{}',
    });
    expect(proxy(request).status).toBe(415);
  });

  it('permits multipart only on the attachment upload route', () => {
    const form = new FormData();
    form.append('file', new Blob(['hello']), 'hello.txt');
    const upload = apiRequest('/api/chat/attachments', {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:3000' },
      body: form,
    });
    expect(proxy(upload).status).toBe(200);

    const elsewhere = apiRequest('/api/chat/stream', {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:3000' },
      body: form,
    });
    expect(proxy(elsewhere).status).toBe(415);
  });

  it('caps uploads at the attachment limit and JSON elsewhere at 256 KB', () => {
    const oversizedUpload = apiRequest('/api/chat/attachments', {
      method: 'POST',
      headers: {
        origin: 'http://127.0.0.1:3000',
        'content-type': 'multipart/form-data; boundary=x',
        'content-length': String(MAX_ATTACHMENT_UPLOAD_BYTES + 1),
      },
    });
    expect(proxy(oversizedUpload).status).toBe(413);

    const oversizedJson = apiRequest('/api/chat/stream', {
      method: 'POST',
      headers: {
        origin: 'http://127.0.0.1:3000',
        'content-type': 'application/json',
        'content-length': String(256 * 1024 + 1),
      },
    });
    expect(proxy(oversizedJson).status).toBe(413);
  });
});
