import { state, saveState } from '../src/shared/state.js';
import { decodeTo16kMono, trimWithVAD } from '../src/shared/audio-codec.js';
import { MODELS, estimateCost, refreshModelsFromOpenRouter } from '../src/shared/models.js';
import { normalizeTier, postProcessTranscript, ppSettingsFromState, rawSummaryText } from '../src/shared/postprocess.js';
import { createToast, isTypingTarget } from '../src/shared/dom.js';
import {
  extensionToFormat,
  EXTENSION_TO_FORMAT,
  postOpenRouterTranscription
} from '../src/shared/openrouter.js';

/* ============================================================ *
 * UPLOAD APP — any OpenRouter speech-to-text model (list fetched
 * live, see src/shared/models.js) + optional AI cleanup
 * (src/shared/postprocess.js). Settings (keys, language, vocabulary,
 * AI cleanup) are shared with the main app via sttbench.v1; the VAD
 * toggle and the last transcript live in sttbench.upload.v1.
 * ============================================================ */

const LANG_OPTIONS = [
  { value: 'fr', label: 'Français (default)' },
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Español' },
  { value: 'de', label: 'Deutsch' },
  { value: 'it', label: 'Italiano' },
  { value: 'pt', label: 'Português' },
  { value: '',   label: '— auto-detect —' }
];

const DEFAULT_WHISPER_ID = 'openai/whisper-large-v3-turbo';
const UPLOAD_STORAGE_KEY = 'sttbench.upload.v1';
const MAX_BYTES = 18 * 1024 * 1024;

const $ = (id) => document.getElementById(id);
const dropZone        = $('drop-zone');
const fileInput       = $('file-input');
const modelSelect     = $('model-select');
const langSelect      = $('lang-select');
const drawerLangSelect = $('drawer-lang-select');
const costStrip       = $('cost-strip');
const errorBanner     = $('error-banner');
const btnTranscribe   = $('btn-transcribe');
const btnCancel       = $('btn-cancel');
const breadcrumb      = $('phase-breadcrumb');
const chrono          = $('chrono');
const transcriptPre   = $('transcript-output');
const transcriptLabel = $('transcript-label');
const resultActions   = $('result-actions');
const btnCleanup      = $('btn-cleanup');
const rawOutput       = $('raw-output');
const drawer          = $('drawer');
const drawerBackdrop  = $('drawer-backdrop');
const vadCheckbox     = $('vad-enabled');

const showToast = createToast($('toast'), 1500);

// Module-scoped state
let selectedFile = null;
let selectedDurationSec = 0;
let abortCtrl = null;
let chronoTimer = null;
let inFlight = false;

/* ---------- upload-state (localStorage sttbench.upload.v1) ---------- */

const uploadState = (() => {
  try {
    const parsed = JSON.parse(localStorage.getItem(UPLOAD_STORAGE_KEY) || '{}');
    return { vadEnabled: !!parsed.vadEnabled, lastTranscript: parsed.lastTranscript ?? null };
  } catch {
    return { vadEnabled: false, lastTranscript: null };
  }
})();

function saveUploadState() {
  try {
    localStorage.setItem(UPLOAD_STORAGE_KEY, JSON.stringify(uploadState));
  } catch (err) {
    console.error('[upload] saveUploadState failed', err);
  }
}

function persistLastTranscript(entry) {
  uploadState.lastTranscript = entry;
  saveUploadState();
}

/* ---------- formatting ---------- */

function fmtDuration(sec) {
  if (sec < 60) return `${sec.toFixed(1)} s`;
  return fmtMinSec(sec);
}

function fmtMinSec(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/* ---------- populate selects ---------- */

/* Every OpenRouter dedicated STT model (curated + fetched live). They all
 * share the /audio/transcriptions endpoint, which accepts the file natively. */
function populateModelSelect() {
  const previous = modelSelect.value;
  const models = MODELS.filter(m => m.provider === 'openrouter' && m.endpoint === 'transcription');
  modelSelect.innerHTML = '';
  const groups = [
    ['Curated', models.filter(m => !m.dynamic)],
    ['More on OpenRouter (newest first)', models.filter(m => m.dynamic)]
  ];
  for (const [label, list] of groups) {
    if (!list.length) continue;
    const og = document.createElement('optgroup');
    og.label = label;
    for (const m of list) og.appendChild(new Option(`${m.name} — ${m.priceLabel}`, m.id));
    modelSelect.appendChild(og);
  }
  const wanted = previous || DEFAULT_WHISPER_ID;
  if (models.some(m => m.id === wanted)) modelSelect.value = wanted;
}

/* Language — one selector in the page, one in the drawer, both bound to
 * state.lang (shared with the main app via sttbench.v1). */
function wireLangSelects() {
  for (const select of [langSelect, drawerLangSelect]) {
    for (const { value, label } of LANG_OPTIONS) select.appendChild(new Option(label, value));
    select.value = state.lang ?? 'fr';
    select.addEventListener('change', () => {
      state.lang = select.value;
      saveState();
      langSelect.value = drawerLangSelect.value = state.lang;
    });
  }
}

/* ---------- error banner ---------- */

function showError(msg) {
  errorBanner.textContent = msg;
  errorBanner.hidden = false;
}

function clearError() {
  errorBanner.textContent = '';
  errorBanner.hidden = true;
}

/* ---------- "Previous transcript (<sourceName>)" label ---------- */

function showPreviousLabel(sourceName) {
  transcriptLabel.textContent = `Previous transcript (${sourceName})`;
  transcriptLabel.hidden = false;
}

function clearPreviousLabel() {
  transcriptLabel.textContent = '';
  transcriptLabel.hidden = true;
}

/* ---------- transcribe-button gating ---------- */

const openRouterKey = () => (state.apiKeys.openrouter || '').trim();

function refreshTranscribeEnabled() {
  btnTranscribe.disabled = inFlight || !selectedFile || !modelSelect.value || !openRouterKey();
}

/* ---------- cost strip ---------- */

function renderCostStrip() {
  const model = MODELS.find(m => m.id === modelSelect.value);
  if (!model || !selectedDurationSec) {
    costStrip.hidden = true;
    costStrip.textContent = '';
    return;
  }
  const cost = estimateCost(model, selectedDurationSec);
  const costLabel = cost == null ? 'unknown' : '$' + cost.toFixed(4);
  costStrip.textContent =
    `Estimated cost: ${costLabel} (${fmtDuration(selectedDurationSec)} · ${model.priceLabel})`;
  costStrip.hidden = false;
}

/* ---------- file handling ---------- */

function rejectFile(msg) {
  selectedFile = null;
  selectedDurationSec = 0;
  costStrip.hidden = true;
  showError(msg);
  refreshTranscribeEnabled();
}

async function onFileSelected(file) {
  clearError();
  if (!extensionToFormat(file.name)) {
    rejectFile(`Unsupported format (${Object.keys(EXTENSION_TO_FORMAT).join('/')} only)`);
    return;
  }
  selectedFile = file;

  /* The previous transcript stays displayed, labelled "Previous transcript
   * (<sourceName>)", until a NEW transcription succeeds (atomic replace). */
  const prev = uploadState.lastTranscript;
  if (prev?.sourceName) showPreviousLabel(prev.sourceName);

  try {
    const samples = await decodeTo16kMono(file);
    if (selectedFile !== file) return; // another file was picked meanwhile
    selectedDurationSec = samples.length / 16000;
  } catch (err) {
    if (selectedFile !== file) return;
    console.error('[upload] decode failed', err);
    rejectFile(`Could not decode this audio file: ${err.message || err}`);
    return;
  }
  renderCostStrip();
  refreshTranscribeEnabled();
}

function wireDropZone() {
  dropZone.addEventListener('click', (e) => {
    if (e.target !== fileInput) fileInput.click();
  });
  dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) onFileSelected(f);
  });
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    const f = e.dataTransfer?.files?.[0];
    if (f) onFileSelected(f);
  });
}

/* ---------- breadcrumb (phase indicator) ---------- */

const PHASE_ORDER = ['encoding', 'uploading', 'transcribing', 'cleaning'];

/* Steps before `phase` are done, `phase` is active; no phase = hidden. */
function setPhase(phase) {
  breadcrumb.hidden = !phase;
  for (const el of breadcrumb.querySelectorAll('[data-pp-only]')) {
    el.hidden = !state.postProcessEnabled;
  }
  const idx = phase ? PHASE_ORDER.indexOf(phase) : -1;
  for (const step of breadcrumb.querySelectorAll('.upload-step')) {
    const i = PHASE_ORDER.indexOf(step.dataset.phase);
    step.classList.toggle('done', i < idx);
    step.classList.toggle('active', i === idx);
  }
}

/* ---------- run UI state (+ m:ss chrono) ---------- */

function enterRunning() {
  inFlight = true;
  clearError();
  btnTranscribe.disabled = true;
  btnCancel.hidden = false;
  resultActions.hidden = true;
  const start = performance.now();
  chrono.textContent = '0:00';
  chrono.hidden = false;
  chronoTimer = setInterval(() => {
    chrono.textContent = fmtMinSec((performance.now() - start) / 1000);
  }, 100);
}

function exitRunning() {
  inFlight = false;
  btnCancel.hidden = true;
  setPhase(null);
  clearInterval(chronoTimer);
  chrono.hidden = true;
  refreshTranscribeEnabled();
  refreshCleanupButton();
}

/* ---------- transcribe pipeline ---------- */

async function onTranscribeClick() {
  const file = selectedFile;
  const modelId = modelSelect.value;
  const lang    = langSelect.value;
  const apiKey  = openRouterKey();
  if (inFlight || !file || !modelId || !apiKey) return;

  const vadOn = uploadState.vadEnabled;
  abortCtrl = new AbortController();
  enterRunning();

  try {
    setPhase('encoding');
    const blob = vadOn ? (await trimWithVAD(file)).blob : file;
    const format = vadOn ? 'wav' : extensionToFormat(file.name);
    if (blob.size > MAX_BYTES) {
      const mb = (blob.size / (1024 * 1024)).toFixed(1);
      throw new Error(vadOn
        ? `Post-VAD file > 18 MB (${mb} MB, OpenAI/OpenRouter limit). Disable VAD or use a shorter excerpt.`
        : `File > 18 MB (${mb} MB).`);
    }

    /* Upload and transcription are one request: show "transcribing" (and
     * "uploading" as done) as soon as it is in flight. */
    setPhase('transcribing');
    const result = await postOpenRouterTranscription({
      blob, modelId, language: lang, prompt: state.sttPrompt, apiKey, format,
      signal: abortCtrl.signal
    });

    const raw = result.text || '';
    let text = raw;
    let ppError = null;
    let ppCost = 0;
    let ppLabel = null;

    /* Optional — AI cleanup */
    if (state.postProcessEnabled && raw.trim()) {
      setPhase('cleaning');
      try {
        const pp = await postProcessTranscript({
          text: raw,
          keys: state.apiKeys,
          settings: ppSettingsFromState(state),
          signal: abortCtrl.signal
        });
        text = pp.text;
        ppLabel = pp.label;
        if (pp.costUsd != null) ppCost = pp.costUsd;
      } catch (err) {
        // Cancelled or failed: keep the (already paid) raw transcript.
        const aborted = err?.name === 'AbortError';
        if (!aborted) console.error('[upload] post-processing failed', err);
        ppError = aborted ? 'cancelled' : err?.message || String(err);
        showToast(`AI cleanup ${aborted ? 'cancelled' : 'failed'} — raw transcript kept`, aborted ? 'info' : 'error');
      }
    }

    // Atomic replace: display first, localStorage last.
    transcriptPre.textContent = text;
    renderRaw(raw !== text || ppError ? raw : null, ppError, ppLabel);
    clearPreviousLabel();
    resultActions.hidden = false;

    const model = MODELS.find(m => m.id === modelId);
    const estimated = model ? estimateCost(model, selectedDurationSec) : null;
    const sttCostUsd = typeof result.usage?.cost === 'number' ? result.usage.cost : estimated;
    persistLastTranscript({
      text,
      raw: raw !== text ? raw : null,
      ppLabel: raw !== text ? ppLabel : null,
      sourceName: file.name,
      modelId,
      lang,
      durationSec: selectedDurationSec,
      sttCostUsd,
      costUsd: sttCostUsd == null ? null : sttCostUsd + ppCost,
      timestamp: Date.now()
    });
  } catch (err) {
    const isAbort = err?.name === 'AbortError' || /aborted/i.test(err?.message || '');
    showError(isAbort ? 'Transcription cancelled.' : `Transcription error: ${err?.message || err}`);
  } finally {
    abortCtrl = null;
    exitRunning();
  }
}

/* ---------- result: download / copy / raw / cleanup ---------- */

/* Source of truth: the <pre> (last successful run, or hydrated at load). */
const currentTranscriptText = () => transcriptPre.textContent || '';

function onDownloadClick() {
  const text = currentTranscriptText();
  if (!text) {
    showToast('No transcript to download', 'error');
    return;
  }
  const sourceName = uploadState.lastTranscript?.sourceName || selectedFile?.name || 'transcript';
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = sourceName.replace(/\.[^.]+$/, '') + '.txt';
  // Firefox historically needed the anchor in the DOM.
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

async function onCopyClick() {
  const text = currentTranscriptText();
  if (!text) {
    showToast('No transcript to copy', 'error');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast('Copied ✓', 'success');
  } catch (err) {
    showToast('Copy failed: ' + (err?.message || err), 'error');
  }
}

/* Raw transcript (before AI cleanup), collapsed under the result. */
function renderRaw(raw, ppError = null, ppLabel = null) {
  rawOutput.hidden = raw == null && !ppError;
  $('raw-summary').textContent = rawSummaryText(ppError, ppLabel);
  $('raw-text').textContent = ppError || raw == null ? '' : raw;
}

/* "✨ Clean up" on the displayed transcript — for when the checkbox was
 * forgotten, or to redo it with another model (a redo starts again from
 * the raw transcript). */
function refreshCleanupButton() {
  btnCleanup.textContent = uploadState.lastTranscript?.raw ? '✨ Redo cleanup' : '✨ Clean up';
  btnCleanup.disabled = inFlight;
}

async function onCleanupClick() {
  if (inFlight) return;
  const last = uploadState.lastTranscript;
  const source = last?.raw || currentTranscriptText();
  if (!source.trim()) { showToast('No transcript to clean up', 'error'); return; }
  inFlight = true;
  clearError();
  btnCleanup.disabled = true;
  btnCleanup.textContent = '✨ Cleaning…';
  refreshTranscribeEnabled();
  try {
    const pp = await postProcessTranscript({
      text: source, keys: state.apiKeys, settings: ppSettingsFromState(state)
    });
    transcriptPre.textContent = pp.text;
    renderRaw(source, null, pp.label);
    if (last) {
      const baseCost = last.sttCostUsd !== undefined ? last.sttCostUsd : last.costUsd;
      persistLastTranscript({
        ...last,
        text: pp.text,
        raw: source,
        ppLabel: pp.label,
        sttCostUsd: baseCost,
        costUsd: baseCost == null ? null : baseCost + (pp.costUsd || 0)
      });
    }
    showToast('Cleaned up ✓', 'success');
  } catch (err) {
    showError(`AI cleanup error: ${err?.message || err}`);
  } finally {
    inFlight = false;
    refreshTranscribeEnabled();
    refreshCleanupButton();
  }
}

function hydrateFromLastTranscript() {
  const last = uploadState.lastTranscript;
  if (!last?.text) return;
  transcriptPre.textContent = last.text;
  renderRaw(last.raw ?? null, null, last.ppLabel ?? null);
  resultActions.hidden = false;
  if (last.sourceName) showPreviousLabel(last.sourceName);
}

/* ---------- settings drawer ---------- */

function setDrawerOpen(open) {
  drawer.classList.toggle('open', open);
  drawerBackdrop.classList.toggle('open', open);
}
const toggleDrawer = () => setDrawerOpen(!drawer.classList.contains('open'));

/* Settings button + close + backdrop. The global `,` shortcut toggles the
 * drawer (parity with the main app), except while typing or with a modifier. */
function wireDrawer() {
  $('settings-btn').addEventListener('click', toggleDrawer);
  $('drawer-close').addEventListener('click', () => setDrawerOpen(false));
  drawerBackdrop.addEventListener('click', () => setDrawerOpen(false));
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
    if (e.key === ',') {
      e.preventDefault();
      toggleDrawer();
    }
  });
}

/* API keys (OpenRouter, and Anthropic for the AI cleanup only) — shared
 * with the main app via sttbench.v1. Saved live on input (`change` covers
 * autofill); the Save button only adds a toast. */
function wireKeyForm(formId, inputId, provider, label) {
  const input = $(inputId);
  input.value = state.apiKeys[provider] || '';
  const persist = () => {
    state.apiKeys[provider] = input.value.trim();
    saveState();
    refreshTranscribeEnabled();
  };
  input.addEventListener('input', persist);
  input.addEventListener('change', persist);
  $(formId).addEventListener('submit', (e) => {
    e.preventDefault();
    persist();
    const saved = !!state.apiKeys[provider];
    showToast(`${label} key ${saved ? 'saved' : 'cleared'}`, saved ? 'success' : 'info');
  });
}

/* VAD toggle — stored separately (sttbench.upload.v1.vadEnabled), off by
 * default. The amber warning shows only while it is on. */
function wireVadToggle() {
  const refreshWarning = () => { $('vad-warning').hidden = !vadCheckbox.checked; };
  vadCheckbox.checked = uploadState.vadEnabled;
  refreshWarning();
  vadCheckbox.addEventListener('change', () => {
    uploadState.vadEnabled = vadCheckbox.checked;
    saveUploadState();
    refreshWarning();
  });
}

/* ---------- init ---------- */

function init() {
  populateModelSelect();
  wireLangSelects();
  wireDropZone();
  wireDrawer();
  wireKeyForm('key-form', 'key-input', 'openrouter', 'OpenRouter');
  wireKeyForm('anthropic-key-form', 'anthropic-key-input', 'anthropic', 'Anthropic');
  wireVadToggle();

  const sttHint = $('stt-hint');
  sttHint.value = state.sttPrompt || '';
  sttHint.addEventListener('input', () => { state.sttPrompt = sttHint.value; saveState(); });

  btnTranscribe.addEventListener('click', onTranscribeClick);
  btnCancel.addEventListener('click', () => abortCtrl?.abort());
  $('btn-download').addEventListener('click', onDownloadClick);
  $('btn-copy').addEventListener('click', onCopyClick);
  btnCleanup.addEventListener('click', onCleanupClick);
  modelSelect.addEventListener('change', () => {
    renderCostStrip();
    refreshTranscribeEnabled();
  });

  const ppTierSelect = $('pp-tier');
  ppTierSelect.value = normalizeTier(state.postProcessTier);
  ppTierSelect.addEventListener('change', () => {
    state.postProcessTier = ppTierSelect.value;
    saveState();
  });
  const ppCheckbox = $('pp-enabled');
  ppCheckbox.checked = !!state.postProcessEnabled;
  ppCheckbox.addEventListener('change', () => {
    state.postProcessEnabled = ppCheckbox.checked;
    saveState();
  });

  hydrateFromLastTranscript();
  refreshCleanupButton();
  refreshTranscribeEnabled();
  if (!openRouterKey()) setDrawerOpen(true);

  // Pull the live list of OpenRouter transcription models (non-blocking).
  refreshModelsFromOpenRouter().then(() => {
    populateModelSelect();
    renderCostStrip();
    refreshTranscribeEnabled();
  });
}

init();
