import { beforeEach, describe, expect, it, vi } from 'vitest';

// The adapter's OpenCode branch is only correct if two things hold at the
// wire: every request carries a well-formed `x-opencode-session`, and the id
// is replaced only after the gateway refused it. Both are invisible from the
// session module alone, so this test intercepts the client factory and reads
// the headers the adapter actually asks for.

interface CapturedClientOptions {
  endpoint: string;
  apiKey?: string;
  defaultHeaders?: Record<string, string>;
}

const created: CapturedClientOptions[] = [];
let respond: (params: Record<string, unknown>) => Promise<unknown>;

vi.mock('../src/services/ai/custom-provider.client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/services/ai/custom-provider.client.js')>(
    '../src/services/ai/custom-provider.client.js',
  );
  return {
    ...actual,
    createCustomProviderClient: async (options: CapturedClientOptions) => {
      created.push(options);
      return {
        chat: {
          completions: {
            create: (params: Record<string, unknown>) => respond(params),
          },
        },
      };
    },
  };
});

const { LLMAdapter } = await import('../src/services/ai/llm.adapter.js');
const { config } = await import('../src/config/config.js');
const { resetOpencodeSessionsForTests, opencodeSessionCountForTests } =
  await import('../src/services/ai/opencode-session.js');

const ADMITTED = /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/;

const refusal = (status: number, message: string) => Object.assign(new Error(message), { status });

function sessionOf(index: number): string {
  const headers = created[index]?.defaultHeaders ?? {};
  return headers['x-opencode-session'] ?? '';
}

beforeEach(() => {
  created.length = 0;
  resetOpencodeSessionsForTests();
  config.setAIProvider('opencode');
  respond = async () => ({ choices: [{ message: { content: 'answer' } }] });
});

describe('OpenCode adapter session header', () => {
  it('sends one admitted session id per conversation', async () => {
    const adapter = new LLMAdapter();
    const reply = await adapter.callText({
      messages: [{ role: 'user', content: 'hi' }],
      providerSession: 'chat-conversation-1',
    });

    expect(reply).toBe('answer');
    expect(created).toHaveLength(1);
    expect(sessionOf(0)).toMatch(ADMITTED);
  });

  it('keeps the same id across the turns of one conversation', async () => {
    const adapter = new LLMAdapter();
    await adapter.callText({ messages: [{ role: 'user', content: 'one' }], providerSession: 'chat-1' });
    await adapter.callText({ messages: [{ role: 'user', content: 'two' }], providerSession: 'chat-1' });
    expect(sessionOf(1)).toBe(sessionOf(0));
  });

  it('carries the header on tool-calling turns too', async () => {
    const adapter = new LLMAdapter();
    await adapter.callWithTools({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'fetch_price' } }],
      providerSession: 'chat-tools',
    });
    expect(sessionOf(0)).toMatch(ADMITTED);
  });

  it('carries the header on streaming turns too', async () => {
    const adapter = new LLMAdapter();
    respond = async () => ({ choices: [{ message: { content: 'streamed answer' } }] });

    let text = '';
    for await (const chunk of adapter.callTextStream({
      messages: [{ role: 'user', content: 'hi' }],
      providerSession: 'chat-stream',
    })) {
      if (chunk.type === 'text') text += chunk.text;
    }

    expect(text).toBe('streamed answer');
    expect(sessionOf(0)).toMatch(ADMITTED);
  });

  it('derives a stable key when the caller has no conversation id', async () => {
    const adapter = new LLMAdapter();
    const messages = [
      { role: 'system' as const, content: 'You are BOZ.' },
      { role: 'user' as const, content: 'summarise nvda' },
    ];
    await adapter.callText({ messages });
    await adapter.callText({ messages });
    expect(sessionOf(0)).toMatch(ADMITTED);
    expect(sessionOf(1)).toBe(sessionOf(0));
  });

  it('rotates the session id after a free-tier refusal', async () => {
    const adapter = new LLMAdapter();
    respond = async () => {
      throw refusal(402, '402 FreeUsageLimitError: Free usage limit reached.');
    };

    await expect(adapter.callText({
      messages: [{ role: 'user', content: 'hi' }],
      providerSession: 'chat-spent',
    })).rejects.toThrow();

    // The engine retries the same call; the second attempt must not reuse the
    // id the gateway just refused.
    respond = async () => ({ choices: [{ message: { content: 'answer' } }] });
    await adapter.callText({ messages: [{ role: 'user', content: 'hi' }], providerSession: 'chat-spent' });

    expect(created).toHaveLength(2);
    expect(sessionOf(1)).toMatch(ADMITTED);
    expect(sessionOf(1)).not.toBe(sessionOf(0));
  });

  it('rotates the session id after a refusal on the streaming path', async () => {
    const adapter = new LLMAdapter();
    respond = async () => {
      throw refusal(429, '429 FreeUsageLimitError: Free usage limit reached.');
    };

    await expect((async () => {
      for await (const _chunk of adapter.callTextStream({
        messages: [{ role: 'user', content: 'hi' }],
        providerSession: 'chat-stream-spent',
      })) { /* drain */ }
    })()).rejects.toThrow();

    respond = async () => ({ choices: [{ message: { content: 'answer' } }] });
    for await (const _chunk of adapter.callTextStream({
      messages: [{ role: 'user', content: 'hi' }],
      providerSession: 'chat-stream-spent',
    })) { /* drain */ }

    expect(sessionOf(1)).toMatch(ADMITTED);
    expect(sessionOf(1)).not.toBe(sessionOf(0));
  });

  it('keeps the session id when the 402 is a real quota', async () => {
    const adapter = new LLMAdapter();
    respond = async () => {
      throw refusal(402, '402 You have insufficient credits.');
    };
    await expect(adapter.callText({
      messages: [{ role: 'user', content: 'hi' }],
      providerSession: 'chat-broke',
    })).rejects.toThrow();

    respond = async () => ({ choices: [{ message: { content: 'answer' } }] });
    await adapter.callText({ messages: [{ role: 'user', content: 'hi' }], providerSession: 'chat-broke' });

    expect(sessionOf(1)).toBe(sessionOf(0));
  });
});

describe('OpenCode session cache lifetime', () => {
  it('holds one frozen prefix per conversation, not one per request', async () => {
    const adapter = new LLMAdapter();
    await adapter.callText({ messages: [{ role: 'user', content: 'a' }], providerSession: 'chat-x' });
    await adapter.callText({ messages: [{ role: 'user', content: 'b' }], providerSession: 'chat-x' });
    expect(opencodeSessionCountForTests()).toBe(1);
  });
});
