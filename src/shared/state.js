/* ============================================================ *
 * STATE & LOCAL STORAGE
 * ============================================================ */
import { DEFAULT_ANTHROPIC_POSTPROCESS_MODEL, DEFAULT_PP_EFFORT, DEFAULT_PP_TIER, DEFAULT_POSTPROCESS_MODEL, DEFAULT_POSTPROCESS_PROMPT } from './postprocess.js';

const STORAGE_KEY = 'sttbench.v1';

const DEFAULT_STATE = {
  apiKeys: { openrouter: '', mistral: '', anthropic: '' },
  lastKeyProvider: 'openrouter',
  selectedModelIds: ['openai/whisper-large-v3-turbo'],
  lang: 'fr',
  defaultPrompt: 'Transcris cet audio mot à mot. Réponds uniquement avec la transcription, sans aucun commentaire.',
  autoRunCopy: false,
  vadEnabled: false,
  sttPrompt: '',
  postProcessEnabled: false,
  postProcessTier: DEFAULT_PP_TIER,      // 'haiku' | 'sonnet' | 'custom'
  postProcessEffort: DEFAULT_PP_EFFORT,  // 'low' | 'medium' | 'high'
  postProcessModel: DEFAULT_POSTPROCESS_MODEL,
  postProcessAnthropicModel: DEFAULT_ANTHROPIC_POSTPROCESS_MODEL,
  postProcessPrompt: DEFAULT_POSTPROCESS_PROMPT,
  shortcuts: {
    record: 'F',
    cancel: 'Z',
    send: 'Enter',
    copy: 'K',
    cleanup: 'L',
    settings: ','
  }
};

export let state = loadState();

// Another tab (main app or upload page) saved: reload so our next save
// doesn't overwrite its changes with stale values.
window.addEventListener('storage', (e) => {
  if (e.key === STORAGE_KEY) Object.assign(state, loadState());
});

function loadState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return {
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      apiKeys: { ...DEFAULT_STATE.apiKeys, ...(parsed.apiKeys || {}) },
      shortcuts: { ...DEFAULT_STATE.shortcuts, ...(parsed.shortcuts || {}) }
    };
  } catch (e) {
    console.warn('Failed to load state, using defaults', e);
    return structuredClone(DEFAULT_STATE);
  }
}

export function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
  catch (e) { console.warn('Failed to save state', e); }
}

