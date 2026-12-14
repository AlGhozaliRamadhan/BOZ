import { beforeEach, describe, expect, it } from 'vitest';
import {
  forgetOpencodeSession,
  opencodeConversationKey,
  opencodePrefixAt,
  opencodePrefixTime,
  opencodeRequestKey,
  opencodeSessionCountForTests,
  opencodeSessionHeaders,
  opencodeSessionId,
  opencodeSessionMintedAt,
  OPENCODE_SESSION_HEADER,
  resetOpencodeSessionsForTests,
} from '../src/services/ai/opencode-session';

// The gateway admits a client session id only when its shape decodes to a
// recent instant, so these are shape tests as much as behaviour tests: a
// well-meaning "just send a UUID" change would be a silent free-tier outage.
const ADMITTED = /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/;

beforeEach(() => {
  resetOpencodeSessionsForTests();
});

describe('opencodePrefixAt', () => {
  it('mints a 12-hex prefix whose low bits are the 0xffe marker', () => {
    const prefix = opencodePrefixAt(Date.now());
    expect(prefix.toString(16)).toHaveLength(12);
    expect(prefix % 4096).toBe(0xffe);
  });

  it('descends as the clock advances', () => {
    const now = Date.now();
    expect(opencodePrefixAt(now + 60_000)).toBeLessThan(opencodePrefixAt(now));
  });

  it('round-trips through the decoder', () => {
    const now = 1_795_000_000_000;
    const decoded = opencodePrefixTime(opencodePrefixAt(now));
    // The 12 low bits are the marker, so the instant is quantised.
    expect(Math.abs(decoded - now) < 4096).toBe(true);
  });

  it('falls back to the bare marker past the anchor instead of overflowing', () => {
    expect(opencodePrefixAt(27 * 2 ** 36)).toBe(0xffe);
    expect(opencodePrefixAt(Number.NaN)).toBe(0xffe);
    expect(opencodePrefixAt(10 ** 16)).toBe(0xffe);
  });
});

describe('opencodeSessionId', () => {
  it('produces an id in the admitted shape', () => {
    expect(opencodeSessionId('conversation-a')).toMatch(ADMITTED);
  });

  it('decodes back to the instant it was minted at', () => {
    const now = Date.now();
    const mintedAt = opencodeSessionMintedAt(opencodeSessionId('conversation-a', now));
    expect(mintedAt).not.toBeNull();
    expect(Math.abs((mintedAt as number) - now) < 4096).toBe(true);
  });

  it('rejects a malformed id when decoding', () => {
    expect(opencodeSessionMintedAt('ses_zzz')).toBeNull();
    expect(opencodeSessionMintedAt('not-a-session')).toBeNull();
  });

  it('freezes the prefix per conversation', () => {
    const first = opencodeSessionId('conversation-a', Date.now());
    const later = opencodeSessionId('conversation-a', Date.now() + 3_600_000);
    expect(later).toBe(first);
  });

  it('gives different conversations different ids in the same millisecond', () => {
    const now = Date.now();
    expect(opencodeSessionId('conversation-a', now)).not.toBe(opencodeSessionId('conversation-b', now));
  });

  it('mints a fresh session only after the old one is forgotten', () => {
    const before = opencodeSessionId('conversation-a', Date.now());
    expect(forgetOpencodeSession('conversation-a')).toBe(true);
    const after = opencodeSessionId('conversation-a', Date.now() + 5_000);
    expect(after).not.toBe(before);
    expect(after).toMatch(ADMITTED);
  });

  it('mints a different id even when the clock has not advanced', () => {
    // The prefix encodes the clock, so a rotation inside one millisecond would
    // otherwise re-mint the exact id the gateway just refused.
    const now = Date.now();
    const before = opencodeSessionId('conversation-ms', now);
    forgetOpencodeSession('conversation-ms');
    const after = opencodeSessionId('conversation-ms', now);
    expect(after).not.toBe(before);
    expect(after).toMatch(ADMITTED);
  });

  it('ignores a forget for a conversation it never saw', () => {
    expect(forgetOpencodeSession('never-seen')).toBe(false);
    expect(forgetOpencodeSession(undefined)).toBe(false);
    expect(forgetOpencodeSession('   ')).toBe(false);
  });

  it('never renders an empty key as an unprefixed id', () => {
    expect(opencodeSessionId('   ', Date.now())).toMatch(ADMITTED);
  });
});

describe('opencodeSessionHeaders', () => {
  it('sends the gateway header for a real conversation', () => {
    const headers = opencodeSessionHeaders('conversation-a');
    expect(Object.keys(headers)).toEqual([OPENCODE_SESSION_HEADER]);
    expect(headers[OPENCODE_SESSION_HEADER]).toMatch(ADMITTED);
  });

  it('adds no header when there is no conversation', () => {
    expect(opencodeSessionHeaders(undefined)).toEqual({});
    expect(opencodeSessionHeaders('  ')).toEqual({});
  });
});

describe('opencodeConversationKey', () => {
  it('keys a conversation by its first user turn, not the current one', () => {
    const history = [
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: 'first answer' },
    ];
    const a = opencodeConversationKey('second question', history);
    const b = opencodeConversationKey('third question', history);
    expect(a).toBe(b);
  });

  it('falls back to the current message when there is no history', () => {
    expect(opencodeConversationKey('only question')).toBe(opencodeConversationKey('only question'));
    expect(opencodeConversationKey('one')).not.toBe(opencodeConversationKey('two'));
  });

  it('never returns an empty key', () => {
    expect(opencodeConversationKey('   ').length).toBeGreaterThan(0);
    expect(opencodeConversationKey('   ', [{ role: 'user', content: '  ' }]).length).toBeGreaterThan(0);
  });
});

describe('opencodeRequestKey', () => {
  it('is stable for the turns of one exchange', () => {
    const messages = [
      { role: 'system', content: 'You are BOZ.' },
      { role: 'user', content: 'summarise the market' },
    ];
    expect(opencodeRequestKey(messages)).toBe(opencodeRequestKey([...messages]));
  });

  it('separates different exchanges', () => {
    expect(opencodeRequestKey([{ role: 'user', content: 'one' }]))
      .not.toBe(opencodeRequestKey([{ role: 'user', content: 'two' }]));
  });

  it('has a fallback for an empty payload', () => {
    expect(opencodeRequestKey([]).length).toBeGreaterThan(0);
  });
});

describe('session cache', () => {
  it('counts one entry per frozen conversation', () => {
    opencodeSessionId('a');
    opencodeSessionId('a');
    opencodeSessionId('b');
    expect(opencodeSessionCountForTests()).toBe(2);
  });
});
