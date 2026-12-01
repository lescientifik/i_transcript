import { updateRecorderUI } from './audio.js';
import { state } from './shared/state.js';
import { refreshCostStrip, refreshPromptRowVisibility, refreshSelectedLabel } from './transcription.js';
import { dom, openDrawer, refreshModelList, refreshPostProcessUI, refreshShortcutsUI, renderResultsLayout } from './ui.js';
import { MODELS, refreshModelsFromOpenRouter } from './shared/models.js';

/* ============================================================ *
 * INIT
 * ============================================================ */
function init() {
  // Apply state to UI
  dom.langSelect.value = state.lang;
  dom.promptText.value = state.defaultPrompt;
  refreshSelectedLabel();
  refreshPromptRowVisibility();
  refreshCostStrip();
  renderResultsLayout();
  refreshShortcutsUI();
  updateRecorderUI();
  refreshPostProcessUI();

  // Pull the live list of OpenRouter transcription models (non-blocking).
  dom.modelCatalogStatus.textContent = 'Loading the latest models from OpenRouter…';
  refreshModelsFromOpenRouter().then(() => {
    const n = MODELS.filter(m => m.provider === 'openrouter' && m.endpoint === 'transcription').length;
    dom.modelCatalogStatus.textContent = `${n} transcription models available on OpenRouter (list fetched live).`;
    refreshSelectedLabel();
    refreshCostStrip();
    refreshModelList();
    // Re-render cards only if no transcription is in flight.
    if (!dom.resultsContainer.querySelector('.card-body.loading, .card-body.cleaning')) renderResultsLayout();
  });

  // Open settings on first run if no API keys
  if (!state.apiKeys.openrouter && !state.apiKeys.mistral) {
    setTimeout(openDrawer, 300);
  }
}
init();

