import { NextResponse } from 'next/server';
import {
  ChatAttachmentValidationError,
  parseChatAttachmentRefs,
  type ChatAttachmentRef,
} from '@/shared/chat-attachments';

export const MAX_REQUEST_BODY_BYTES = 256 * 1024;
export const MAX_CHAT_MESSAGE_CHARS = 16_000;
export const MAX_CHAT_HISTORY_MESSAGES = 20;
export const MAX_CHAT_MODEL_CHARS = 256;
export const MAX_CHAT_CONTINUE_CHARS = 24_000;
/** A conversation id is opaque and client-generated; keep it short and flat. */
export const MAX_CHAT_SESSION_ID_CHARS = 200;
export const MAX_CHAT_INTERRUPTED_THOUGHTS = 20;
export const MAX_CHAT_INTERRUPTED_TEXT_CHARS = 4_000;
export const MAX_CHAT_TITLE_MESSAGES = 2;
export const MAX_CHAT_TITLE_MESSAGE_CHARS = 4_000;

export class InvalidJsonBodyError extends Error {
  constructor() {
    super('Invalid JSON body');
    this.name = 'InvalidJsonBodyError';
  }
}

export class PayloadTooLargeError extends Error {
  constructor() {
    super(`Request body exceeds ${MAX_REQUEST_BODY_BYTES} bytes`);
    this.name = 'PayloadTooLargeError';
  }
}

export class UnsupportedMediaTypeError extends Error {
  constructor() {
    super('Content-Type must be application/json');
    this.name = 'UnsupportedMediaTypeError';
  }
}

export class InvalidRequestBodyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidRequestBodyError';
  }
}

export function jsonResponse(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

export function errorResponse(message: string, status = 500) {
  return NextResponse.json({ error: message }, { status });
}

export async function parseBody<T>(request: Request): Promise<T> {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') throw new UnsupportedMediaTypeError();

  const declaredLength = request.headers.get('content-length');
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) throw new InvalidJsonBodyError();
    if (parsedLength > MAX_REQUEST_BODY_BYTES) throw new PayloadTooLargeError();
  }

  const reader = request.body?.getReader();
  if (!reader) throw new InvalidJsonBodyError();

  const chunks: Uint8Array[] = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    received += value.byteLength;
    if (received > MAX_REQUEST_BODY_BYTES) {
      await reader.cancel();
      throw new PayloadTooLargeError();
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as T;
  } catch {
    throw new InvalidJsonBodyError();
  }
}

export interface ChatInterruptedContext {
  status: 'error' | 'interrupted' | 'cancelled';
  question: string;
  thoughts: string[];
  partial: string;
}

export interface ChatRequestBody {
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string; attachments?: ChatAttachmentRef[] }>;
  /** Files the user attached to this turn. */
  attachments?: ChatAttachmentRef[];
  model?: string;
  /**
   * The client's conversation id. Providers that key a free-tier allowance by
   * session need one identity per conversation, and the client already owns
   * that identity; deriving it server-side from the transcript is only a
   * fallback for callers that send none.
   */
  sessionId?: string;
  /** Unfinished answer text a Continue resumes instead of re-answering. */
  continueFrom?: string;
  /** Work a cut-off generation left behind, so this one continues it. */
  interrupted?: ChatInterruptedContext;
}

export interface ChatTitleRequestBody {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  model?: string;
  existingTitles?: string[];
}

function parseAttachmentsField(value: unknown, label: string): ChatAttachmentRef[] | undefined {
  try {
    return parseChatAttachmentRefs(value);
  } catch (error) {
    if (error instanceof ChatAttachmentValidationError) {
      throw new InvalidRequestBodyError(`${label}: ${error.message}`);
    }
    throw error;
  }
}

export function validateChatRequestBody(body: unknown): ChatRequestBody {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new InvalidRequestBodyError('Request body must be an object');
  }

  const candidate = body as Record<string, unknown>;
  const attachments = parseAttachmentsField(candidate.attachments, 'Attachments');
  if (
    typeof candidate.message !== 'string' ||
    (!candidate.message.trim() && !attachments?.length)
  ) {
    throw new InvalidRequestBodyError('Message is required');
  }
  if (candidate.message.length > MAX_CHAT_MESSAGE_CHARS) {
    throw new InvalidRequestBodyError(`Message exceeds ${MAX_CHAT_MESSAGE_CHARS} characters`);
  }

  let history: ChatRequestBody['history'];
  if (candidate.history !== undefined) {
    if (!Array.isArray(candidate.history) || candidate.history.length > MAX_CHAT_HISTORY_MESSAGES) {
      throw new InvalidRequestBodyError(`History must contain at most ${MAX_CHAT_HISTORY_MESSAGES} messages`);
    }
    history = candidate.history.map((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new InvalidRequestBodyError('History entries must be objects');
      }
      const message = entry as Record<string, unknown>;
      if ((message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string') {
        throw new InvalidRequestBodyError('History entries require a valid role and string content');
      }
      if (message.content.length > MAX_CHAT_MESSAGE_CHARS) {
        throw new InvalidRequestBodyError(`History content exceeds ${MAX_CHAT_MESSAGE_CHARS} characters`);
      }
      const attachments = parseAttachmentsField(message.attachments, `History message ${index + 1}`);
      return {
        role: message.role,
        content: message.content,
        ...(attachments?.length ? { attachments } : {}),
      };
    });
  }

  let model: string | undefined;
  if (candidate.model !== undefined) {
    if (typeof candidate.model !== 'string' || candidate.model.length > MAX_CHAT_MODEL_CHARS || /[\r\n\0]/.test(candidate.model)) {
      throw new InvalidRequestBodyError('Model is invalid');
    }
    model = candidate.model.trim() || undefined;
  }

  let sessionId: string | undefined;
  if (candidate.sessionId !== undefined) {
    if (
      typeof candidate.sessionId !== 'string' ||
      candidate.sessionId.length > MAX_CHAT_SESSION_ID_CHARS ||
      /[\r\n\0]/.test(candidate.sessionId)
    ) {
      throw new InvalidRequestBodyError('Session id is invalid');
    }
    sessionId = candidate.sessionId.trim() || undefined;
  }

  let continueFrom: string | undefined;
  if (candidate.continueFrom !== undefined) {
    if (
      typeof candidate.continueFrom !== 'string' ||
      candidate.continueFrom.length > MAX_CHAT_CONTINUE_CHARS ||
      candidate.continueFrom.trim().length === 0
    ) {
      throw new InvalidRequestBodyError(`Continue text must be a non-empty string of at most ${MAX_CHAT_CONTINUE_CHARS} characters`);
    }
    continueFrom = candidate.continueFrom;
  }

  let interrupted: ChatRequestBody['interrupted'];
  if (candidate.interrupted !== undefined) {
    const raw = candidate.interrupted;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new InvalidRequestBodyError('Interrupted context must be an object');
    }
    const entry = raw as Record<string, unknown>;
    const status = entry.status;
    if (status !== 'error' && status !== 'interrupted' && status !== 'cancelled') {
      throw new InvalidRequestBodyError('Interrupted context requires a valid status');
    }
    const readText = (value: unknown, label: string): string => {
      if (value === undefined) return '';
      if (typeof value !== 'string' || value.length > MAX_CHAT_INTERRUPTED_TEXT_CHARS) {
        throw new InvalidRequestBodyError(`Interrupted ${label} exceeds ${MAX_CHAT_INTERRUPTED_TEXT_CHARS} characters`);
      }
      return value;
    };
    const thoughtsRaw = entry.thoughts ?? [];
    if (!Array.isArray(thoughtsRaw) || thoughtsRaw.length > MAX_CHAT_INTERRUPTED_THOUGHTS) {
      throw new InvalidRequestBodyError(`Interrupted thoughts must contain at most ${MAX_CHAT_INTERRUPTED_THOUGHTS} entries`);
    }
    const thoughts = thoughtsRaw.map((t) => {
      if (typeof t !== 'string' || t.length > MAX_CHAT_INTERRUPTED_TEXT_CHARS) {
        throw new InvalidRequestBodyError(`Interrupted thought exceeds ${MAX_CHAT_INTERRUPTED_TEXT_CHARS} characters`);
      }
      return t.trim();
    }).filter(Boolean);

    const question = readText(entry.question, 'question');
    const partial = readText(entry.partial, 'partial');
    if (question || thoughts.length || partial) {
      interrupted = { status, question, thoughts, partial };
    }
  }

  return {
    message: candidate.message.trim(),
    history,
    attachments: attachments?.length ? attachments : undefined,
    model,
    sessionId,
    continueFrom,
    interrupted,
  };
}

export function validateChatTitleRequestBody(body: unknown): ChatTitleRequestBody {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new InvalidRequestBodyError('Request body must be an object');
  }

  const candidate = body as Record<string, unknown>;
  if (!Array.isArray(candidate.messages) || candidate.messages.length === 0 || candidate.messages.length > MAX_CHAT_TITLE_MESSAGES) {
    throw new InvalidRequestBodyError(`Title requests must contain between 1 and ${MAX_CHAT_TITLE_MESSAGES} messages`);
  }

  const messages = candidate.messages.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new InvalidRequestBodyError('Title messages must be objects');
    }
    const message = entry as Record<string, unknown>;
    if ((message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string') {
      throw new InvalidRequestBodyError('Title messages require a valid role and string content');
    }
    if (!message.content.trim() || message.content.length > MAX_CHAT_TITLE_MESSAGE_CHARS) {
      throw new InvalidRequestBodyError(`Title message content must be non-empty and at most ${MAX_CHAT_TITLE_MESSAGE_CHARS} characters`);
    }
    return { role: message.role as 'user' | 'assistant', content: message.content.trim() };
  });

  let model: string | undefined;
  if (candidate.model !== undefined) {
    if (typeof candidate.model !== 'string' || candidate.model.length > MAX_CHAT_MODEL_CHARS || /[\r\n\0]/.test(candidate.model)) {
      throw new InvalidRequestBodyError('Model is invalid');
    }
    model = candidate.model.trim() || undefined;
  }

  let existingTitles: string[] | undefined;
  if (candidate.existingTitles !== undefined) {
    if (!Array.isArray(candidate.existingTitles) || candidate.existingTitles.length > 20) {
      throw new InvalidRequestBodyError('Existing titles must be an array of at most 20 titles');
    }
    existingTitles = candidate.existingTitles
      .filter((t): t is string => typeof t === 'string')
      .map((t) => t.replace(/\s+/g, ' ').trim().slice(0, 60))
      .filter(Boolean)
      .slice(0, 20);
    if (existingTitles.length === 0) existingTitles = undefined;
  }

  return { messages, model, existingTitles };
}

export function requestBodyErrorResponse(error: unknown): NextResponse | null {
  if (error instanceof PayloadTooLargeError) return errorResponse(error.message, 413);
  if (error instanceof UnsupportedMediaTypeError) return errorResponse(error.message, 415);
  if (error instanceof InvalidJsonBodyError || error instanceof InvalidRequestBodyError) {
    return errorResponse(error.message, 400);
  }
  return null;
}
