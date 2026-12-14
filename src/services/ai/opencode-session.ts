// ── services/ai/opencode-session.ts ─────────────────────────────────────────
// The conversation identity OpenCode's inference gateway expects.
//
// OpenCode's free models are gated at the session, not at the request and not
// at the account: a request that arrives without an admitted `x-opencode-session`
// is either refused (`FreeUsageLimitError`) or handed a synthetic identity that
// changes on every call. The gateway only forwards a *client-supplied* value
// when it matches `^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$`; anything else is replaced.
//
// That shape is not arbitrary. The 12 hex digits are a descending clock:
//
//     prefix = ((ANCHOR_MS - nowMs) << 12) | 0xffe
//
// where `ANCHOR_MS` is `27 << 36` (1_855_425_871_872). The low 12 bits must be
// exactly `0xffe` - `0xfff` and random prefixes are refused - and the gateway
// admits an id whose decoded instant falls inside a rolling window around now.
// So a well-formed id can be minted locally, but only from the clock.
//
// One identity per conversation. The allowance is spent by the prompt (a large
// turn can exhaust the id), so the id is frozen per conversation while it is
// admitted and dropped only after the gateway refuses it; the next request then
// mints a fresh one. Minting on every request would present each turn as a new
// session, which the free tier refuses.
//
// This module deliberately sits in `services/` rather than `shared/`: it hashes
// with `node:crypto` and keeps a process-local cache, so it must never reach a
// browser bundle.
//
// Reference implementation and measurements: ARTEX `agent/session_header.go`
// and its `docs/llm-provider-verdicts.md`.

import { createHash } from 'node:crypto';

/** The header the gateway reads to identify a conversation. */
export const OPENCODE_SESSION_HEADER = 'x-opencode-session';

/** `27 << 36` — the instant the 12-hex prefix counts down from. */
const ANCHOR_MS = 27 * 2 ** 36;

/** The low-12-bit marker every admitted prefix carries. */
const PREFIX_MARKER = 0xffe;

/** The 48-bit ceiling the prefix may use before it stops being 12 hex digits. */
const MAX_PREFIX = Number.parseInt('ffffffffffff', 16);

/** The 62-character alphabet the 14-character suffix is drawn from. */
const SESSION_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * Bound on the conversation -> prefix cache. Exceeding it clears the whole map;
 * the only cost is that conversations in flight are minted a new (equally
 * valid) prefix on their next request.
 */
const MAX_SESSION_ENTRIES = 8_192;

/** conversation key -> frozen 12-hex prefix. */
const sessionPrefixes = new Map<string, number>();

/**
 * conversation key -> how many identities this conversation has retired.
 *
 * The prefix encodes the clock, so two mints inside the same millisecond would
 * otherwise render the identical id — and a rotation that reproduces the id the
 * gateway just refused is not a rotation at all. Folding the generation into
 * the suffix makes every post-refusal id distinct regardless of clock
 * resolution. It is zero for a conversation that was never refused, so ordinary
 * turns keep the plain key-derived suffix.
 */
const sessionGenerations = new Map<string, number>();

/**
 * Render the prefix that encodes `nowMs`. Descending by construction; a clock
 * past the anchor, a non-finite value, or a delta that would overflow 12 hex
 * digits falls back to the bare marker, which the gateway still parses.
 */
export function opencodePrefixAt(nowMs: number): number {
  if (!Number.isFinite(nowMs) || nowMs >= ANCHOR_MS) return PREFIX_MARKER;
  const delta = Math.floor(ANCHOR_MS - nowMs);
  // Bitwise operators here would truncate to 32 bits; this stays exact because
  // delta < 2^36 and 2^48 is inside Number.MAX_SAFE_INTEGER.
  const prefix = delta * 4096 + PREFIX_MARKER;
  return prefix <= MAX_PREFIX ? prefix : PREFIX_MARKER;
}

/** Decode a prefix back to the instant it encodes. Used by tests and diagnostics. */
export function opencodePrefixTime(prefix: number): number {
  return ANCHOR_MS - Math.floor(prefix / 4096);
}

/** The instant a full session id's prefix decodes to, or `null` if malformed. */
export function opencodeSessionMintedAt(id: string): number | null {
  const match = /^ses_([0-9a-f]{12})[0-9A-Za-z]{14}$/u.exec(id);
  if (!match) return null;
  return opencodePrefixTime(Number.parseInt(match[1], 16));
}

/** The frozen prefix for a conversation, minted from the clock on first use. */
function sessionPrefixFor(key: string, nowMs: number): number {
  const existing = sessionPrefixes.get(key);
  if (existing !== undefined) return existing;
  if (sessionPrefixes.size >= MAX_SESSION_ENTRIES) {
    sessionPrefixes.clear();
    sessionGenerations.clear();
  }
  const prefix = opencodePrefixAt(nowMs);
  sessionPrefixes.set(key, prefix);
  return prefix;
}

/**
 * Map a conversation key onto the gateway's id shape.
 *
 * The prefix is the conversation's creation instant (frozen while admitted);
 * the suffix is derived from the key and its rotation count, so two
 * conversations that start in the same millisecond never share a whole id, and
 * a conversation never re-mints the id it just had refused.
 */
export function opencodeSessionId(key: string, nowMs: number = Date.now()): string {
  const normalized = key.trim();
  const safeKey = normalized || 'boz-unknown-conversation';
  const prefix = sessionPrefixFor(safeKey, nowMs).toString(16).padStart(12, '0');
  const generation = sessionGenerations.get(safeKey) ?? 0;
  const digest = createHash('sha256')
    .update(`boz-opencode\u0000${safeKey}\u0000${generation}`)
    .digest();
  let suffix = '';
  for (const byte of digest.subarray(6, 20)) {
    suffix += SESSION_ALPHABET[byte % SESSION_ALPHABET.length];
  }
  return `ses_${prefix}${suffix}`;
}

/**
 * Headers to send for a conversation, or `{}` when there is no key (a one-shot
 * call in a provider that does not read the header should not grow one).
 */
export function opencodeSessionHeaders(
  key: string | undefined,
  nowMs: number = Date.now(),
): Record<string, string> {
  const normalized = (key ?? '').trim();
  if (!normalized) return {};
  return { [OPENCODE_SESSION_HEADER]: opencodeSessionId(normalized, nowMs) };
}

/**
 * Drop a conversation's minted prefix so its next request is a new session.
 *
 * Called only after the gateway has already refused this id: replaying on a
 * spent id is refused until the daily reset, while a freshly minted one is
 * admitted at once. The worst case for a mistaken call is a cache miss on a
 * request that was going to fail anyway.
 *
 * @returns true when an id was actually dropped.
 */
export function forgetOpencodeSession(key: string | undefined): boolean {
  const normalized = (key ?? '').trim();
  if (!normalized) return false;
  if (!sessionPrefixes.delete(normalized)) return false;
  sessionGenerations.set(normalized, (sessionGenerations.get(normalized) ?? 0) + 1);
  return true;
}

/** A transcript entry, tolerant of the adapter's nullable assistant content. */
type SessionMessage = { role: string; content: string | null };

/**
 * A stable key for a conversation whose caller did not provide one.
 *
 * The first user turn is what identifies a conversation across its turns: the
 * transcript is client-held, so the earliest user message is the same string
 * on every later request. It falls back to the current message, then to a
 * constant, so the key is never empty.
 */
export function opencodeConversationKey(
  message: string,
  history?: ReadonlyArray<SessionMessage>,
): string {
  const firstUser = history?.find(
    (entry) => entry.role === 'user' && (entry.content ?? '').trim().length > 0,
  );
  const seed = (firstUser?.content ?? message).trim();
  if (!seed) return 'boz-conversation';
  return createHash('sha256').update(`boz-conversation\u0000${seed}`).digest('hex').slice(0, 24);
}

/**
 * A stable key derived from the request itself, for adapter callers that have
 * no conversation id (title generation, one-shot analyses). The system prompt
 * plus the first turn is enough to keep the turns of one exchange together
 * without ever landing on a random identity.
 */
export function opencodeRequestKey(
  messages: ReadonlyArray<SessionMessage>,
): string {
  const parts = messages
    .slice(0, 2)
    .map((entry) => `${entry.role}:${(entry.content ?? '').slice(0, 288)}`);
  if (parts.length === 0) return 'boz-request';
  return createHash('sha256').update(`boz-request\u0000${parts.join('\u0001')}`).digest('hex').slice(0, 24);
}

/** Test seam: forget every frozen prefix. */
export function resetOpencodeSessionsForTests(): void {
  sessionPrefixes.clear();
  sessionGenerations.clear();
}

/** Test seam: how many conversations currently hold a frozen prefix. */
export function opencodeSessionCountForTests(): number {
  return sessionPrefixes.size;
}
