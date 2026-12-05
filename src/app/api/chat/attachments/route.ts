import { NextRequest } from 'next/server';
import { errorResponse, jsonResponse } from '@/app/lib/api-helpers';
import {
  inferAttachmentMediaType,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_UPLOAD_BYTES,
  normalizeAttachmentMediaType,
} from '@/shared/chat-attachments';
import {
  AttachmentPayloadError,
  saveChatAttachment,
} from '@/services/chat/attachment.service';

export const runtime = 'nodejs';

/**
 * Accepts one composer attachment as multipart form data.
 *
 * The local API proxy caps ordinary JSON bodies at 256 KB; this route is the
 * only multipart exception and enforces its own, file-sized cap here as well.
 * A declared Content-Length is required so a chunked body cannot bypass the
 * proxy's bound.
 */
export async function POST(request: NextRequest) {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== 'multipart/form-data') {
    return errorResponse('Content-Type must be multipart/form-data', 415);
  }

  const declaredLength = request.headers.get('content-length');
  if (declaredLength === null) {
    return errorResponse('Content-Length is required for uploads', 411);
  }
  const length = Number(declaredLength);
  if (!Number.isSafeInteger(length) || length < 0) {
    return errorResponse('Invalid Content-Length', 400);
  }
  if (length > MAX_ATTACHMENT_UPLOAD_BYTES) {
    return errorResponse(`Attachment exceeds ${MAX_ATTACHMENT_BYTES} bytes`, 413);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return errorResponse('Upload body is not valid multipart form data', 400);
  }

  const file = form.get('file');
  if (!(file instanceof File)) {
    return errorResponse('Upload must include a file field', 400);
  }
  if (file.size === 0) {
    return errorResponse('Attachment is empty', 400);
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return errorResponse(`Attachment exceeds ${MAX_ATTACHMENT_BYTES} bytes`, 413);
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return errorResponse('Could not read the uploaded file', 400);
  }
  if (bytes.byteLength !== file.size) {
    return errorResponse('Uploaded file was truncated', 400);
  }

  const declaredType = normalizeAttachmentMediaType(file.type);
  const mediaType = declaredType === 'application/octet-stream'
    ? inferAttachmentMediaType(file.name)
    : declaredType;

  try {
    const ref = await saveChatAttachment({
      bytes,
      name: file.name || 'attachment',
      mediaType,
    });
    return jsonResponse(ref, 201);
  } catch (error) {
    if (error instanceof AttachmentPayloadError) {
      return errorResponse(error.message, 400);
    }
    console.error('Failed to store chat attachment', error);
    return errorResponse('Could not store the attachment', 500);
  }
}
