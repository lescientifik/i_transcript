import { cachedResults, cancelRecording, currentAudioId, getModelsToRun, isRecording, recordedBlob, startRecording, stopRecording, updateRecorderUI } from './audio.js';
import { MODELS, isModelAvailable } from './shared/models.js';
import { saveState, state } from './shared/state.js';
import { cleanupResult, fmtCost, refreshCostStrip, refreshPromptRowVisibility, refreshSelectedLabel, runTranscriptions } from './transcription.js';
import { getVad } from './shared/audio-codec.js';
import { DEFAULT_ANTHROPIC_POSTPROCESS_MODEL, DEFAULT_PP_EFFORT, DEFAULT_PP_TIER, DEFAULT_POSTPROCESS_MODEL, DEFAULT_POSTPROCESS_PROMPT, PP_TIERS, prettyModelName } from './shared/postprocess.js';

/* ============================================================ *
 * DOM REFS
 * ============================================================ */
const $ = (id) => document.getElementById(id);
export const dom = {
  selectedLabel: $('selected-label'),
  costStrip: $('cost-strip'),
  recBtn: $('rec-btn'),
  recBtnLabel: $('rec-btn-label'),
  timer: $('timer'),
  recStatus: $('rec-status'),
  langSelect: $('lang-select'),
  sendBtn: $('send-btn'),
  sendKbd: $('send-kbd'),
  promptRow: $('prompt-row'),
  promptText: $('prompt-text'),
  resultsContainer: $('results-container'),
  drawerBackdrop: $('drawer-backdrop'),
  drawer: $('drawer'),
  drawerClose: $('drawer-close'),
  settingsBtn: $('settings-btn'),
  keyProvider: $('key-provider'),
  keyForm: $('key-form'),
  keyUsername: $('key-username'),
  keyInput: $('key-input'),
  keySaved: $('key-saved'),
  keySavedLabel: $('key-saved-label'),
  keyEditBtn: $('key-edit-btn'),
  keyClearBtn: $('key-clear-btn'),
  modelList: $('model-list'),
  defaultPrompt: $('default-prompt'),
  autoRunCopy: $('auto-run-copy'),
  vadEnabled: $('vad-enabled'),
  ppEnabled: $('pp-enabled'),
  ppEnabledDrawer: $('pp-enabled-drawer'),
  ppModel: $('pp-model'),
  ppAnthropicModel: $('pp-anthropic-model'),
  ppRoute: $('pp-route'),
  ppTier: $('pp-tier'),
  ppTierDrawer: $('pp-tier-drawer'),
  ppEffort: $('pp-effort'),
  ppCustom: $('pp-custom'),
  scCleanup: $('sc-cleanup'),
  ppPrompt: $('pp-prompt'),
  ppReset: $('pp-reset'),
  modelFilter: $('model-filter'),
  drawerLangSelect: $('drawer-lang-select'),
  sttHint: $('stt-hint'),
  modelCatalogStatus: $('model-catalog-status'),
  scRecord: $('sc-record'),
  scCancel: $('sc-cancel'),
  scSend: $('sc-send'),
  scCopy: $('sc-copy'),
  scSettings: $('sc-settings'),
  toast: $('toast')
};

/* ============================================================ *
 * RESULTS RENDERING
 * ============================================================ */
export function renderResultsLayout() {
  dom.resultsContainer.className = '';
  dom.resultsContainer.innerHTML = '';
  const sel = state.selectedModelIds.map(id => MODELS.find(m => m.id === id)).filter(Boolean);

  if (sel.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = `
      <div class="big">No model selected</div>
      <div class="small">open settings (,) to pick at least one</div>`;
    dom.resultsContainer.appendChild(empty);
    return;
  }

  const grid = document.createElement('div');
  grid.className = 'results';
  grid.classList.add(sel.length === 1 ? 'cols-1' : sel.length === 2 ? 'cols-2' : 'cols-3');

  for (const m of sel) {
    grid.appendChild(makeCard(m));
  }
  dom.resultsContainer.appendChild(grid);

  // Replay cached results so model-selection changes don't wipe paid transcripts.
  for (const m of sel) {
    const cached = cachedResults[m.id];
    if (!cached || cached.audioId !== currentAudioId) continue;
    if (cached.text != null) setCardResult(m.id, cached.text, cached.costUsd, cached.durationSec, { raw: cached.raw, ppError: cached.ppError, sttCost: cached.sttCost, ppLabel: cached.ppLabel, replay: true });
    else if (cached.error) setCardError(m.id, cached.error);
  }
}

function makeCard(model) {
  const card = document.createElement('div');
  card.className = 'card';
  card.dataset.modelId = model.id;
  const available = isModelAvailable(model);
  if (!available) card.classList.add('unavailable');

  const head = document.createElement('div');
  head.className = 'card-head';
  head.innerHTML = `
    <div>
      <div class="card-name">${model.name}</div>
      <div class="card-meta">
        <span class="provider-tag ${model.provider}">${model.provider}</span>
        <span style="font-family: var(--mono); color: var(--text-3)">${model.id}</span>
      </div>
    </div>
    <div class="card-cost" data-cost-slot>
      <b>${model.priceLabel}</b>
      <span class="duration"></span>
    </div>`;
  card.appendChild(head);

  const body = document.createElement('div');
  body.className = 'card-body empty';
  body.dataset.bodySlot = '';
  if (!available) {
    const keyName = model.requiredKey === 'openrouter' ? 'OpenRouter' : 'Mistral';
    body.textContent = `⚠ Disabled — missing ${keyName} API key`;
  } else {
    body.textContent = '— no result yet —';
  }
  card.appendChild(body);

  // Raw (pre-AI-cleanup) transcript, collapsed. Filled by setCardResult.
  const rawBox = document.createElement('details');
  rawBox.className = 'card-raw';
  rawBox.dataset.rawSlot = '';
  rawBox.hidden = true;
  rawBox.innerHTML = '<summary></summary><div class="card-raw-text"></div>';
  card.appendChild(rawBox);

  const isMono = state.selectedModelIds.length === 1;
  const foot = document.createElement('div');
  foot.className = 'card-foot';
  foot.innerHTML = `
    <button data-copy-btn disabled>copy text${isMono ? ` <span class="kbd">${shortcutLabel('copy')}</span>` : ''}</button>
    <button data-clean-btn disabled title="Fix spelling, grammar and punctuation with AI (model chosen next to Transcribe)">
      <span data-clean-label>✨ clean up</span>${isMono ? ` <span class="kbd">${shortcutLabel('cleanup')}</span>` : ''}
    </button>
  `;
  foot.querySelector('[data-clean-btn]').addEventListener('click', () => cleanupResult(model.id));
  card.appendChild(foot);

  // Wire copy
  foot.querySelector('[data-copy-btn]').addEventListener('click', () => {
    const txt = body.textContent || '';
    if (txt && !txt.startsWith('⚠') && !txt.startsWith('—')) {
      copyToClipboard(txt, foot.querySelector('[data-copy-btn]'));
    }
  });

  // Persist user edits to the cache so re-renders (e.g. toggling models) keep them.
  body.addEventListener('input', () => {
    const cached = cachedResults[model.id];
    if (cached && cached.audioId === currentAudioId && body.isContentEditable) {
      cached.text = body.textContent || '';
    }
  });

  return card;
}

export function setCardLoading(modelId) {
  const card = dom.resultsContainer.querySelector(`.card[data-model-id="${CSS.escape(modelId)}"]`);
  if (!card) return;
  const body = card.querySelector('[data-body-slot]');
  body.contentEditable = 'false';
  body.className = 'card-body loading';
  body.innerHTML = '<div class="spinner"></div>';
  card.querySelector('[data-copy-btn]').disabled = true;
}

/* Intermediate state while the AI cleanup runs: raw text shown dimmed. */
export function setCardCleaning(modelId, rawText, modelLabel = '') {
  const card = dom.resultsContainer.querySelector(`.card[data-model-id="${CSS.escape(modelId)}"]`);
  if (!card) return;
  const body = card.querySelector('[data-body-slot]');
  body.contentEditable = 'false';
  body.className = 'card-body cleaning';
  body.textContent = rawText;
  const badge = document.createElement('div');
  badge.className = 'cleaning-badge';
  badge.innerHTML = `<div class="spinner"></div><span>AI cleanup${modelLabel ? ' · ' + modelLabel : ''}…</span>`;
  body.prepend(badge);
  card.querySelector('[data-copy-btn]').disabled = true;
  card.querySelector('[data-clean-btn]').disabled = true;
}

export function setCardResult(modelId, text, costUsd, durationSec, extra = {}) {
  const { raw = null, ppError = null, replay = false, ppLabel = null } = extra;
  const sttCost = extra.sttCost !== undefined ? extra.sttCost : costUsd;
  cachedResults[modelId] = { audioId: currentAudioId, text, costUsd, durationSec, raw, ppError, sttCost, ppLabel };
  const card = dom.resultsContainer.querySelector(`.card[data-model-id="${CSS.escape(modelId)}"]`);
  if (!card) return;
  const body = card.querySelector('[data-body-slot]');
  body.className = 'card-body';
  body.textContent = text;
  body.contentEditable = 'true';
  body.spellcheck = false;
  const slot = card.querySelector('[data-cost-slot]');
  slot.innerHTML = `<b>${fmtCost(costUsd)}</b><span class="duration">${durationSec.toFixed(1)}s audio</span>`;
  const rawBox = card.querySelector('[data-raw-slot]');
  if (rawBox) {
    const showRaw = raw != null && (raw !== text || ppError);
    rawBox.hidden = !showRaw;
    if (showRaw) {
      rawBox.querySelector('summary').textContent = ppError
        ? `⚠ AI cleanup failed — showing raw transcript (${ppError.substring(0, 120)})`
        : `raw transcript (before AI cleanup${ppLabel ? ' · ' + ppLabel : ''})`;
      rawBox.classList.toggle('failed', !!ppError);
      rawBox.querySelector('.card-raw-text').textContent = ppError ? '' : raw;
    }
  }
  const copyBtn = card.querySelector('[data-copy-btn]');
  copyBtn.disabled = !text;
  const cleanBtn = card.querySelector('[data-clean-btn]');
  const hasText = !!text && !text.startsWith('— ');
  cleanBtn.disabled = !hasText;
  cleanBtn.querySelector('[data-clean-label]').textContent = ppLabel ? '✨ redo cleanup' : '✨ clean up';
  updateRecorderUI(); // refresh Send button (may now be disabled)
  // Auto-copy in mono mode when the option is on
  if (!replay && state.autoRunCopy && state.selectedModelIds.length === 1 && text) {
    copyToClipboard(text, copyBtn);
  }
}

export function setCardError(modelId, message) {
  cachedResults[modelId] = { audioId: currentAudioId, error: message };
  const card = dom.resultsContainer.querySelector(`.card[data-model-id="${CSS.escape(modelId)}"]`);
  if (!card) return;
  const body = card.querySelector('[data-body-slot]');
  body.contentEditable = 'false';
  body.className = 'card-body error';
  body.textContent = message;
  card.querySelector('[data-copy-btn]').disabled = true;
  card.querySelector('[data-clean-btn]').disabled = true;
}

/* ============================================================ *
 * SETTINGS DRAWER
 * ============================================================ */
export function openDrawer() {
  dom.drawerBackdrop.classList.add('open');
  dom.drawer.classList.add('open');
  dom.keyProvider.value = state.lastKeyProvider;
  syncKeyUI(state.lastKeyProvider);
  dom.defaultPrompt.value = state.defaultPrompt;
  dom.autoRunCopy.checked = !!state.autoRunCopy;
  dom.vadEnabled.checked = !!state.vadEnabled;
  dom.ppEnabledDrawer.checked = !!state.postProcessEnabled;
  dom.drawerLangSelect.value = state.lang;
  dom.sttHint.value = state.sttPrompt || '';
  dom.ppModel.value = state.postProcessModel || '';
  dom.ppAnthropicModel.value = state.postProcessAnthropicModel || '';
  refreshPostProcessRoute();
  dom.ppPrompt.value = state.postProcessPrompt || '';
  dom.scRecord.value = state.shortcuts.record;
  dom.scCancel.value = state.shortcuts.cancel;
  dom.scSend.value = state.shortcuts.send;
  dom.scCopy.value = state.shortcuts.copy;
  dom.scSettings.value = state.shortcuts.settings;
  dom.scCleanup.value = state.shortcuts.cleanup;
  dom.ppEffort.value = state.postProcessEffort || DEFAULT_PP_EFFORT;
  refreshModelList();
}
function closeDrawer() {
  dom.drawerBackdrop.classList.remove('open');
  dom.drawer.classList.remove('open');
}

export function refreshModelList() {
  dom.modelList.innerHTML = '';
  const q = (dom.modelFilter?.value || '').trim().toLowerCase();
  for (const m of MODELS) {
    if (q && !`${m.name} ${m.id} ${m.provider} ${m.tags.join(' ')}`.toLowerCase().includes(q)) continue;
    const isSel = state.selectedModelIds.includes(m.id);
    const available = isModelAvailable(m);
    const item = document.createElement('label');
    item.className = 'model-item' + (isSel ? ' selected' : '') + (available ? '' : ' disabled');
    const keyName = m.requiredKey === 'openrouter' ? 'OpenRouter' : 'Mistral';
    const disabledHint = available ? '' :
      `<div class="model-item-disabled-hint">⚠ Add ${keyName} API key to enable</div>`;
    item.innerHTML = `
      <input type="checkbox" ${isSel ? 'checked' : ''} ${available ? '' : 'disabled'} data-mid="${m.id}">
      <div class="model-item-info">
        <div class="model-item-name">${m.name}</div>
        <div class="model-item-id">${m.id}</div>
        <div class="model-item-price">${m.priceLabel}</div>
        <div class="model-item-tags">
          <span class="model-item-tag ${m.provider}">${m.provider}</span>
          ${m.tags.map(t => `<span class="model-item-tag">${t}</span>`).join('')}
        </div>
        ${disabledHint}
      </div>`;
    item.querySelector('input').addEventListener('change', (e) => {
      if (!available) { e.preventDefault(); e.target.checked = false; return; }
      const checked = e.target.checked;
      if (checked) {
        if (!state.selectedModelIds.includes(m.id)) state.selectedModelIds.push(m.id);
      } else {
        state.selectedModelIds = state.selectedModelIds.filter(x => x !== m.id);
      }
      saveState();
      item.classList.toggle('selected', checked);
      refreshSelectedLabel();
      refreshPromptRowVisibility();
      refreshCostStrip();
      renderResultsLayout();
    });
    dom.modelList.appendChild(item);
  }
}

/* ============================================================ *
 * SHORTCUTS
 * ============================================================ */
function shortcutLabel(action) { return state.shortcuts[action] || ''; }

function keyMatches(e, target) {
  if (!target) return false;
  if (target === 'Enter')  return e.key === 'Enter';
  if (target === 'Space')  return e.code === 'Space';
  if (target === 'Escape') return e.key === 'Escape';
  // Single character match (case-insensitive)
  if (target.length === 1) return e.key.toLowerCase() === target.toLowerCase();
  return false;
}

function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

document.addEventListener('keydown', (e) => {
  // Capture mode for shortcut inputs
  const capturing = document.querySelector('.shortcut-input.capturing');
  if (capturing) {
    e.preventDefault();
    if (e.key === 'Escape') {
      capturing.classList.remove('capturing');
      return;
    }
    let val = e.key;
    if (e.code === 'Space') val = 'Space';
    capturing.value = val;
    state.shortcuts[capturing.dataset.action] = val;
    saveState();
    capturing.classList.remove('capturing');
    refreshShortcutsUI();
    return;
  }

  if (isTypingTarget(e.target)) {
    // Allow Enter to send when focus is on lang select
    if (e.target === dom.langSelect && keyMatches(e, state.shortcuts.send)) {
      e.preventDefault();
      if (!dom.sendBtn.disabled) runTranscriptions();
    }
    // Escape blurs an editable card body so the global shortcuts (K, F, …) work again.
    if (e.key === 'Escape' && e.target.classList?.contains('card-body')) {
      e.target.blur();
    }
    return;
  }

  if (keyMatches(e, state.shortcuts.record)) {
    e.preventDefault();
    isRecording ? stopRecording() : startRecording();
  } else if (keyMatches(e, state.shortcuts.cancel)) {
    if (isRecording) {
      e.preventDefault();
      cancelRecording();
    }
  } else if (keyMatches(e, state.shortcuts.send)) {
    e.preventDefault();
    if (!dom.sendBtn.disabled) runTranscriptions();
  } else if (keyMatches(e, state.shortcuts.copy)) {
    if (state.selectedModelIds.length === 1) {
      e.preventDefault();
      copyMonoResult();
    }
  } else if (keyMatches(e, state.shortcuts.cleanup)) {
    if (state.selectedModelIds.length === 1) {
      e.preventDefault();
      cleanupResult(state.selectedModelIds[0]);
    }
  } else if (keyMatches(e, state.shortcuts.settings)) {
    e.preventDefault();
    if (dom.drawer.classList.contains('open')) closeDrawer();
    else openDrawer();
  }
});

export function refreshShortcutsUI() {
  dom.sendKbd.textContent = state.shortcuts.send;
  // Re-render result cards so the copy button shows the right shortcut
  renderResultsLayout();
}

/* ============================================================ *
 * COPY
 * ============================================================ */
async function copyToClipboard(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      const orig = btn.innerHTML;
      btn.innerHTML = '✓ copied';
      btn.classList.add('copied');
      setTimeout(() => { btn.innerHTML = orig; btn.classList.remove('copied'); }, 1400);
    } else {
      showToast('Copied to clipboard', 'success');
    }
  } catch (err) {
    showToast('Copy failed: ' + err.message, 'error');
  }
}

function copyMonoResult() {
  if (state.selectedModelIds.length !== 1) return;
  const card = dom.resultsContainer.querySelector('.card');
  if (!card) return;
  const bodyEl = card.querySelector('[data-body-slot]');
  if (bodyEl.classList.contains('cleaning') || bodyEl.classList.contains('loading')) { showToast('Still processing…', 'info'); return; }
  const text = bodyEl.textContent || '';
  if (!text || text.startsWith('—')) { showToast('Nothing to copy', 'error'); return; }
  copyToClipboard(text, card.querySelector('[data-copy-btn]'));
}

/* ============================================================ *
 * TOAST
 * ============================================================ */
let toastHandle = null;
export function showToast(msg, kind = 'info') {
  dom.toast.textContent = msg;
  dom.toast.className = 'toast show ' + kind;
  if (toastHandle) clearTimeout(toastHandle);
  toastHandle = setTimeout(() => { dom.toast.classList.remove('show'); }, 2600);
}

/* ============================================================ *
 * EVENT WIRING
 * ============================================================ */
dom.recBtn.addEventListener('click', () => {
  isRecording ? stopRecording() : startRecording();
});
dom.sendBtn.addEventListener('click', () => runTranscriptions());

dom.settingsBtn.addEventListener('click', openDrawer);
dom.drawerClose.addEventListener('click', closeDrawer);
dom.drawerBackdrop.addEventListener('click', closeDrawer);

/* API key single-form UX — one <form> at a time avoids Chrome's cross-form
   autofill confusion. The provider <select> mutates the (hidden) username
   value, so Chrome sees each provider as a distinct credential on submit. */
const PROVIDER_META = {
  openrouter: { label: 'OpenRouter', placeholder: 'sk-or-v1-…' },
  mistral:    { label: 'Mistral',    placeholder: '…' },
  anthropic:  { label: 'Anthropic',  placeholder: 'sk-ant-…' }
};

function syncKeyUI(provider) {
  const meta = PROVIDER_META[provider];
  const value = state.apiKeys[provider] || '';
  dom.keyUsername.value = `${provider}-api-key`;
  dom.keyInput.value = value;
  dom.keyInput.placeholder = meta.placeholder;
  dom.keySavedLabel.textContent = `✓ ${meta.label} key saved`;
  const isSaved = !!value;
  dom.keyForm.style.display = isSaved ? 'none' : '';
  dom.keySaved.hidden = !isSaved;
}

dom.keyProvider.addEventListener('change', () => {
  state.lastKeyProvider = dom.keyProvider.value;
  saveState();
  syncKeyUI(state.lastKeyProvider);
});

dom.keyForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const provider = dom.keyProvider.value;
  const label = PROVIDER_META[provider].label;
  const value = dom.keyInput.value.trim();
  state.apiKeys[provider] = value;
  saveState();
  refreshAvailabilityUI();
  if (value) {
    // Signal to Chrome that submission succeeded: navigation + form hidden.
    history.pushState({}, '', location.pathname);
    syncKeyUI(provider);
    showToast(`${label} key saved`, 'success');
  } else {
    syncKeyUI(provider);
    showToast(`${label} key cleared`, 'info');
  }
});

dom.keyEditBtn.addEventListener('click', () => {
  dom.keyForm.style.display = '';
  dom.keySaved.hidden = true;
  dom.keyInput.focus();
  dom.keyInput.select();
});

dom.keyClearBtn.addEventListener('click', () => {
  const provider = dom.keyProvider.value;
  const label = PROVIDER_META[provider].label;
  state.apiKeys[provider] = '';
  saveState();
  refreshAvailabilityUI();
  syncKeyUI(provider);
  showToast(`${label} key cleared`, 'info');
});

function refreshAvailabilityUI() {
  refreshPostProcessRoute();
  refreshModelList();
  refreshSelectedLabel();
  refreshCostStrip();
  renderResultsLayout();
  // Make sure send button reflects state (consider cached results)
  if (!isRecording) {
    dom.sendBtn.disabled = !(recordedBlob && getModelsToRun().length > 0);
  }
}
dom.defaultPrompt.addEventListener('input', (e) => {
  state.defaultPrompt = e.target.value;
  if (!dom.promptText.value) dom.promptText.value = state.defaultPrompt;
  saveState();
});
dom.autoRunCopy.addEventListener('change', (e) => {
  state.autoRunCopy = e.target.checked;
  saveState();
});
dom.vadEnabled.addEventListener('change', (e) => {
  state.vadEnabled = e.target.checked;
  saveState();
  // Warm up the model in the background so the first real use is instant.
  if (state.vadEnabled) getVad().catch(err => console.warn('VAD preload failed', err));
});
/* AI post-processing — one flag, two checkboxes (recorder row + drawer). */
export function refreshPostProcessUI() {
  dom.ppEnabled.checked = !!state.postProcessEnabled;
  dom.ppEnabledDrawer.checked = !!state.postProcessEnabled;
  const tier = state.postProcessTier === 'custom' || PP_TIERS[state.postProcessTier] ? state.postProcessTier : DEFAULT_PP_TIER;
  dom.ppTier.value = tier;
  dom.ppTierDrawer.value = tier;
  dom.ppCustom.hidden = tier !== 'custom';
  refreshPostProcessRoute();
}
function setPostProcessTier(tier) {
  state.postProcessTier = tier;
  saveState();
  refreshPostProcessUI();
}
dom.ppTier.addEventListener('change', (e) => setPostProcessTier(e.target.value));
dom.ppTierDrawer.addEventListener('change', (e) => setPostProcessTier(e.target.value));
dom.ppEffort.addEventListener('change', (e) => { state.postProcessEffort = e.target.value; saveState(); });
/* Which route the AI cleanup will take, given the saved keys. */
function refreshPostProcessRoute() {
  if (!dom.ppRoute) return;
  const k = state.apiKeys;
  const tier = state.postProcessTier;
  const viaAnthropic = !!(k.anthropic || '').trim();
  const model = tier === 'custom'
    ? (viaAnthropic ? state.postProcessAnthropicModel : state.postProcessModel)
    : viaAnthropic
      ? `latest claude-${tier}-* model of your key (e.g. ${PP_TIERS[tier].anthropicFallback})`
      : `${PP_TIERS[tier].openrouter} (→ ${prettyModelName(PP_TIERS[tier].anthropicFallback)} today)`;
  dom.ppRoute.textContent = viaAnthropic
    ? `→ Anthropic API with your key (no OpenRouter credits): ${model}.`
    : (k.openrouter || '').trim()
      ? `→ OpenRouter credits: ${model}. Add an Anthropic key to use your own instead.`
      : '→ Needs an OpenRouter or Anthropic key.';
}
function setPostProcessEnabled(on) {
  state.postProcessEnabled = !!on;
  saveState();
  refreshPostProcessUI();
}
dom.ppEnabled.addEventListener('change', (e) => setPostProcessEnabled(e.target.checked));
dom.ppEnabledDrawer.addEventListener('change', (e) => setPostProcessEnabled(e.target.checked));
dom.ppModel.addEventListener('input', (e) => {
  state.postProcessModel = e.target.value.trim() || DEFAULT_POSTPROCESS_MODEL;
  saveState();
  refreshPostProcessRoute();
});
dom.ppAnthropicModel.addEventListener('input', (e) => {
  state.postProcessAnthropicModel = e.target.value.trim() || DEFAULT_ANTHROPIC_POSTPROCESS_MODEL;
  saveState();
  refreshPostProcessRoute();
});
dom.ppPrompt.addEventListener('input', (e) => {
  state.postProcessPrompt = e.target.value.trim() ? e.target.value : DEFAULT_POSTPROCESS_PROMPT;
  saveState();
});
dom.ppReset.addEventListener('click', () => {
  state.postProcessModel = DEFAULT_POSTPROCESS_MODEL;
  state.postProcessAnthropicModel = DEFAULT_ANTHROPIC_POSTPROCESS_MODEL;
  state.postProcessPrompt = DEFAULT_POSTPROCESS_PROMPT;
  state.postProcessTier = DEFAULT_PP_TIER;
  state.postProcessEffort = DEFAULT_PP_EFFORT;
  saveState();
  dom.ppEffort.value = state.postProcessEffort;
  refreshPostProcessUI();
  dom.ppModel.value = state.postProcessModel;
  dom.ppAnthropicModel.value = state.postProcessAnthropicModel;
  dom.ppPrompt.value = state.postProcessPrompt;
  showToast('AI post-processing reset to defaults', 'info');
});
dom.modelFilter.addEventListener('input', () => refreshModelList());

// Language: one setting, two selectors (recorder row + drawer).
dom.drawerLangSelect.innerHTML = dom.langSelect.innerHTML;
function setLang(value) {
  state.lang = value;
  saveState();
  dom.langSelect.value = value;
  dom.drawerLangSelect.value = value;
}
dom.langSelect.addEventListener('change', (e) => setLang(e.target.value));
dom.drawerLangSelect.addEventListener('change', (e) => setLang(e.target.value));
dom.sttHint.addEventListener('input', (e) => { state.sttPrompt = e.target.value; saveState(); });

// Shortcut capture
[dom.scRecord, dom.scCancel, dom.scSend, dom.scCopy, dom.scCleanup, dom.scSettings].forEach(input => {
  input.addEventListener('focus', () => {
    document.querySelectorAll('.shortcut-input.capturing').forEach(x => x.classList.remove('capturing'));
    input.classList.add('capturing');
    input.value = '— press a key (Esc to cancel) —';
  });
  input.addEventListener('blur', () => {
    if (input.classList.contains('capturing')) {
      input.classList.remove('capturing');
      input.value = state.shortcuts[input.dataset.action] || '';
    }
  });
});

