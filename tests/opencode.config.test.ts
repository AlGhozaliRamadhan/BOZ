import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OPENCODE_DEFAULT_URL,
  OPENCODE_MODELS,
  opencodeCatalogTimeout,
  opencodeConfig,
  opencodeDefaultModel,
  opencodeModelsFor,
  normalizeOpencodeEndpoint,
} from '../src/config/opencode.config';

// The gateway is reachable two ways, and they disagree on model IDs: the hosted
// endpoint serves `deepseek-v4.1-flash-free`, a local router serves
// `oc/deepseek-v4.1-flash-free`. Getting the dialect wrong is a "model not
// found" on the very first turn, so the mapping is pinned here.

const ROUTER = 'http://127.0.0.1:20128/v1';

const saved = {
  url: process.env.OPENCODE_AI_URL,
  model: process.env.OPENCODE_AI_MODEL,
};

function restore(name: 'OPENCODE_AI_URL' | 'OPENCODE_AI_MODEL', value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeEach(() => {
  delete process.env.OPENCODE_AI_URL;
  delete process.env.OPENCODE_AI_MODEL;
  opencodeConfig.model = '';
});

afterEach(() => {
  restore('OPENCODE_AI_URL', saved.url);
  restore('OPENCODE_AI_MODEL', saved.model);
  opencodeConfig.model = '';
});

describe('normalizeOpencodeEndpoint', () => {
  it('defaults to the hosted gateway and drops trailing slashes', () => {
    expect(normalizeOpencodeEndpoint()).toBe(OPENCODE_DEFAULT_URL);
    expect(normalizeOpencodeEndpoint('  ')).toBe(OPENCODE_DEFAULT_URL);
    expect(normalizeOpencodeEndpoint('http://127.0.0.1:20128/v1///')).toBe(ROUTER);
  });
});

describe('model dialect follows the endpoint', () => {
  it('serves bare IDs from the hosted gateway', () => {
    expect(opencodeModelsFor(OPENCODE_DEFAULT_URL)).toBe(OPENCODE_MODELS);
    expect(opencodeDefaultModel(OPENCODE_DEFAULT_URL)).toBe(OPENCODE_MODELS[0].id);
  });

  it('prefixes the router namespace when the endpoint is loopback', () => {
    const models = opencodeModelsFor(ROUTER);
    expect(models).toHaveLength(OPENCODE_MODELS.length);
    expect(models[0].id).toBe(`oc/${OPENCODE_MODELS[0].id}`);
    // Labels stay readable; only the ID carries the namespace.
    expect(models[0].label).toBe(OPENCODE_MODELS[0].label);
    expect(opencodeDefaultModel(ROUTER)).toBe(`oc/${OPENCODE_MODELS[0].id}`);
  });

  it('treats localhost and IPv6 loopback as routers too', () => {
    expect(opencodeDefaultModel('http://localhost:20128/v1')).toBe(`oc/${OPENCODE_MODELS[0].id}`);
    expect(opencodeDefaultModel('http://[::1]:20128/v1')).toBe(`oc/${OPENCODE_MODELS[0].id}`);
  });

  it('gives a local router a longer catalog budget than the hosted gateway', () => {
    // 9router rebuilds its list from every upstream it fronts: measured 20-33 s
    // cold and ~3 s warm. The hosted gateway is a plain CDN read.
    expect(opencodeCatalogTimeout(ROUTER)).toBeGreaterThanOrEqual(15_000);
    expect(opencodeCatalogTimeout(OPENCODE_DEFAULT_URL)).toBeLessThan(opencodeCatalogTimeout(ROUTER));
  });
});

describe('opencodeConfig', () => {
  it('reads the endpoint per access so a saved URL applies without a restart', () => {
    expect(opencodeConfig.endpoint).toBe(OPENCODE_DEFAULT_URL);
    process.env.OPENCODE_AI_URL = ROUTER;
    expect(opencodeConfig.endpoint).toBe(ROUTER);
    expect(opencodeConfig.model).toBe(`oc/${OPENCODE_MODELS[0].id}`);
  });

  it('lets OPENCODE_AI_MODEL override the endpoint-derived default', () => {
    process.env.OPENCODE_AI_URL = ROUTER;
    process.env.OPENCODE_AI_MODEL = 'deepseek-v4-pro';
    expect(opencodeConfig.model).toBe('deepseek-v4-pro');
  });
  it('keeps a model chosen in the UI over the env default', () => {
    process.env.OPENCODE_AI_MODEL = 'big-pickle';
    opencodeConfig.model = 'glm-5.3';
    expect(opencodeConfig.model).toBe('glm-5.3');
    // Clearing the override falls back to the env, not to a stale choice.
    opencodeConfig.model = '';
    expect(opencodeConfig.model).toBe('big-pickle');
  });
});
