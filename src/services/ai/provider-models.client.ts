// ─── services/ai/provider-models.client.ts ───────────────────────────────────
// Live model catalogs for OpenAI-compatible providers.
//
// Curated lists (`GITHUB_MODELS`, `OPENROUTER_MODELS`, …) stay small and
// opinionated, but every OpenAI-compatible provider also exposes a `/models`
// endpoint that lists everything it can serve. When a provider is connected,
// the model picker offers the full catalog instead of the hand-picked subset.
//
// Security notes carried over from the custom provider client: endpoints go
// through the outbound URL policy, responses are read through a 1 MB bounded
// reader, and IDs are validated before they ever reach a model ID field or a
// persisted `CUSTOM_AI_MODELS` string.

import { config, type AIProvider } from '../../config/config.js';
import {
  OPENCODE_ROUTER_MODEL_PREFIX,
  opencodeCatalogTimeout,
} from '../../config/opencode.config.js';
import { validateOutboundHttpUrl, type HostResolver } from '../security/outbound-url-policy.js';
import { isLocalAiEndpoint } from '../../shared/provider-detect.js';
import { fetchCustomProviderModels, readBoundedJson } from './custom-provider.client.js';

export interface ProviderModelEntry {
  id: string;
  label: string;
}

export type ProviderModelListingSource = 'live' | 'persisted';

export interface ProviderModelListing {
  models: ProviderModelEntry[];
  source: ProviderModelListingSource;
}

const MODEL_CACHE_TTL_MS = 5 * 60_000;
const MAX_MODEL_ID_CHARS = 200;

/**
 * Row `type` values that name something other than a chat completion.
 *
 * `type` is not part of the OpenAI `/models` contract: it is an extension that
 * an endpoint publishes when its catalog carries more than chat models
 * (OpenCode labels its image, embedding, speech and transcription models this
 * way). Offering one of those in the chat picker is a turn that can only fail.
 *
 * Filtering is opt-in per provider (`chatModelsOnly`), because a vendor that
 * reuses the field for taxonomy must not lose chat models to this list. A row
 * without `type`, or with a value not listed here, is always kept — a modality
 * added upstream must not disappear before this list learns about it.
 */
const NON_CHAT_MODEL_TYPES = new Set([
  'decision', 'embedding', 'image', 'realtime', 'speech', 'transcription', 'video',
]);

function isNonChatModelRow(row: unknown): boolean {
  if (!row || typeof row !== 'object') return false;
  const type = (row as { type?: unknown }).type;
  return typeof type === 'string' && NON_CHAT_MODEL_TYPES.has(type.toLowerCase());
}

function extractModelId(row: unknown): string | null {
  if (typeof row === 'string') return row;
  if (row && typeof row === 'object') {
    const id = (row as { id?: unknown }).id;
    if (typeof id === 'string') return id;
    // The GitHub Models catalog names entries differently; accept `name`.
    const name = (row as { name?: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return null;
}

function extractModelLabel(row: unknown, id: string): string {
  if (row && typeof row === 'object') {
    const name = (row as { name?: unknown }).name;
    // OpenRouter-style display names ("DeepSeek: DeepSeek V4.1 Flash") beat the
    // raw ID; keep the ID as the label when the row carries no display name.
    if (typeof name === 'string' && name.trim() && name !== id) return name;
  }
  return id;
}

/**
 * Parses any OpenAI-compatible catalog payload: `{ data: [...] }` (the common
 * shape), bare arrays, or `{ models: [...] }` (some routers). Rows may be
 * plain IDs or objects carrying `id`/`name`. Unusable IDs —malformed, too
 * long, or containing commas (a comma would corrupt persisted model lists)—
 * are dropped, and duplicates collapse to the first sighting.
 *
 * `chatModelsOnly` drops rows that declare a non-chat modality; see
 * {@link NON_CHAT_MODEL_TYPES} for why that is opt-in.
 */
export function parseModelCatalog(
  payload: unknown,
  options: { chatModelsOnly?: boolean } = {},
): ProviderModelEntry[] {
  let rows: unknown[] = [];
  if (Array.isArray(payload)) {
    rows = payload;
  } else if (payload && typeof payload === 'object') {
    const data = (payload as { data?: unknown }).data;
    if (Array.isArray(data)) rows = data;
    else {
      const models = (payload as { models?: unknown }).models;
      if (Array.isArray(models)) rows = models;
    }
  }
  if (rows.length === 0) return [];

  const unique = new Map<string, ProviderModelEntry>();
  for (const row of rows) {
    if (options.chatModelsOnly === true && isNonChatModelRow(row)) continue;
    const id = extractModelId(row);
    if (!id) continue;
    const trimmed = id.trim();
    if (
      !trimmed ||
      trimmed.length > MAX_MODEL_ID_CHARS ||
      /\r|\n|\0|,/.test(trimmed)
    ) continue;
    if (!unique.has(trimmed)) {
      unique.set(trimmed, { id: trimmed, label: extractModelLabel(row, trimmed) });
    }
  }
  return Array.from(unique.values());
}

/** Where the live `/models` endpoint lives and which credential gates it. */
interface CatalogSource {
  endpoint: string;
  apiKey?: string;
  /** Local routers (9router) may be reached over loopback. */
  allowLoopback: boolean;
  /** Cloud listings that fail with HTTP 401 without a key — don't bother. */
  credentialRequired: boolean;
  /** Drop rows that name a non-chat modality (see NON_CHAT_MODEL_TYPES). */
  chatModelsOnly?: boolean;
  /**
   * Namespace a router puts in front of this provider's models. When any row
   * matches, the rest of the catalog belongs to other upstreams and is hidden.
   */
  preferModelIdPrefix?: string;
  /** Per-provider catalog budget; a local router needs a longer one. */
  timeoutMs?: number;
}

function catalogSource(provider: AIProvider): CatalogSource | null {
  switch (provider) {
    case 'custom':
      return {
        endpoint: config.custom.endpoint,
        apiKey: config.custom.apiKey || undefined,
        allowLoopback: true,
        credentialRequired: false,
      };
    case 'openrouter':
      return {
        endpoint: config.openrouter.endpoint,
        apiKey: config.openrouter.apiKey || undefined,
        allowLoopback: false,
        credentialRequired: false,
      };
    case 'opencode': {
      // The gateway is hosted, but `OPENCODE_AI_URL` may point at a local router
      // that fronts it, so the loopback policy is decided by the URL itself.
      const endpoint = config.opencode.endpoint;
      const loopback = isLocalAiEndpoint(endpoint);
      return {
        endpoint,
        apiKey: config.opencode.apiKey || undefined,
        allowLoopback: loopback,
        credentialRequired: false,
        // The gateway publishes image, video, speech, transcription and
        // embedding models beside the chat ones, all with `type`.
        chatModelsOnly: true,
        // A router also fronts its other upstreams and rebuilds the list on
        // request, hence the namespace filter and the longer budget.
        ...(loopback ? { preferModelIdPrefix: OPENCODE_ROUTER_MODEL_PREFIX } : {}),
        timeoutMs: opencodeCatalogTimeout(endpoint),
      };
    }
    case 'nvidia':
      return {
        endpoint: config.nvidia.baseURL,
        apiKey: config.nvidia.apiKey || undefined,
        allowLoopback: false,
        credentialRequired: false,
      };
    case 'github':
      return {
        endpoint: config.github.endpoint,
        apiKey: config.github.token || undefined,
        allowLoopback: false,
        credentialRequired: true,
      };
    case 'openai':
      return {
        endpoint: config.openai.endpoint,
        apiKey: config.openai.apiKey || undefined,
        allowLoopback: false,
        credentialRequired: true,
      };
    case 'groq':
      return {
        endpoint: config.groq.endpoint,
        apiKey: config.groq.apiKey || undefined,
        allowLoopback: false,
        credentialRequired: true,
      };
    default:
      // anthropic and offline use non-OpenAI catalog shapes; curated only.
      return null;
  }
}

export interface FetchProviderModelCatalogOptions {
  endpoint: string;
  apiKey?: string;
  allowLoopback?: boolean;
  timeoutMs?: number;
  /** Drop rows that name a non-chat modality (see NON_CHAT_MODEL_TYPES). */
  chatModelsOnly?: boolean;
  /** Keep only one router namespace when the catalog carries several. */
  preferModelIdPrefix?: string;
  /** DNS override for tests; production uses the system resolver. */
  resolveHost?: HostResolver;
}

/**
 * Narrows a multi-upstream catalog to the namespace this provider owns.
 *
 * A router answers `/models` with every model it can reach, not just ours, so
 * an unfiltered picker mixes unrelated upstreams into one list. The filter is
 * only applied when the namespace is actually present: a gateway that serves
 * the same provider unprefixed keeps its full catalog instead of an empty one.
 */
function narrowToNamespace(models: ProviderModelEntry[], prefix?: string): ProviderModelEntry[] {
  if (!prefix) return models;
  const namespaced = models.filter((model) => model.id.startsWith(prefix));
  return namespaced.length > 0 ? namespaced : models;
}

/**
 * Fetches `{base}/models` and returns the parsed, validated catalog.
 * Loopback endpoints route through the custom provider client (which owns the
 * loopback policy); cloud endpoints go through the strict outbound policy.
 */
export async function fetchProviderModelCatalog(
  options: FetchProviderModelCatalogOptions,
): Promise<ProviderModelEntry[]> {
  const payload = options.allowLoopback === true
    ? await fetchCustomProviderModels({
        endpoint: options.endpoint,
        apiKey: options.apiKey,
        timeoutMs: options.timeoutMs,
      })
    : await fetchCloudCatalog(options);
  const parsed = parseModelCatalog(payload, { chatModelsOnly: options.chatModelsOnly === true });
  return narrowToNamespace(parsed, options.preferModelIdPrefix);
}

async function fetchCloudCatalog(options: FetchProviderModelCatalogOptions): Promise<unknown> {
  const url = await validateOutboundHttpUrl(
    options.endpoint,
    options.resolveHost ? { resolveHost: options.resolveHost } : {},
  );
  // URL.toString() appends a trailing slash ("…/v1/"); appending "/models"
  // directly would produce a double slash, so rebuild from origin + path.
  const base = url.origin + url.pathname.replace(/\/+$/, '');
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;

  const response = await fetch(`${base}/models`, {
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(options.timeoutMs ?? 4_000),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Provider model list returned HTTP ${response.status}`);
  }
  return readBoundedJson(response);
}

// ── Tiny per-provider cache ─────────────────────────────────────────────────
// Opening the model picker must not re-download a 500-entry catalog on every
// consecutive open. Five minutes keeps it fresh without hammering providers.

const cache = new Map<string, { models: ProviderModelEntry[]; expiresAt: number }>();

export function clearProviderModelCacheForTests(): void {
  cache.clear();
}

/**
 * Live catalog for a provider, cached for a few minutes. Returns `null` when
 * the provider has no OpenAI-compatible catalog (anthropic, offline), has no
 * credential where one is mandatory, or the fetch fails — callers fall back
 * to their curated list in that case (`source: 'persisted'`).
 */
export async function getProviderModelsCached(
  provider: AIProvider,
  options: { resolveHost?: HostResolver } = {},
): Promise<ProviderModelListing | null> {
  const source = catalogSource(provider);
  if (!source) return null;
  if (source.credentialRequired && !source.apiKey) return null;

  const cached = cache.get(provider);
  if (cached && cached.expiresAt > Date.now()) {
    return { models: cached.models, source: 'live' };
  }

  try {
    const models = await fetchProviderModelCatalog({
      endpoint: source.endpoint,
      apiKey: source.apiKey,
      allowLoopback: source.allowLoopback,
      chatModelsOnly: source.chatModelsOnly,
      preferModelIdPrefix: source.preferModelIdPrefix,
      ...(source.timeoutMs === undefined ? {} : { timeoutMs: source.timeoutMs }),
      resolveHost: options.resolveHost,
    });
    if (models.length === 0) return null;
    cache.set(provider, { models, expiresAt: Date.now() + MODEL_CACHE_TTL_MS });
    return { models, source: 'live' };
  } catch {
    return null;
  }
}
