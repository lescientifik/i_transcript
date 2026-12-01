import { state } from './state.js';
import { fetchJson } from './http.js';

/* ============================================================ *
 * MODELS CATALOG
 * ============================================================ */
// Each model carries `requiredKey` — the API key that must be present
// in localStorage for the model to be usable. UI greys out models whose
// key is missing.
//
// Note on duplicates: Voxtral Small is available via BOTH providers.
// We list the OpenRouter version first (preferred default).
export const MODELS = [
  // ---- OpenRouter — dedicated STT (audio->transcription endpoint) ----
  {
    id: 'openai/whisper-large-v3-turbo',
    provider: 'openrouter', requiredKey: 'openrouter',
    endpoint: 'transcription',
    name: 'Whisper Large V3 Turbo',
    // Static fallback = OpenRouter's cheapest-provider price (Dec 2026);
    // refreshed from the live catalog at startup.
    ...pricingFromOpenRouter({ prompt: '0.00000333', completion: '0' }),
    tags: ['STT dédié', 'default']
  },
  {
    id: 'openai/whisper-large-v3',
    provider: 'openrouter', requiredKey: 'openrouter',
    endpoint: 'transcription',
    name: 'Whisper Large V3',
    ...pricingFromOpenRouter({ prompt: '0.0000075', completion: '0' }),
    tags: ['STT dédié']
  },
  {
    id: 'openai/whisper-1',
    provider: 'openrouter', requiredKey: 'openrouter',
    endpoint: 'transcription',
    name: 'Whisper 1',
    ...pricingFromOpenRouter({ prompt: '0.0001', completion: '0' }),
    tags: ['STT dédié']
  },
  {
    id: 'openai/gpt-4o-mini-transcribe',
    provider: 'openrouter', requiredKey: 'openrouter',
    endpoint: 'transcription',
    name: 'GPT-4o Mini Transcribe',
    priceLabel: '$0.003 / minute',
    pricing: { type: 'per_minute', perMin: 0.003 },
    tags: ['STT dédié']
  },
  {
    id: 'openai/gpt-4o-transcribe',
    provider: 'openrouter', requiredKey: 'openrouter',
    endpoint: 'transcription',
    name: 'GPT-4o Transcribe',
    priceLabel: '$0.006 / minute',
    pricing: { type: 'per_minute', perMin: 0.006 },
    tags: ['STT dédié']
  },

  // ---- OpenRouter — multimodal chat completions ----
  {
    id: 'mistralai/voxtral-small-24b-2507',
    provider: 'openrouter', requiredKey: 'openrouter',
    endpoint: 'chat',
    name: 'Voxtral Small 24B (via OR)',
    priceLabel: '~$0.006/min ($100/M sec audio + text out)',
    pricing: {
      type: 'multimodal',
      audioPerSec: 0.0001,        // $100 / 1M sec
      textOutPerToken: 0.0000003  // $0.30 / 1M tokens
    },
    tags: ['multimodal', 'preferred']
  },
  {
    id: 'google/gemini-3.1-flash-lite',
    provider: 'openrouter', requiredKey: 'openrouter',
    endpoint: 'chat',
    name: 'Gemini 3.1 Flash Lite',
    priceLabel: '~$0.00125/min (audio: $0.50/M tok, text: $1.50/M tok)',
    pricing: {
      type: 'multimodal',
      audioPerToken: 0.0000005,   // $0.50 / 1M tokens
      audioTokensPerSec: 32,      // Google docs: 32 tok/sec
      textOutPerToken: 0.0000015  // $1.50 / 1M tokens
    },
    tags: ['multimodal']
  },

  // ---- Mistral direct API ----
  {
    id: 'voxtral-mini-latest',
    provider: 'mistral', requiredKey: 'mistral',
    endpoint: 'transcription',
    name: 'Voxtral Mini Transcribe V2',
    priceLabel: '$0.003 / minute',
    pricing: { type: 'per_minute', perMin: 0.003 },
    tags: ['STT dédié', 'Mistral only']
  },
  {
    // Voxtral Small is also available via Mistral directly (alternative).
    // Same model as the OpenRouter entry above; OR version is preferred by default.
    id: 'voxtral-small-latest',
    provider: 'mistral', requiredKey: 'mistral',
    endpoint: 'transcription',
    name: 'Voxtral Small (via Mistral)',
    priceLabel: '$100/M sec audio (≈ $0.006/min)',
    pricing: { type: 'per_minute', perMin: 0.006 },
    tags: ['STT dédié', 'alternative']
  }
];

export const KEY_LABELS = { openrouter: 'OpenRouter', mistral: 'Mistral', anthropic: 'Anthropic' };

export function isModelAvailable(model) {
  if (!model) return false;
  return !!(state.apiKeys[model.requiredKey] || '').trim();
}

/* Selected models, in selection order (unknown IDs skipped). */
export function selectedModels() {
  return state.selectedModelIds.map(id => MODELS.find(m => m.id === id)).filter(Boolean);
}

/* ============================================================ *
 * DYNAMIC CATALOG (OpenRouter)
 *
 * OpenRouter exposes every dedicated speech-to-text model at
 *   GET /api/v1/models?output_modalities=transcription
 * (public, no key, CORS-enabled). We merge that list into MODELS:
 *   - curated entries keep their name/tags; their per-second price is
 *     refreshed from the live data when available;
 *   - unknown models are appended (newest first).
 * The last successful response is cached in localStorage so the full
 * list (and a selection pointing at a dynamic model) is available
 * synchronously at startup, before the network round-trip.
 *
 * MODELS is mutated in place so every importer sees the new entries.
 * ============================================================ */
const OR_TRANSCRIPTION_MODELS_URL = 'https://openrouter.ai/api/v1/models?output_modalities=transcription';
const MODELS_CACHE_KEY = 'sttbench.models.v1';

function fmtUsd(v) {
  if (v >= 1) return '$' + v.toFixed(2);
  if (v >= 0.01) return '$' + v.toFixed(3).replace(/0$/, '');
  return '$' + Number(v.toPrecision(2)).toString();
}

/* Turns OpenRouter's `pricing` object into our pricing shape (cost
 * estimates use the cheapest-provider price; the real cost from the
 * response's `usage.cost` replaces it after each run).
 * For audio->transcription models with completion = 0, `prompt` is the
 * price per second of audio (e.g. whisper-1: 0.0001 = $0.006/min).
 * Token-priced models (completion > 0) and odd values (> $0.01/s) have
 * no reliable per-duration conversion → 'unknown' (the real cost from
 * the response's `usage.cost` is still shown after the run). */
export function pricingFromOpenRouter(orPricing) {
  const prompt = Number(orPricing?.prompt);
  const completion = Number(orPricing?.completion);
  if (Number.isFinite(prompt) && prompt >= 0 && prompt <= 0.01 && !(completion > 0)) {
    return {
      pricing: { type: 'per_second', perSec: prompt },
      // OpenRouter's model-level price is its cheapest provider; routing may
      // pick a pricier one (e.g. Whisper Turbo: $0.012/h DeepInfra, $0.04/h Groq).
      priceLabel: prompt === 0 ? 'free' : `from ${fmtUsd(prompt * 60)} / min · ${fmtUsd(prompt * 3600)} / hour`
    };
  }
  return { pricing: { type: 'unknown' }, priceLabel: 'token-based (see OpenRouter)' };
}

function normalizeRemoteModel(m) {
  const { pricing, priceLabel } = pricingFromOpenRouter(m.pricing);
  return {
    id: m.id,
    provider: 'openrouter', requiredKey: 'openrouter',
    endpoint: 'transcription',
    // "OpenAI: Whisper 1" → "Whisper 1"
    name: String(m.name || m.id).replace(/^[^:]{1,40}:\s*/, ''),
    priceLabel,
    pricing,
    tags: ['STT dédié'],
    created: m.created || 0,
    dynamic: true
  };
}

/* Merge normalized remote entries into MODELS (idempotent). */
export function mergeRemoteModels(remote) {
  const fresh = [];
  for (const r of remote) {
    const existing = MODELS.find(m => m.id === r.id && m.provider === 'openrouter');
    if (existing) {
      // Curated: refresh only a per-second price with live per-second data
      // (per-minute and multimodal prices are hand-maintained).
      if (!existing.dynamic && r.pricing.type === 'per_second' && existing.pricing.type === 'per_second') {
        existing.pricing = r.pricing;
        existing.priceLabel = r.priceLabel;
      } else if (existing.dynamic) {
        Object.assign(existing, r);
      }
      continue;
    }
    fresh.push(r);
  }
  fresh.sort((a, b) => (b.created || 0) - (a.created || 0));
  // Insert after the last OpenRouter entry so Mistral-direct stays at the bottom.
  let idx = MODELS.length;
  while (idx > 0 && MODELS[idx - 1].provider !== 'openrouter') idx--;
  MODELS.splice(idx, 0, ...fresh);
  return fresh.length;
}

function loadCachedRemote() {
  try {
    const raw = localStorage.getItem(MODELS_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.models)) mergeRemoteModels(parsed.models);
  } catch { /* ignore corrupt cache */ }
}
loadCachedRemote();

/* Fetch the live list, merge it, cache it. Resolves to the number of
 * models added (0 on network failure — the curated list still works). */
export async function refreshModelsFromOpenRouter({ signal } = {}) {
  try {
    const json = await fetchJson(OR_TRANSCRIPTION_MODELS_URL, { signal }, 'OpenRouter models');
    const remote = (json?.data || [])
      .filter(m => (m.architecture?.output_modalities || []).includes('transcription'))
      .map(normalizeRemoteModel);
    const added = mergeRemoteModels(remote);
    try {
      localStorage.setItem(MODELS_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), models: remote }));
    } catch { /* quota: ignore */ }
    return added;
  } catch (err) {
    console.warn('[models] could not refresh OpenRouter catalog', err);
    return 0;
  }
}

/* ============================================================ *
 * COST ESTIMATE (shared by main app + upload app)
 * Returns null when the price is unknown.
 * ============================================================ */
export function estimateCost(model, durationSec, completionTokens = null) {
  const p = model?.pricing;
  if (!p) return null;
  const durMin = durationSec / 60;
  switch (p.type) {
    case 'per_second': return p.perSec * durationSec;
    case 'per_minute': return p.perMin * durMin;
    case 'multimodal': {
      let audioCost = 0;
      if (p.audioPerSec)        audioCost = p.audioPerSec * durationSec;
      else if (p.audioPerToken) audioCost = p.audioPerToken * (p.audioTokensPerSec || 1500) * durationSec;
      const outTokens = completionTokens != null ? completionTokens : 195 * durMin; // fallback estimate
      const textCost = (p.textOutPerToken || 0) * outTokens;
      return audioCost + textCost;
    }
  }
  return null;
}

