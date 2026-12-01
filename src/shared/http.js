/* ============================================================ *
 * HTTP helpers shared by every API call (pure, no DOM, no state)
 * ============================================================ */

export const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

export function openRouterHeaders(apiKey) {
  return {
    'Authorization': `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': 'https://lescientifik.github.io/i_transcript/',
    'X-OpenRouter-Title': 'i_transcript'
  };
}

/* fetch + JSON, throwing `${label} ${status}: <first 250 chars of body>`
 * on a non-2xx response. */
export async function fetchJson(url, init, label) {
  const res = await fetch(url, init);
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`${label} ${res.status}: ${errText.substring(0, 250)}`);
  }
  return res.json();
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result.substring(r.result.indexOf(',') + 1));
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}
