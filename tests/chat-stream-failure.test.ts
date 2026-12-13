import { describe, expect, it } from 'vitest';
import {
  buildPausedChatResponse,
  chatStreamFailureFromLlmFailure,
  classifyChatStreamFailure,
  describeChatStreamFailure,
  redactFailureDetail,
  type ChatStreamFailureCode,
} from '../src/shared/chat-stream-failure';
import { normalizeLlmFailure } from '../src/shared/llm-retry';

describe('chat stream failures', () => {
  it('explains a rate-limited stream and retains a partial answer', () => {
    const response = buildPausedChatResponse({
      partialContent: 'The price trend is improving.',
      completedResearch: true,
      failure: { status: 429, message: 'Too many chat requests are already running' },
    });

    expect(classifyChatStreamFailure({ status: 429 })).toBe('busy');
    expect(response).toContain('The price trend is improving.');
    expect(response).toContain('Wait 15–30 seconds, then retry.');
    expect(response).toContain('completed research timeline is retained below');
  });

  it('shows the provider reason for an authentication failure while scrubbing the key', () => {
    const rawError = '401 Incorrect API key: sk-secret-value';
    const response = buildPausedChatResponse({
      failure: { status: 401, message: rawError },
    });

    // The reader sees what failed, not a sentence that only says "credentials".
    expect(response).toContain('Incorrect API key');
    expect(response).toContain('Check Settings');
    // The credential itself never reaches the bubble.
    expect(response).not.toContain('sk-secret-value');
    expect(response).not.toContain(rawError);
  });

  it('identifies interrupted connections and preserves a clear retry path', () => {
    const failure = { message: 'TypeError: Failed to fetch' };

    expect(classifyChatStreamFailure(failure)).toBe('connection_interrupted');
    expect(describeChatStreamFailure(failure)).toContain('Wait a moment, then retry.');
  });

  it('preserves a safe failure code sent by the stream endpoint', () => {
    expect(describeChatStreamFailure({
      code: 'service_unavailable',
      message: 'The model or a data source is temporarily unavailable.',
    })).toContain('temporarily unavailable');
  });

  it('trusts the retry taxonomy instead of re-guessing from the message', () => {
    // The engine and adapter have already classified this; a second regex
    // pass over the text could only disagree with them.
    expect(classifyChatStreamFailure({ code: 'RATE_LIMIT', status: 429 })).toBe('busy');
    expect(classifyChatStreamFailure({ code: 'AUTH', status: 401 })).toBe('provider_authentication');
    expect(classifyChatStreamFailure({ code: 'TIMEOUT' })).toBe('timeout');
    expect(classifyChatStreamFailure({ code: 'TRANSPORT' })).toBe('connection_interrupted');
    expect(classifyChatStreamFailure({ code: 'CONTEXT_WINDOW_EXCEEDED' })).toBe('execution_limit');
  });

  it('maps every classified LLM failure code to actionable guidance', () => {
    // Total mapping: an unmapped code would fall through to 'unknown' and
    // lose the actionable 'Check Settings' / 'narrower question' guidance.
    const classified = [
      'RATE_LIMIT', 'QUOTA', 'SERVER', 'TIMEOUT', 'TRANSPORT',
      'EMPTY_RESPONSE', 'AUTH', 'INVALID_REQUEST',
      'CONTEXT_WINDOW_EXCEEDED', 'EXECUTION_LIMIT',
    ] as const;
    for (const code of classified) {
      const failure = chatStreamFailureFromLlmFailure({ code, message: 'raw provider text' });
      expect(failure.code, code).not.toBe('unknown');
      expect(describeChatStreamFailure(failure), code).not.toMatch(/did not finish a final response/);
    }
    // UNKNOWN is the one code that legitimately lands on the generic text.
    expect(chatStreamFailureFromLlmFailure({ code: 'UNKNOWN', message: '' }).code).toBe('unknown');
  });

  it('carries the provider detail into the failure, scrubbed of secrets', () => {
    const failure = chatStreamFailureFromLlmFailure(
      normalizeLlmFailure({ status: 401, message: '401 Incorrect API key: sk-secret-value' }),
    );
    expect(failure.message).toContain('Incorrect API key');
    expect(JSON.stringify(failure)).not.toContain('sk-secret-value');
    expect(JSON.stringify(failure)).toContain('sk-***');
    expect(describeChatStreamFailure(failure)).toContain('Check Settings');
  });

  it('keeps the non-adapter codes the retry layer never sees', () => {
    // The workload gate and the setup check fail before any LLM adapter runs.
    expect(classifyChatStreamFailure({ code: 'busy', message: 'Too many chat requests' })).toBe('busy');
    expect(classifyChatStreamFailure({ code: 'provider_setup' })).toBe('provider_setup');
  });
});

describe('classifyChatStreamFailure agreement with the retry taxonomy', () => {
  it('never reports a retryable provider failure as a non-retryable one', () => {
    const retryable: Record<string, ChatStreamFailureCode> = {
      RATE_LIMIT: 'busy',
      SERVER: 'service_unavailable',
      TIMEOUT: 'timeout',
      TRANSPORT: 'connection_interrupted',
    };
    for (const [code, expected] of Object.entries(retryable)) {
      expect(classifyChatStreamFailure({ code })).toBe(expected);
    }
  });
});

describe('truncated streams', () => {
  it('classifies them as interrupted connections', () => {
    expect(
      classifyChatStreamFailure({ message: 'Connection closed before the final response completed' }),
    ).toBe('connection_interrupted');
  });
});

describe('provider detail redaction', () => {
  it('scrubs prefixed provider keys but keeps the sentence readable', () => {
    expect(redactFailureDetail('Incorrect API key provided: sk-proj-AbC123xyz789'))
      .toBe('Incorrect API key provided: sk-***');
    expect(redactFailureDetail('nvapi-abc123456 failed')).toBe('nvapi-*** failed');
    expect(redactFailureDetail('token ghp_abcdef123456 rejected')).toBe('token ghp-*** rejected');
  });

  it('scrubs bearer credentials and key=value pairs', () => {
    const header = redactFailureDetail('Authorization: Bearer sk-live-abcdef1234567890');
    expect(header).not.toContain('abcdef1234567890');
    expect(header).toContain('Bearer ***');

    const query = redactFailureDetail('request failed (api_key=abc123456789&model=gpt-4)');
    expect(query).toContain('api_key=***');
    expect(query).toContain('model=gpt-4');
    expect(query).not.toContain('abc123456789');
  });

  it('scrubs Google keys', () => {
    const text = redactFailureDetail('key AIzaSyD-1234567890abcdefg is invalid');
    expect(text).toBe('key AIza*** is invalid');
  });

  it('drops stack frames and collapses a multi-line body to one sentence', () => {
    const text = redactFailureDetail(
      'Error: connect ECONNREFUSED 127.0.0.1:11434\n    at TCPConnectWrap.afterConnect (node:net:1234:5)\n    at processTicksAndRejections',
    );
    expect(text).toBe('Error: connect ECONNREFUSED 127.0.0.1:11434');
  });

  it('leaves ordinary provider sentences untouched', () => {
    expect(redactFailureDetail('You exceeded your current quota.'))
      .toBe('You exceeded your current quota.');
    expect(redactFailureDetail(undefined)).toBe('');
    expect(redactFailureDetail('   ')).toBe('');
  });

  it('bounds how much of a long body reaches the bubble', () => {
    const text = redactFailureDetail('x'.repeat(600));
    expect(text).toHaveLength(401);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('reader-facing failure copy', () => {
  it('leads with the real provider sentence and adds the action after it', () => {
    const text = describeChatStreamFailure({
      status: 401,
      message: 'Incorrect API key provided: sk-abc123456789',
    });
    expect(text).toBe('HTTP 401: Incorrect API key provided: sk-***. Check Settings → Providers, then retry.');
  });

  it('does not repeat a status the provider already wrote', () => {
    expect(describeChatStreamFailure({ status: 429, message: '429 Too many requests' }))
      .toBe('429 Too many requests. Wait 15–30 seconds, then retry.');
  });

  it('does not stack a second instruction on text that already gives one', () => {
    expect(describeChatStreamFailure({ message: 'Rate limit reached, please retry in 20s.' }))
      .toBe('Rate limit reached, please retry in 20s.');
  });

  it('keeps the coded fallback when the provider gave no text', () => {
    expect(describeChatStreamFailure({ code: 'timeout' }))
      .toBe('The model or a data source timed out before final synthesis. Wait a moment, then retry.');
  });

  it('drops the generic "did not finish" block and the empty-research filler', () => {
    const response = buildPausedChatResponse({ failure: { status: 401, message: 'Invalid token' } });
    expect(response).toContain('**Response paused.**');
    expect(response).toContain('Invalid token');
    expect(response).not.toContain('BOZ did not finish a final answer');
    expect(response).not.toContain('No completed analysis steps were removed');
  });

  it('still reports retained research when any was completed', () => {
    const response = buildPausedChatResponse({
      completedResearch: true,
      failure: { message: 'Provider closed the stream' },
    });
    expect(response).toContain('The completed research timeline is retained below.');
  });
});
