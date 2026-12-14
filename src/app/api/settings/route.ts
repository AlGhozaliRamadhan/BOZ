import { NextRequest } from 'next/server';
import {
  InvalidJsonBodyError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
  jsonResponse,
  errorResponse,
  parseBody,
} from '@/app/lib/api-helpers';
import { config } from '@/config/config';
import type { AIProvider, RiskMode } from '@/config/config';
import { GITHUB_MODELS } from '@/config/github.config';
import { NVIDIA_MODELS } from '@/config/nvidia.config';
import { OPENAI_MODELS } from '@/config/openai.config';
import { ANTHROPIC_MODELS } from '@/config/anthropic.config';
import { GROQ_MODELS } from '@/config/groq.config';
import { OPENROUTER_MODELS } from '@/config/openrouter.config';
import { opencodeModelsFor } from '@/config/opencode.config';
import { describeReasoningSupport } from '@/shared/reasoning-support';
import {
  settingsRepository,
  SettingsValidationError,
  type SettingsEnvKey,
  type SettingsEnvUpdates,
} from '@/services/settings/env-settings.repository';
import {
  ensureCustomModel,
  readCustomModels,
  writeCustomModels,
} from '@/services/settings/custom-models.service';
import { MAX_CUSTOM_MODELS } from '@/services/settings/custom-models.store';
import { memoryService } from '@/services/memory.service';
import {
  UnsafeOutboundUrlError,
  validateCustomProviderEndpoint,
} from '@/services/security/outbound-url-policy';
import { resolveSymbol } from '@/shared/market-constants';
import { log } from '@/utils/logger';

const PROVIDERS: AIProvider[] = [
  'github', 'offline', 'nvidia', 'custom', 'openai', 'anthropic', 'groq', 'openrouter', 'opencode',
];
const RISK_MODES: RiskMode[] = ['auto', 'on', 'off'];
const ALLOWED_UPDATE_FIELDS = new Set([
  'provider',
  'model',
  'ticker',
  'riskMode',
  'profileAbout',
  'nvidiaKey',
  'githubToken',
  'openaiKey',
  'anthropicKey',
  'groqKey',
  'openrouterKey',
  'opencodeKey',
  'offlineUrl',
  'customKey',
  'customUrl',
  'customModels',
]);

interface SettingsUpdate {
  provider?: AIProvider;
  model?: string;
  ticker?: string;
  riskMode?: RiskMode;
  profileAbout?: string;
  nvidiaKey?: string;
  githubToken?: string;
  openaiKey?: string;
  anthropicKey?: string;
  groqKey?: string;
  openrouterKey?: string;
  opencodeKey?: string;
  offlineUrl?: string;
  customKey?: string;
  customUrl?: string;
  customModels?: string[];
}

class SettingsInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsInputError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(
  input: Record<string, unknown>,
  field: string,
  maxLength: number,
): string | undefined {
  const value = input[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new SettingsInputError(`${field} must be a string`);
  if (value.length > maxLength) throw new SettingsInputError(`${field} is too long`);
  if (/\r|\n|\0/.test(value)) throw new SettingsInputError(`${field} contains a forbidden control character`);
  return value.trim();
}

function parseSettingsUpdate(input: unknown): SettingsUpdate {
  if (!isRecord(input)) throw new SettingsInputError('Settings payload must be an object');
  for (const field of Object.keys(input)) {
    if (!ALLOWED_UPDATE_FIELDS.has(field)) throw new SettingsInputError(`Unknown settings field: ${field}`);
  }

  const provider = optionalString(input, 'provider', 32);
  if (provider !== undefined && !PROVIDERS.includes(provider as AIProvider)) {
    throw new SettingsInputError(`Invalid provider. Valid: ${PROVIDERS.join(', ')}`);
  }

  const riskMode = optionalString(input, 'riskMode', 16);
  if (riskMode !== undefined && !RISK_MODES.includes(riskMode as RiskMode)) {
    throw new SettingsInputError(`Invalid riskMode. Valid: ${RISK_MODES.join(', ')}`);
  }

  const ticker = optionalString(input, 'ticker', 32);
  if (ticker !== undefined && !resolveSymbol(ticker)) {
    throw new SettingsInputError(`Unknown ticker: ${ticker}`);
  }

  const profileAbout = optionalString(input, 'profileAbout', 500);

  let customModels: string[] | undefined;
  if (input.customModels !== undefined) {
    if (!Array.isArray(input.customModels) || input.customModels.length > MAX_CUSTOM_MODELS) {
      throw new SettingsInputError(
        `customModels must be an array with at most ${MAX_CUSTOM_MODELS} items`,
      );
    }
    const unique = new Set<string>();
    for (const value of input.customModels) {
      if (typeof value !== 'string') throw new SettingsInputError('Every custom model must be a string');
      const model = value.trim();
      if (!model || model.length > 200 || /\r|\n|\0|,/.test(model)) {
        throw new SettingsInputError('Custom model identifiers must be 1-200 characters without commas or control characters');
      }
      unique.add(model);
    }
    customModels = [...unique];
  }

  return {
    provider: provider as AIProvider | undefined,
    model: optionalString(input, 'model', 200),
    ticker,
    riskMode: riskMode as RiskMode | undefined,
    profileAbout,
    nvidiaKey: optionalString(input, 'nvidiaKey', 8_192),
    githubToken: optionalString(input, 'githubToken', 8_192),
    openaiKey: optionalString(input, 'openaiKey', 8_192),
    anthropicKey: optionalString(input, 'anthropicKey', 8_192),
    groqKey: optionalString(input, 'groqKey', 8_192),
    openrouterKey: optionalString(input, 'openrouterKey', 8_192),
    opencodeKey: optionalString(input, 'opencodeKey', 8_192),
    offlineUrl: optionalString(input, 'offlineUrl', 2_048),
    customKey: optionalString(input, 'customKey', 8_192),
    customUrl: optionalString(input, 'customUrl', 2_048),
    customModels,
  };
}

function withCurrentModel(
  models: { id: string; label: string }[],
  current: string,
): { id: string; label: string }[] {
  if (!current || models.some((model) => model.id === current)) return models;
  return [{ id: current, label: current }, ...models];
}

// Fresh-install truth about the active provider. Mirrors the chat engine's
// `checkProviderSetup` (custom counts its model as the credential) so the UI
// and the engine agree on whether a generation can even start. The chat view
// uses this to show the "set up a model" state instead of implying a working
// provider the first message would reject.
export type ProviderSetupIssue = 'no-credential' | 'no-model' | null;

export interface ProviderSetupState {
  configured: boolean;
  issue: ProviderSetupIssue;
}

function providerSetupState(): ProviderSetupState {
  const provider = config.aiProvider;
  const model = (config.aiModel || '').trim();
  const noModel = !model || model.startsWith('~');
  const hasCredential =
    provider === 'github' ? Boolean(config.github.token) :
    provider === 'nvidia' ? Boolean(config.nvidia.apiKey) :
    provider === 'openai' ? Boolean(config.openai.apiKey) :
    provider === 'anthropic' ? Boolean(config.anthropic.apiKey) :
    provider === 'groq' ? Boolean(config.groq.apiKey) :
    provider === 'openrouter' ? Boolean(config.openrouter.apiKey) :
    provider === 'opencode' ? Boolean(config.opencode.apiKey) :
    provider === 'offline' ? Boolean(config.offline.endpoint) :
    Boolean(config.custom.model);
  // A missing model short-circuits even when a credential exists — a key with
  // no model is exactly the "open the picker first" situation.
  const issue: ProviderSetupIssue = noModel ? 'no-model' : (!hasCredential ? 'no-credential' : null);
  return { configured: issue === null, issue };
}

async function settingsPayload() {
  const customModels = await readCustomModels();
  const providerModels: Record<AIProvider, { id: string; label: string }[]> = {
    github: withCurrentModel(GITHUB_MODELS, config.github.model),
    nvidia: withCurrentModel(NVIDIA_MODELS, config.nvidia.model),
    offline: [{ id: config.offline.model, label: config.offline.model }],
    custom: customModels,
    openai: withCurrentModel(OPENAI_MODELS, config.openai.model),
    anthropic: withCurrentModel(ANTHROPIC_MODELS, config.anthropic.model),
    groq: withCurrentModel(GROQ_MODELS, config.groq.model),
    openrouter: withCurrentModel(OPENROUTER_MODELS, config.openrouter.model),
    opencode: withCurrentModel(opencodeModelsFor(config.opencode.endpoint), config.opencode.model),
  };
  return {
    provider: config.aiProvider,
    model: config.aiModel,
    endpoint: config.aiEndpoint,
    ticker: config.ticker,
    riskMode: config.riskMode,
    profileAbout: memoryService.getProfileAbout(),
    hasGithubToken: Boolean(config.github.token),
    hasNvidiaKey: Boolean(config.nvidia.apiKey),
    hasOpenaiKey: Boolean(config.openai.apiKey),
    hasAnthropicKey: Boolean(config.anthropic.apiKey),
    hasGroqKey: Boolean(config.groq.apiKey),
    hasOpenrouterKey: Boolean(config.openrouter.apiKey),
    hasOpencodeKey: Boolean(config.opencode.apiKey),
    hasCustomKey: Boolean(config.custom.apiKey),
    offlineUrl: config.offline.endpoint,
    customUrl: config.custom.endpoint,
    availableModels: providerModels[config.aiProvider],
    // What the effort tier can actually do on this provider. The chat picker
    // reads this instead of implying a reasoning control the provider cannot
    // honour — the tier always changes BOZ's own verification passes, but the
    // model's own thinking budget only moves on some routes.
    reasoningSupport: describeReasoningSupport(config.aiProvider),
    setup: providerSetupState(),
    allModels: (Object.entries(providerModels) as [AIProvider, { id: string; label: string }[]][])
      .flatMap(([provider, models]) => models.map((model) => ({ ...model, provider }))),
  };
}

function setProcessEnv(key: SettingsEnvKey, value: string | null): void {
  if (value === null) delete process.env[key];
  else process.env[key] = value;
}

function publicSettingsError(error: unknown): { message: string; status: number } {
  if (error instanceof PayloadTooLargeError) return { message: error.message, status: 413 };
  if (error instanceof UnsupportedMediaTypeError) return { message: error.message, status: 415 };
  if (
    error instanceof SettingsInputError ||
    error instanceof InvalidJsonBodyError ||
    error instanceof SettingsValidationError ||
    error instanceof UnsafeOutboundUrlError
  ) {
    return { message: error.message, status: 400 };
  }
  return { message: 'Unable to update settings', status: 500 };
}

export async function GET() {
  try {
    return jsonResponse(await settingsPayload());
  } catch (error) {
    log.error('settings', error instanceof Error ? error.message : 'Unknown settings read error');
    return errorResponse('Unable to load settings');
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = parseSettingsUpdate(await parseBody<unknown>(request));
    const targetProvider = body.provider ?? config.aiProvider;
    const envUpdates: SettingsEnvUpdates = {};

    let customEndpoint: string | undefined;
    if (body.customUrl !== undefined) {
      customEndpoint = await validateCustomProviderEndpoint(body.customUrl || 'http://localhost:20128/v1');
      envUpdates.CUSTOM_AI_URL = customEndpoint;
      if (customEndpoint !== config.custom.endpoint && body.customKey === undefined) {
        // Provider credentials are bound to the endpoint the user entered them for.
        // Moving the endpoint requires re-entering the key, preventing silent reuse
        // of a retained credential at a newly selected server.
        envUpdates.CUSTOM_AI_KEY = null;
      }
    }

    let offlineEndpoint: string | undefined;
    if (body.offlineUrl !== undefined) {
      offlineEndpoint = await validateCustomProviderEndpoint(body.offlineUrl || 'http://localhost:11434');
      envUpdates.OFFLINE_AI_URL = offlineEndpoint;
    }

    if (body.customModels !== undefined) {
      // The catalog lives in its own JSON file: a connected router can list far
      // more models than `.env` can hold on one line, and the old env write
      // silently rejected anything past 8 KB.
      await writeCustomModels(body.customModels);
    } else if (body.model && targetProvider === 'custom') {
      await ensureCustomModel(body.model);
    }

    if (body.provider !== undefined) envUpdates.AI_PROVIDER = body.provider;
    if (body.model !== undefined) {
      const modelKey: Record<AIProvider, SettingsEnvKey> = {
        github: 'GITHUB_AI_MODEL',
        nvidia: 'NVIDIA_AI_MODEL',
        offline: 'OFFLINE_AI_MODEL',
        custom: 'CUSTOM_AI_MODEL',
        openai: 'OPENAI_AI_MODEL',
        anthropic: 'ANTHROPIC_AI_MODEL',
        groq: 'GROQ_AI_MODEL',
        openrouter: 'OPENROUTER_AI_MODEL',
        opencode: 'OPENCODE_AI_MODEL',
      };
      envUpdates[modelKey[targetProvider]] = body.model;
    }
    if (body.nvidiaKey !== undefined) envUpdates.NVIDIA_API_KEY = body.nvidiaKey || null;
    if (body.githubToken !== undefined) envUpdates.GITHUB_TOKEN = body.githubToken || null;
    if (body.openaiKey !== undefined) envUpdates.OPENAI_API_KEY = body.openaiKey || null;
    if (body.anthropicKey !== undefined) envUpdates.ANTHROPIC_API_KEY = body.anthropicKey || null;
    if (body.groqKey !== undefined) envUpdates.GROQ_API_KEY = body.groqKey || null;
    if (body.openrouterKey !== undefined) envUpdates.OPENROUTER_API_KEY = body.openrouterKey || null;
    if (body.opencodeKey !== undefined) envUpdates.OPENCODE_API_KEY = body.opencodeKey || null;
    if (body.customKey !== undefined) envUpdates.CUSTOM_AI_KEY = body.customKey || null;

    if (Object.keys(envUpdates).length > 0) {
      await settingsRepository.update(envUpdates);
      for (const [key, value] of Object.entries(envUpdates)) {
        setProcessEnv(key as SettingsEnvKey, value ?? null);
      }
    }

    if (customEndpoint !== undefined) config.setCustomEndpoint(customEndpoint);
    if (offlineEndpoint !== undefined) config.setOfflineEndpoint(offlineEndpoint);
    if (body.provider !== undefined) config.setAIProvider(body.provider);
    if (body.model !== undefined) config.setAIModel(body.model, targetProvider);
    if (body.ticker !== undefined) config.setTicker(body.ticker);
    if (body.riskMode !== undefined) config.setRiskMode(body.riskMode);
    if (body.profileAbout !== undefined) {
      try {
        memoryService.setProfileAbout(body.profileAbout);
      } catch {
        throw new SettingsInputError('profileAbout must be one line and at most 500 characters');
      }
    }

    return jsonResponse({ message: 'Settings updated', ...(await settingsPayload()) });
  } catch (error) {
    const response = publicSettingsError(error);
    if (response.status === 500) {
      log.error('settings', error instanceof Error ? error.message : 'Unknown settings update error');
    }
    return errorResponse(response.message, response.status);
  }
}
