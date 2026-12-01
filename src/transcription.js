import { cachedResults, currentAudioId, hasFreshSuccess, recordedBlob, recordedDurationSec } from './audio.js';
import { MODELS, estimateCost, isModelAvailable } from './shared/models.js';
import { state } from './shared/state.js';
import { dom, setCardCleaning, setCardError, setCardLoading, setCardResult, showToast } from './ui.js';
import { postProcessTranscript, ppSettingsFromState } from './shared/postprocess.js';
import { postOpenRouterTranscription } from './shared/openrouter.js';
import { blobToWav } from './shared/audio-codec.js';

export function fmtCost(usd) {
  if (usd == null) return '—';
  if (usd < 0.0001) return '<$0.0001';
  if (usd < 0.01)   return '$' + usd.toFixed(5);
  return '$' + usd.toFixed(4);
}

export function refreshCostStrip() {
  const dur = recordedDurationSec || 0;
  dom.costStrip.innerHTML = '';
  const sel = state.selectedModelIds.map(id => MODELS.find(m => m.id === id)).filter(Boolean);
  const available = sel.filter(isModelAvailable);
  const blocked = sel.filter(m => !isModelAvailable(m));

  if (sel.length === 0 || dur === 0) {
    dom.costStrip.innerHTML = dur === 0
      ? '<span style="color: var(--text-3)">record audio to see cost estimates</span>'
      : '<span style="color: var(--text-3)">no model selected</span>';
    if (blocked.length > 0) {
      const warn = document.createElement('span');
      warn.style.color = 'var(--accent-2)';
      warn.textContent = ` · ${blocked.length} model(s) need API key`;
      dom.costStrip.appendChild(warn);
    }
    return;
  }
  for (const m of available) {
    const cost = estimateCost(m, dur);
    if (cost == null) continue;
    const item = document.createElement('span');
    item.className = 'cost-item';
    item.innerHTML = `<span>${shortName(m)}</span><span class="mid">·</span><b>${fmtCost(cost)}</b>`;
    dom.costStrip.appendChild(item);
  }
  if (blocked.length > 0) {
    const warn = document.createElement('span');
    warn.className = 'cost-item';
    warn.style.color = 'var(--accent-2)';
    warn.innerHTML = `<span>⚠ ${blocked.length} model(s) disabled — missing API key</span>`;
    dom.costStrip.appendChild(warn);
  }
}

function shortName(m) {
  return m.id.split('/').pop().replace('-preview', '').replace(/-\d{4}$/, '');
}

export function refreshSelectedLabel() {
  const sel = state.selectedModelIds.map(id => MODELS.find(m => m.id === id)).filter(Boolean);
  if (sel.length === 0) {
    dom.selectedLabel.textContent = '— No model selected —';
    return;
  }
  if (sel.length === 1) {
    const m = sel[0];
    const blocked = !isModelAvailable(m);
    const blockedTag = blocked ? ` · <span style="color: var(--accent-2)">⚠ missing ${m.requiredKey} key</span>` : '';
    dom.selectedLabel.innerHTML =
      `<span style="color: var(--text-2)">${m.name}</span>` +
      ` · <span style="color: var(--text-3)">${m.id}</span>` +
      ` · <span style="color: var(--accent-2)">${m.priceLabel}</span>` +
      ` · <span style="color: var(--text-3)">${m.provider}</span>` +
      blockedTag;
  } else {
    const blockedCount = sel.filter(m => !isModelAvailable(m)).length;
    const tail = blockedCount > 0
      ? ` · <span style="color: var(--accent-2)">⚠ ${blockedCount} disabled</span>`
      : '';
    dom.selectedLabel.innerHTML =
      `<span style="color: var(--text-2)">${sel.length} models selected</span>` +
      ` · ${sel.map(m => {
        const dim = !isModelAvailable(m) ? 'opacity:0.45;text-decoration:line-through' : '';
        return `<span style="color: var(--text-3); ${dim}">${shortName(m)}</span>`;
      }).join(' · ')}` + tail;
  }
}

export function refreshPromptRowVisibility() {
  const hasMultimodal = state.selectedModelIds
    .map(id => MODELS.find(m => m.id === id))
    .filter(Boolean)
    .some(m => m.endpoint === 'chat');
  dom.promptRow.classList.toggle('show', hasMultimodal);
}

/* ============================================================ *
 * API CALLS
 * ============================================================ */
async function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const dataUrl = r.result;
      const idx = dataUrl.indexOf(',');
      resolve(dataUrl.substring(idx + 1));
    };
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

function blobExtension(blob) {
  const t = (blob.type || '').toLowerCase();
  if (t.includes('webm')) return 'webm';
  if (t.includes('ogg'))  return 'ogg';
  if (t.includes('mp4'))  return 'mp4';
  if (t.includes('wav'))  return 'wav';
  return 'webm';
}

/* ============================================================ *
 * PROVIDER API CALLS (transcription endpoints)
 * Functions that hit each provider's HTTP API to transcribe a blob.
 * Each returns `{ text, costUsd }` or throws.
 * ============================================================ */
/* OpenRouter STT dedicated endpoint — thin wrapper over
 * shared/openrouter.js. Kept on this signature so runTranscriptions
 * and the test surface stay unchanged. */
async function transcribeOpenRouter(model, blob, lang) {
  if (!state.apiKeys.openrouter) throw new Error('OpenRouter API key missing (Settings)');
  // OpenRouter dedicated STT endpoint accepts a fixed list of formats and
  // does NOT include webm. Encode the recorder's webm blob to WAV first.
  const wavBlob = await blobToWav(blob);
  return postOpenRouterTranscription({
    blob: wavBlob,
    modelId: model.id,
    language: lang,
    prompt: state.sttPrompt,
    apiKey: state.apiKeys.openrouter,
    format: 'wav',
  });
}

/* OpenRouter chat completions (multimodal audio) */
async function transcribeOpenRouterChat(model, blob, lang, prompt) {
  if (!state.apiKeys.openrouter) throw new Error('OpenRouter API key missing (Settings)');
  // Convert to WAV — Voxtral provider rejects webm; Gemini accepts both but WAV is safer
  const wavBlob = await blobToWav(blob);
  const b64 = await blobToBase64(wavBlob);
  const userContent = [
    { type: 'input_audio', input_audio: { data: b64, format: 'wav' } },
    { type: 'text', text: prompt
        + (lang ? `\n\n(Audio language: ${lang})` : '')
        + ((state.sttPrompt || '').trim() ? `\n\n(Expected vocabulary / context: ${state.sttPrompt.trim()})` : '') }
  ];
  const body = {
    model: model.id,
    messages: [{ role: 'user', content: userContent }]
  };
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${state.apiKeys.openrouter}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://lescientifik.github.io/i_transcript/',
      'X-OpenRouter-Title': 'i_transcript'
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenRouter ${res.status}: ${errText.substring(0, 250)}`);
  }
  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content || '';
  return { text, usage: json.usage || null };
}

/* Mistral STT dedicated endpoint (multipart form-data, OpenAI-compatible) */
async function transcribeMistral(model, blob, lang) {
  if (!state.apiKeys.mistral) throw new Error('Mistral API key missing (Settings)');
  // WAV is universally accepted; webm support varies
  const wavBlob = await blobToWav(blob);
  const fd = new FormData();
  fd.append('file', wavBlob, 'audio.wav');
  fd.append('model', model.id);
  if (lang) fd.append('language', lang);
  const res = await fetch('https://api.mistral.ai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${state.apiKeys.mistral}` },
    body: fd
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Mistral ${res.status}: ${errText.substring(0, 250)}`);
  }
  const json = await res.json();
  return { text: json.text || '', usage: json.usage || null };
}

async function transcribeWith(model, blob, lang, prompt) {
  if (model.provider === 'openrouter' && model.endpoint === 'transcription')
    return transcribeOpenRouter(model, blob, lang);
  if (model.provider === 'openrouter' && model.endpoint === 'chat')
    return transcribeOpenRouterChat(model, blob, lang, prompt);
  if (model.provider === 'mistral' && model.endpoint === 'transcription')
    return transcribeMistral(model, blob, lang);
  throw new Error(`Unknown provider/endpoint combo for ${model.id}`);
}

/* ============================================================ *
 * RUN ALL TRANSCRIPTIONS
 * ============================================================ */
export async function runTranscriptions() {
  if (!recordedBlob) { showToast('No audio recorded', 'error'); return; }
  const sel = state.selectedModelIds.map(id => MODELS.find(m => m.id === id)).filter(Boolean);
  if (sel.length === 0) { showToast('No model selected', 'error'); return; }

  const lang = state.lang;
  const prompt = (dom.promptText.value || state.defaultPrompt).trim();
  const dur = recordedDurationSec;

  // Mark blocked models with a clear error; skip models already transcribed for
  // the current audio (no re-charging on unchanged audio); only run the rest.
  const runnable = [];
  for (const m of sel) {
    if (!isModelAvailable(m)) {
      const keyName = m.requiredKey === 'openrouter' ? 'OpenRouter' : 'Mistral';
      setCardError(m.id, `Disabled — missing ${keyName} API key. Open settings (,) to add it.`);
      continue;
    }
    if (hasFreshSuccess(m.id)) continue; // already done for this audio
    setCardLoading(m.id);
    runnable.push(m);
  }
  if (runnable.length === 0) {
    const allDone = sel.every(m => isModelAvailable(m) && hasFreshSuccess(m.id));
    if (allDone) showToast('Already transcribed for this audio', 'info');
    else showToast('All selected models are disabled — add API keys', 'error');
    return;
  }

  const postProcess = !!state.postProcessEnabled;

  // Run available ones in parallel
  await Promise.all(runnable.map(async (m) => {
    try {
      const { text, usage } = await transcribeWith(m, recordedBlob, lang, prompt);
      // Prefer the real cost reported by OpenRouter; fall back to our estimate.
      let cost = typeof usage?.cost === 'number'
        ? usage.cost
        : estimateCost(m, dur, m.pricing.type === 'multimodal' ? (usage?.completion_tokens ?? null) : null);
      const raw = text || '';
      if (!postProcess || !raw.trim()) {
        setCardResult(m.id, raw || '— empty result —', cost, dur, { sttCost: cost });
        return;
      }
      await cleanupAndShow(m.id, raw, { raw, sttCost: cost, dur });
    } catch (err) {
      console.error(err);
      setCardError(m.id, err.message || String(err));
    }
  }));
}

/* ============================================================ *
 * AI CLEANUP (after transcription, or on demand)
 * ============================================================ */
export function ppTierShortLabel() {
  return { haiku: 'Haiku', sonnet: 'Sonnet' }[state.postProcessTier] || 'custom model';
}

async function cleanupAndShow(modelId, source, { raw, sttCost, dur }) {
  setCardCleaning(modelId, source, ppTierShortLabel());
  try {
    const pp = await postProcessTranscript({
      text: source,
      keys: state.apiKeys,
      settings: ppSettingsFromState(state)
    });
    const cost = sttCost != null && pp.costUsd != null ? sttCost + pp.costUsd : sttCost;
    setCardResult(modelId, pp.text, cost, dur, { raw, sttCost, ppLabel: pp.label });
  } catch (ppErr) {
    console.error(ppErr);
    setCardResult(modelId, source, sttCost, dur, { raw, sttCost, ppError: ppErr.message || String(ppErr) });
    showToast('AI cleanup failed — raw transcript kept', 'error');
  }
}

/* "✨ clean up" on an existing result — for when the checkbox was
 * forgotten, or to redo it with another model. First cleanup works on
 * the text as displayed (manual edits included); a redo starts again
 * from the raw transcript. */
export async function cleanupResult(modelId) {
  const c = cachedResults[modelId];
  if (!c || c.audioId !== currentAudioId || c.text == null || c.text.startsWith('— ')) {
    showToast('No transcript to clean up', 'error');
    return;
  }
  const card = dom.resultsContainer.querySelector(`.card[data-model-id="${CSS.escape(modelId)}"]`);
  if (card?.querySelector('.card-body.cleaning, .card-body.loading')) return;
  const alreadyCleaned = !!c.ppLabel && c.raw != null;
  const source = alreadyCleaned ? c.raw : c.text;
  await cleanupAndShow(modelId, source, {
    raw: source,
    sttCost: c.sttCost !== undefined ? c.sttCost : c.costUsd,
    dur: c.durationSec
  });
}
