/**
 * Optional Backend API client for community-saved custom word pairs.
 *
 * Static GitHub Pages cannot persist files on its own; when a Backend API URL
 * is configured (e.g. a Render/Railway Node.js server), the Host fetches
 * community word counts/pairs and persists room custom pairs without exposing
 * raw pairs to clients.
 */

import { dedupeWordPairs } from '../engine/wordBank.js';

const BACKEND_URL_KEY = 'wspy_backend_url';

export function normalizeBackendUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.startsWith('wss://')) return 'https://' + trimmed.slice(6);
  if (trimmed.startsWith('ws://')) return 'http://' + trimmed.slice(5);
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export function loadSavedBackendUrl() {
  try {
    return localStorage.getItem(BACKEND_URL_KEY) || '';
  } catch {
    return '';
  }
}

export function saveBackendUrl(url) {
  try {
    const clean = normalizeBackendUrl(url);
    if (!clean) localStorage.removeItem(BACKEND_URL_KEY);
    else localStorage.setItem(BACKEND_URL_KEY, clean);
  } catch {
    // ignore storage errors
  }
}

export async function fetchCommunityPairs(backendUrl, fetchFn = globalThis.fetch) {
  const baseUrl = normalizeBackendUrl(backendUrl);
  if (!baseUrl || typeof fetchFn !== 'function') {
    return { ok: false, error: 'No backend server URL configured.' };
  }

  try {
    const res = await fetchFn(`${baseUrl}/api/community-pairs`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return { ok: false, error: `Server returned HTTP ${res.status}.` };
    }
    const data = await res.json();
    const pairs = dedupeWordPairs(Array.isArray(data?.pairs) ? data.pairs : []);
    return {
      ok: true,
      pairs,
      count: typeof data?.count === 'number' ? data.count : pairs.length,
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to load server word bank.' };
  }
}

export async function saveCommunityPairs(
  backendUrl,
  pairs,
  { fetchFn = globalThis.fetch, keepalive = false } = {}
) {
  const baseUrl = normalizeBackendUrl(backendUrl);
  if (!baseUrl || typeof fetchFn !== 'function') {
    return {
      ok: false,
      noBackend: true,
      error:
        'Static GitHub Pages has no server storage. Set a Backend API URL in Network Settings to save words to a server.',
    };
  }

  const cleanPairs = dedupeWordPairs(pairs).map(({ wordA, wordB }) => ({
    wordA,
    wordB,
  }));
  if (cleanPairs.length === 0) {
    return { ok: true, count: 0, addedCount: 0, pairs: [] };
  }

  try {
    const res = await fetchFn(`${baseUrl}/api/community-pairs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairs: cleanPairs }),
      keepalive,
    });
    if (!res.ok) {
      return { ok: false, error: `Server returned HTTP ${res.status}.` };
    }
    const data = await res.json();
    const savedList = dedupeWordPairs(Array.isArray(data?.pairs) ? data.pairs : []);
    return {
      ok: true,
      pairs: savedList,
      count: typeof data?.count === 'number' ? data.count : savedList.length,
      addedCount: typeof data?.addedCount === 'number' ? data.addedCount : cleanPairs.length,
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to save custom pairs to server.' };
  }
}
