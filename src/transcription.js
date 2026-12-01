import { cachedResults, currentAudioId, hasFreshSuccess, inFlightModels, recordedBlob, recordedDurationSec, updateRecorderUI } from './audio.js';
import { KEY_LABELS, estimateCost, isModelAvailable, selectedModels } from './shared/models.js';
import { state } from './shared/state.js';
import { dom, findCard, setCardCleaning, setCardError, setCardLoading, setCardResult, showToast } from './ui.js';
import { normalizeTier, postProcessTranscript, ppSettingsFromState } from './shared/postprocess.js';
import { postOpenRouterTranscription } from './shared/openrouter.js';
import { OPENROUTER_BASE, blobToBase64, fetchJson, openRouterHeaders } from './shared/http.js';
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
  const sel = selectedModels();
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
  const sel = selectedModels();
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
  dom.promptRow.classList.toggle('show', selectedModels().some(m => m.endpoint === 'chat'));
}

/* ============================================================ *
 * PROVIDER API CALLS
 * Each takes the recording already encoded to WAV (OpenRouter's STT
 * endpoint and Voxtral reject webm; WAV is accepted everywhere) and
 * returns `{ text, usage }` or throws. Keys were checked by the caller.
 * ============================================================ */
function transcribeOpenRouter(model, wav, lang) {
  return postOpenRouterTranscription({
    blob: wav,
    modelId: model.id,
    language: lang,
    prompt: state.sttPrompt,
    apiKey: state.apiKeys.openrouter,
    format: 'wav',
  });
}

/* OpenRouter chat completions (multimodal audio) */
async function transcribeOpenRouterChat(model, wav, lang, prompt) {
  const hint = (state.sttPrompt || '').trim();
  const text = prompt
    + (lang ? `\n\n(Audio language: ${lang})` : '')
    + (hint ? `\n\n(Expected vocabulary / context: ${hint})` : '');
  const json = await fetchJson(`${OPENROUTER_BASE}/chat/completions`, {
    method: 'POST',
    headers: openRouterHeaders(state.apiKeys.openrouter),
    body: JSON.stringify({
      model: model.id,
      messages: [{ role: 'user', content: [
        { type: 'input_audio', input_audio: { data: await blobToBase64(wav), format: 'wav' } },
        { type: 'text', text }
      ] }]
    })
  }, 'OpenRouter');
  return { text: json?.choices?.[0]?.message?.content || '', usage: json.usage || null };
}

/* Mistral STT dedicated endpoint (multipart form-data, OpenAI-compatible) */
async function transcribeMistral(model, wav, lang) {
  const fd = new FormData();
  fd.append('file', wav, 'audio.wav');
  fd.append('model', model.id);
  if (lang) fd.append('language', lang);
  const json = await fetchJson('https://api.mistral.ai/v1/audio/transcriptions', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${state.apiKeys.mistral}` },
    body: fd
  }, 'Mistral');
  return { text: json.text || '', usage: json.usage || null };
}

function transcribeWith(model, wav, lang, prompt) {
  if (model.provider === 'openrouter' && model.endpoint === 'transcription')
    return transcribeOpenRouter(model, wav, lang);
  if (model.provider === 'openrouter' && model.endpoint === 'chat')
    return transcribeOpenRouterChat(model, wav, lang, prompt);
  if (model.provider === 'mistral' && model.endpoint === 'transcription')
    return transcribeMistral(model, wav, lang);
  throw new Error(`Unknown provider/endpoint combo for ${model.id}`);
}

/* ============================================================ *
 * RUN ALL TRANSCRIPTIONS
 * ============================================================ */
export async function runTranscriptions() {
  if (!recordedBlob) { showToast('No audio recorded', 'error'); return; }
  const sel = selectedModels();
  if (sel.length === 0) { showToast('No model selected', 'error'); return; }

  const lang = state.lang;
  const prompt = (dom.promptText.value || state.defaultPrompt).trim();
  const dur = recordedDurationSec;

  // Mark blocked models with a clear error; skip models already transcribed for
  // the current audio (no re-charging on unchanged audio); only run the rest.
  const runnable = [];
  for (const m of sel) {
    if (!isModelAvailable(m)) {
      setCardError(m.id, `Disabled — missing ${KEY_LABELS[m.requiredKey]} API key. Open settings (,) to add it.`);
      continue;
    }
    if (hasFreshSuccess(m.id) || inFlightModels.has(m.id)) continue; // done or running
    setCardLoading(m.id);
    runnable.push(m);
  }
  if (runnable.length === 0) {
    if (sel.some(m => inFlightModels.has(m.id))) return; // still running
    const allDone = sel.every(m => isModelAvailable(m) && hasFreshSuccess(m.id));
    if (allDone) showToast('Already transcribed for this audio', 'info');
    else showToast('All selected models are disabled — add API keys', 'error');
    return;
  }

  const postProcess = !!state.postProcessEnabled;
  // Encode once for all models; a failure shows on every card.
  const wavPromise = blobToWav(recordedBlob);
  wavPromise.catch(() => {}); // handled per model below

  runnable.forEach(m => inFlightModels.add(m.id));
  updateRecorderUI(); // disables Send until something is runnable again

  // Run available ones in parallel
  await Promise.all(runnable.map(async (m) => {
    try {
      const { text, usage } = await transcribeWith(m, await wavPromise, lang, prompt);
      // Prefer the real cost reported by OpenRouter; fall back to our estimate.
      const cost = typeof usage?.cost === 'number'
        ? usage.cost
        : estimateCost(m, dur, usage?.completion_tokens ?? null);
      const raw = text || '';
      if (!postProcess || !raw.trim()) {
        setCardResult(m.id, raw || '— empty result —', cost, dur, { sttCost: cost });
        return;
      }
      await cleanupAndShow(m.id, raw, { raw, sttCost: cost, dur });
    } catch (err) {
      console.error(err);
      setCardError(m.id, err.message || String(err));
    } finally {
      inFlightModels.delete(m.id);
      updateRecorderUI();
    }
  }));
}

/* ============================================================ *
 * AI CLEANUP (after transcription, or on demand)
 * ============================================================ */
async function cleanupAndShow(modelId, source, { raw, sttCost, dur }) {
  setCardCleaning(modelId, source, { haiku: 'Haiku', sonnet: 'Sonnet' }[normalizeTier(state.postProcessTier)] || 'custom model');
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
  if (findCard(modelId)?.querySelector('.card-body.cleaning, .card-body.loading')) return;
  const alreadyCleaned = !!c.ppLabel && c.raw != null;
  const source = alreadyCleaned ? c.raw : c.text;
  await cleanupAndShow(modelId, source, {
    raw: source,
    sttCost: c.sttCost !== undefined ? c.sttCost : c.costUsd,
    dur: c.durationSec
  });
}
