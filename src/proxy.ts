import { NextRequest, NextResponse } from 'next/server';
import { MAX_REQUEST_BODY_BYTES } from '@/app/lib/api-helpers';
import { MAX_ATTACHMENT_UPLOAD_BYTES } from '@/shared/chat-attachments';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * The single multipart exception to the JSON-only write boundary. It takes its
 * own, larger body cap; every other unsafe request stays JSON and 256 KB.
 */
const ATTACHMENT_UPLOAD_PATH = '/api/chat/attachments';

function parseLoopbackHost(rawHost: string | null): URL | null {
  if (!rawHost || /[\s,]/.test(rawHost)) return null;
  try {
    const parsed = new URL(`http://${rawHost}`);
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function deny(message: string, status = 403): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

export function proxy(request: NextRequest) {
  const requestHost = parseLoopbackHost(request.headers.get('host'));
  if (!requestHost) return deny('API access is restricted to the local BOZ origin');

  const fetchSite = request.headers.get('sec-fetch-site')?.toLowerCase();
  if (fetchSite === 'cross-site') return deny('Cross-site API requests are not allowed');

  const originHeader = request.headers.get('origin');
  if (originHeader) {
    if (originHeader === 'null') return deny('Opaque origins are not allowed');
    try {
      const origin = new URL(originHeader);
      const originHost = parseLoopbackHost(origin.host);
      if (!originHost || origin.protocol !== request.nextUrl.protocol || origin.host.toLowerCase() !== requestHost.host.toLowerCase()) {
        return deny('Request origin does not match the local BOZ origin');
      }
    } catch {
      return deny('Request origin is invalid');
    }
  } else if (UNSAFE_METHODS.has(request.method) && fetchSite) {
    return deny('Browser API writes require a same-origin Origin header');
  }

  const isAttachmentUpload =
    request.method === 'POST' && request.nextUrl.pathname === ATTACHMENT_UPLOAD_PATH;

  const declaredLength = request.headers.get('content-length');
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) return deny('Invalid Content-Length', 400);
    const maxBytes = isAttachmentUpload ? MAX_ATTACHMENT_UPLOAD_BYTES : MAX_REQUEST_BODY_BYTES;
    if (parsedLength > maxBytes) return deny('Request body is too large', 413);
  }

  // `request.body` alone is not a reliable signal: NextRequest can expose a
  // body stream for a bodiless DELETE. A real body always carries framing
  // (length/chunking) or a media type, so require one of those before
  // enforcing the type. This keeps bodyless writes working without letting a
  // form-encoded cross-site post slip past the media-type gate.
  const declaresBody =
    (declaredLength !== null && declaredLength !== '0') ||
    request.headers.has('transfer-encoding') ||
    (request.body !== null && request.headers.has('content-type'));
  if (UNSAFE_METHODS.has(request.method) && declaresBody) {
    const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
    const requiredType = isAttachmentUpload ? 'multipart/form-data' : 'application/json';
    if (mediaType !== requiredType) return deny(`Content-Type must be ${requiredType}`, 415);
  }

  return NextResponse.next();
}

export const config = {
  matcher: '/api/:path*',
};
