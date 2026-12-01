/* ============================================================ *
 * OPENROUTER TRANSCRIPTION (pure, no DOM, no state)
 *
 * Single entry point used by both the main recorder app and the
 * upload app. Caller owns:
 *   - blob format (caller must pass a blob already in one of
 *     OpenRouter's accepted formats; main app encodes to WAV first
 *     via shared/audio-codec.js, upload app may pass natively).
 *   - apiKey retrieval (kept out of this module so it stays pure).
 *   - language hint (optional).
 *   - AbortController (caller passes signal for upload app cancel).
 *
 * Returns { text, usage } — same shape transcribeOpenRouter used to
 * return so runTranscriptions doesn't need any rewrite at the call
 * site.
 * ============================================================ */

import { OPENROUTER_BASE, blobToBase64, fetchJson, openRouterHeaders } from './http.js';

export const EXTENSION_TO_FORMAT = {
  '.wav':  'wav',
  '.mp3':  'mp3',
  '.flac': 'flac',
  '.m4a':  'm4a',
  '.mp4':  'm4a',   // mp4 audio container → format m4a side OpenRouter
  '.ogg':  'ogg',
  '.oga':  'ogg',
  '.opus': 'ogg',   // .opus is typically OGG-encapsulated
  '.webm': 'webm',
  '.aac':  'aac',
};

export function extensionToFormat(filename) {
  const ext = filename.toLowerCase().match(/\.[a-z0-9]+$/)?.[0];
  return EXTENSION_TO_FORMAT[ext] ?? null;
}

/* Schema discovered from API: { model, input_audio: { data, format }, language? }
 * Body is JSON, NOT multipart form-data. */
/* `language` (ISO-639-1) is normalized by OpenRouter for every STT provider.
 * `prompt` is context/vocabulary: used by OpenAI, Groq, Together, Alibaba and
 * AssemblyAI, silently ignored by the others. */
export async function postOpenRouterTranscription({ blob, modelId, language, prompt, apiKey, format, signal }) {
  if (!apiKey) throw new Error('OpenRouter API key missing');
  const b64 = await blobToBase64(blob);
  const body = {
    model: modelId,
    input_audio: { data: b64, format }
  };
  if (language) body.language = language;
  if (prompt && prompt.trim()) body.prompt = prompt.trim();
  const json = await fetchJson(`${OPENROUTER_BASE}/audio/transcriptions`, {
    method: 'POST',
    headers: openRouterHeaders(apiKey),
    body: JSON.stringify(body),
    signal
  }, 'OpenRouter');
  return { text: json.text || '', usage: json.usage || null };
}
