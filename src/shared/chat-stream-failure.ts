import type { LlmFailure } from './llm-retry';

export type ChatStreamFailureCode =
  | 'busy'
  | 'provider_authentication'
  | 'provider_setup'
  | 'timeout'
  | 'service_unavailable'
  | 'connection_interrupted'
  | 'execution_limit'
  | 'unknown';

export interface ChatStreamFailure {
  status?: number;
  /**
   * Either one of {@link ChatStreamFailureCode} (our own vocabulary) or a raw
   * provider code. {@link classifyChatStreamFailure} prefers a known code and
   * otherwise falls back to status and message heuristics.
   */
  code?: string;
  message?: string;
}

export interface PausedChatResponseOptions {
  partialContent?: string;
  completedResearch?: boolean;
  failure: ChatStreamFailure;
}

const KNOWN_FAILURE_CODES = new Set<ChatStreamFailureCode>([
  'busy',
  'provider_authentication',
  'provider_setup',
  'timeout',
  'service_unavailable',
  'connection_interrupted',
  'execution_limit',
  'unknown',
]);

function normalizedText(failure: ChatStreamFailure): string {
  return `${failure.code ?? ''} ${failure.message ?? ''}`.toLowerCase();
}

/**
 * How a normalized LLM failure maps onto the reader-facing vocabulary.
 *
 * This is the single translation point between the retry layer's taxonomy
 * (`src/shared/llm-retry.ts`) and what the user is told. Without it the same
 * failure would be classified twice — once accurately at the adapter, once
 * again by regex over a message string at the SSE boundary.
 */
const LLM_FAILURE_CODE_MAP: Readonly<Record<string, ChatStreamFailureCode>> = {
  RATE_LIMIT: 'busy',
  QUOTA: 'busy',
  SERVER: 'service_unavailable',
  TIMEOUT: 'timeout',
  TRANSPORT: 'connection_interrupted',
  EMPTY_RESPONSE: 'connection_interrupted',
  AUTH: 'provider_authentication',
  INVALID_REQUEST: 'provider_setup',
  CONTEXT_WINDOW_EXCEEDED: 'execution_limit',
  EXECUTION_LIMIT: 'execution_limit',
  UNKNOWN: 'unknown',
};

/**
 * Carry an already-classified `LlmFailure` into the stream-failure shape.
 *
 * The provider's own sentence travels with it, scrubbed first by
 * `redactFailureDetail`. A generic "connection or credentials need attention"
 * told the reader nothing they could act on; "401 Incorrect API key provided:
 * sk-***" tells them exactly which key and which account. The text is rendered
 * only through `describeChatStreamFailure`, which scrubs a second time, because
 * a client-built failure from an SSE payload must not be trusted either.
 */
export function chatStreamFailureFromLlmFailure(failure: LlmFailure): ChatStreamFailure {
  const detail = redactFailureDetail(failure.message);
  return {
    code: LLM_FAILURE_CODE_MAP[failure.code] ?? 'unknown',
    ...(failure.status === undefined ? {} : { status: failure.status }),
    ...(detail ? { message: detail } : {}),
  };
}

/** Longest provider sentence kept; the rest is elided. */
const DETAIL_LIMIT = 400;

/**
 * Scrub a provider error down to what is safe to show a reader.
 *
 * Two things must never cross into a chat bubble: a credential (provider
 * messages happily echo the key they rejected) and a stack frame (local paths,
 * implementation detail). Everything else is the real reason the request
 * failed, which is what the reader asked to see.
 *
 * Exported so tests can pin the patterns, and so any other boundary that
 * prints provider text can share them.
 */
export function redactFailureDetail(value: string | undefined): string {
  if (typeof value !== 'string') return '';

  const flat = value
    .split(/\r?\n/)
    .filter((line) => !/^\s*at\s/.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return '';

  const redacted = flat
    // "Authorization: Bearer sk-…" copied out of a request.
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***')
    // key=value pairs: query strings, JSON bodies, SDK hint text.
    .replace(
      /\b(api[-_]?key|access[-_]?token|auth[-_]?token|refresh[-_]?token|client[-_]?secret|secret|password)\b\s*[:=]\s*"?[^"&\s,}]{6,}/gi,
      '$1=***',
    )
    // Prefixed key formats: OpenAI/Anthropic (sk-), NVIDIA (nvapi-), Groq
    // (gsk-), GitHub tokens, OpenRouter (sk-or-v1-), xAI, Hugging Face.
    .replace(
      /\b(sk|nvapi|gsk|ghp|gho|ghs|ghu|github_pat|sk-or-v1|xai|hf|pk|rk)[-_][A-Za-z0-9_-]{6,}/gi,
      '$1-***',
    )
    // Google API keys.
    .replace(/AIza[A-Za-z0-9_-]{16,}/g, 'AIza***');

  return redacted.length > DETAIL_LIMIT ? `${redacted.slice(0, DETAIL_LIMIT).trimEnd()}…` : redacted;
}

export function classifyChatStreamFailure(failure: ChatStreamFailure): ChatStreamFailureCode {
  if (failure.code && KNOWN_FAILURE_CODES.has(failure.code as ChatStreamFailureCode)) {
    return failure.code as ChatStreamFailureCode;
  }

  // A code carried over from the LLM taxonomy is already decided upstream;
  // re-guessing it from the message text would only risk disagreeing with the
  // adapter that produced it.
  if (failure.code && LLM_FAILURE_CODE_MAP[failure.code]) {
    return LLM_FAILURE_CODE_MAP[failure.code];
  }

  const text = normalizedText(failure);

  if (
    failure.status === 429 ||
    /\b(rate.?limit|too many requests|concurrency limit|workload.*busy|provider_busy|busy)\b/.test(text)
  ) {
    return 'busy';
  }
  if (failure.status === 401 || failure.status === 403 || /\b(unauthori[sz]ed|forbidden|invalid api key|authentication)\b/.test(text)) {
    return 'provider_authentication';
  }
  if (/\b(no valid model|no .* (token|api key|endpoint|configured)|open settings|provider_setup)\b/.test(text)) {
    return 'provider_setup';
  }
  if (failure.status === 408 || /\b(timeout|timed out|deadline exceeded|etimedout|econnaborted)\b/.test(text)) {
    return 'timeout';
  }
  if (failure.status === 502 || failure.status === 503 || failure.status === 504 || /\b(service unavailable|bad gateway|gateway timeout|upstream)\b/.test(text)) {
    return 'service_unavailable';
  }
  if (/\b(max(imum)? (token|call|tool)|execution limit|context length|budget)\b/.test(text)) {
    return 'execution_limit';
  }
  if (/\b(failed to fetch|network.?error|connection (reset|refused|closed|interrupted)|econnreset|enotfound|eai_again)\b/.test(text)) {
    return 'connection_interrupted';
  }
  return 'unknown';
}

/**
 * What to do about a failure, independent of what caused it. Kept separate from
 * the cause so the provider's own sentence can lead without losing the action.
 */
const FAILURE_HINTS: Readonly<Record<ChatStreamFailureCode, string>> = {
  busy: 'Wait 15–30 seconds, then retry.',
  provider_authentication: 'Check Settings → Providers, then retry.',
  provider_setup: 'Open Settings → Providers, pick a reachable model, then retry.',
  timeout: 'Wait a moment, then retry.',
  service_unavailable: 'Wait a moment, then retry.',
  connection_interrupted: 'Wait a moment, then retry.',
  execution_limit: 'Retry with a narrower question.',
  unknown: 'Wait a moment, then retry.',
};

/** Fallback cause when the provider gave us no text to quote. */
const FAILURE_FALLBACKS: Readonly<Record<ChatStreamFailureCode, string>> = {
  busy: 'BOZ or its model provider is busy or rate-limited.',
  provider_authentication: 'The model provider rejected the request.',
  provider_setup: 'BOZ is not connected to a model yet.',
  timeout: 'The model or a data source timed out before final synthesis.',
  service_unavailable: 'The model or a data source is temporarily unavailable.',
  connection_interrupted: 'The connection to the model or data service was interrupted.',
  execution_limit: 'The analysis reached an execution limit before final synthesis.',
  unknown: 'The model could not finish the final response.',
};

/** Prefix the real status unless the provider already opened with it. */
function withHttpStatus(status: number | undefined, detail: string): string {
  if (status === undefined) return detail;
  if (new RegExp(`^\\s*(?:http\\s*)?${status}\\b`, 'i').test(detail)) return detail;
  return `HTTP ${status}: ${detail}`;
}

/**
 * Reader-facing explanation of a failed stream.
 *
 * The provider's own sentence is the explanation; the per-code hint follows it
 * only when the sentence does not already end in an instruction. This is the
 * single place failure text is composed, so the SSE payload, the paused chat
 * bubble, and the error toast all say the same thing.
 */
export function describeChatStreamFailure(failure: ChatStreamFailure): string {
  const code = classifyChatStreamFailure(failure);
  const hint = FAILURE_HINTS[code];
  const detail = redactFailureDetail(failure.message);

  if (!detail) return `${FAILURE_FALLBACKS[code]} ${hint}`;

  const lead = withHttpStatus(failure.status, detail);
  // Our own provider-setup sentence already says "Open Settings … then retry";
  // stacking the hint under it would repeat the same instruction twice.
  if (/\b(?:settings|retry|try again)\b/i.test(lead)) return lead;
  return `${/[.!?…]$/.test(lead) ? lead : `${lead}.`} ${hint}`;
}

/**
 * Turns a failed stream into a useful assistant message.
 *
 * The cause is whichever sentence the provider actually returned, scrubbed of
 * credentials first. The "nothing was removed" filler is gone: when no research
 * completed there is nothing to reassure the reader about, and when there was,
 * the retained-timeline line says it positively.
 */
export function buildPausedChatResponse({
  partialContent,
  completedResearch = false,
  failure,
}: PausedChatResponseOptions): string {
  const status = describeChatStreamFailure(failure);
  const preservedResearch = completedResearch
    ? '\n\nThe completed research timeline is retained below.'
    : '';
  const partial = partialContent?.trim();

  if (partial) {
    return `${partial}\n\n---\n\n**Response paused.** ${status}${preservedResearch}`;
  }

  return `**Response paused.** ${status}${preservedResearch}`;
}
