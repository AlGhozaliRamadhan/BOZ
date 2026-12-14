// OpenCode's inference gateway (OpenCode Console / "Zen").
//
// OpenAI-compatible, but not a drop-in: free models are metered per
// conversation through `x-opencode-session` (see
// `services/ai/opencode-session.ts`), and a refusal arrives dressed as an
// exhausted wallet (`FreeUsageLimitError` on a 402 or a 429). Choosing
// `opencode` instead of `custom` is what turns both behaviours on.
//
// Two ways to reach the same catalog, and they do not name models the same way:
//
//   - directly, `https://opencode.ai/inference/openai/v1` → `deepseek-v4.1-flash-free`
//   - through a local router (9router), `http://127.0.0.1:20128/v1` → `oc/deepseek-v4.1-flash-free`
//
// The router namespaces every upstream it fronts, so the default model and the
// curated fallback list carry the `oc/` prefix when the endpoint is loopback.
// `OPENCODE_AI_MODEL` overrides that: it is the escape hatch for a local
// gateway that publishes the Zen catalog without a namespace.

import { isLocalAiEndpoint } from '../shared/provider-detect.js';

export const OPENCODE_DEFAULT_URL = 'https://opencode.ai/inference/openai/v1';

/**
 * Namespace a router puts in front of the Zen catalog. 9router publishes both
 * `oc/...` (this gateway) and `xkiro/...` (its own upstream), so an unfiltered
 * picker would offer 500 models that this provider cannot route correctly.
 */
export const OPENCODE_ROUTER_MODEL_PREFIX = 'oc/';

/**
 * Offline fallback only. The picker asks the endpoint for its live catalog
 * first, so a model added upstream needs no code change — only an endpoint
 * that cannot answer `/models` falls back to this list.
 */
export const OPENCODE_MODELS: { id: string; label: string }[] = [
  { id: 'deepseek-v4.1-flash-free', label: 'DeepSeek V4.1 Flash Free (OpenCode)' },
  { id: 'big-pickle', label: 'Big Pickle (OpenCode, free)' },
  { id: 'mimo-v2.6-flash-free', label: 'MiMo V2.6 Flash Free (OpenCode)' },
  { id: 'nemotron-3.5-lightning-free', label: 'Nemotron 3.5 Lightning Free (OpenCode)' },
  { id: 'glm-5.3', label: 'GLM-5.3 (OpenCode, paid)' },
  { id: 'kimi-k3', label: 'Kimi K3 (OpenCode, paid)' },
  { id: 'minimax-m3', label: 'MiniMax M3 (OpenCode, paid)' },
];

export function normalizeOpencodeEndpoint(raw?: string): string {
  const value = (raw || OPENCODE_DEFAULT_URL).trim() || OPENCODE_DEFAULT_URL;
  return value.replace(/\/+$/, '');
}

/** True when the endpoint is a local router that namespaces upstream models. */
export function isOpencodeRouterEndpoint(endpoint: string): boolean {
  return isLocalAiEndpoint(endpoint);
}

/** The curated list, in the ID dialect the endpoint actually accepts. */
export function opencodeModelsFor(endpoint: string): { id: string; label: string }[] {
  if (!isOpencodeRouterEndpoint(endpoint)) return OPENCODE_MODELS;
  return OPENCODE_MODELS.map((model) => ({
    ...model,
    id: `${OPENCODE_ROUTER_MODEL_PREFIX}${model.id}`,
  }));
}

export function opencodeDefaultModel(endpoint: string): string {
  return opencodeModelsFor(endpoint)[0]?.id ?? OPENCODE_MODELS[0].id;
}

/**
 * Catalog budget, in milliseconds.
 *
 * A hosted `/models` call is a plain CDN read. A local router is not: 9router
 * rebuilds its catalog from every upstream it fronts, which measured 20-33 s
 * cold and ~3 s warm, so the cloud timeout would fail the only case that has a
 * cold cache. The budget is generous but bounded — a failure still falls back
 * to {@link opencodeModelsFor}, so the picker is never empty.
 */
export const OPENCODE_CATALOG_TIMEOUT_MS = 5_000;
export const OPENCODE_ROUTER_CATALOG_TIMEOUT_MS = 20_000;

export function opencodeCatalogTimeout(endpoint: string): number {
  return isOpencodeRouterEndpoint(endpoint)
    ? OPENCODE_ROUTER_CATALOG_TIMEOUT_MS
    : OPENCODE_CATALOG_TIMEOUT_MS;
}

// A model chosen in the UI outlives the env it was chosen under, so it is kept
// here rather than written back to `process.env`.
let modelOverride: string | null = null;

export const opencodeConfig = {
  provider: 'opencode' as const,
  get apiKey() {
    return (process.env.OPENCODE_API_KEY || '').trim();
  },
  /**
   * Read per access, not once at import: the settings screen applies a changed
   * URL without a restart (`setProcessEnv`), and a cached endpoint would keep
   * sending turns to the old one.
   */
  get endpoint() {
    return normalizeOpencodeEndpoint(process.env.OPENCODE_AI_URL);
  },
  get model(): string {
    if (modelOverride) return modelOverride;
    const explicit = (process.env.OPENCODE_AI_MODEL || '').trim();
    return explicit || opencodeDefaultModel(this.endpoint);
  },
  set model(value: string) {
    const trimmed = (value || '').trim();
    modelOverride = trimmed || null;
  },
};
