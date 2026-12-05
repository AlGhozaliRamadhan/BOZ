import type { ChatImageMediaType } from '../shared/chat-attachments.js';

export interface RawToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

/** One image part for providers that accept native image input. */
export interface LLMMessageImage {
  mediaType: ChatImageMediaType;
  base64: string;
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  /**
   * Native image parts. Only user messages carry these, and only when the
   * resolved provider/model supports vision; other providers never see the
   * field. Adapter routes that predate vision simply omit it.
   */
  images?: LLMMessageImage[];
  thought?: string | null;
  tool_calls?: RawToolCall[];
  tool_call_id?: string;
  name?: string;
}
