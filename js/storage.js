// storage.js — satu-satunya modul yang menyentuh localStorage.
// API key TIDAK PERNAH ditulis ke file mana pun di repo; hanya di browser user.

import { CONFIG, STORAGE_KEYS } from './config.js';

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // quota penuh / mode privat — bukan alasan untuk crash
  }
}

function remove(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* abaikan */
  }
}

// --- API key ---
export const getApiKey = () => read(STORAGE_KEYS.API_KEY, '') || '';
export const setApiKey = (v) => (v ? write(STORAGE_KEYS.API_KEY, v) : remove(STORAGE_KEYS.API_KEY));

// --- Settings ---
const DEFAULT_SETTINGS = {
  source: CONFIG.DEFAULT_SOURCE,
  target: CONFIG.DEFAULT_TARGET,
  fontSize: CONFIG.DEFAULT_FONT_SIZE,
  segmentSilenceMs: CONFIG.SEGMENT_SILENCE_DEFAULT,
  autoTranslate: true,
};

export function getSettings() {
  return { ...DEFAULT_SETTINGS, ...read(STORAGE_KEYS.SETTINGS, {}) };
}

export function setSettings(patch) {
  const next = { ...getSettings(), ...patch };
  write(STORAGE_KEYS.SETTINGS, next);
  return next;
}

// --- Transkrip ---
// State yang hanya bermakna selama sesi berjalan. Tanpa dinormalkan, baris yang
// tersimpan saat terjemahannya masih berjalan akan tersangkut di "⏳ menerjemahkan…"
// selamanya setelah refresh — dan tanpa tombol "coba lagi", karena tombol itu
// hanya muncul pada state `error`.
const VOLATILE_STATES = new Set(['queued', 'translating', 'retrying']);

export function getTranscript() {
  const rows = read(STORAGE_KEYS.TRANSCRIPT, []);
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => (
    r && VOLATILE_STATES.has(r.state)
      ? { ...r, state: 'error', error: 'Terputus saat halaman dimuat ulang' }
      : r
  ));
}

/** Kembalikan true kalau berhasil tersimpan. False = penyimpanan penuh/diblokir. */
export function setTranscript(rows) {
  const trimmed = rows.slice(-CONFIG.MAX_STORED_ROWS);
  if (write(STORAGE_KEYS.TRANSCRIPT, trimmed)) return true;

  // Quota penuh. Entri lama harus DIHAPUS dulu — menimpanya tetap butuh ruang
  // untuk dua salinan — lalu coba potongan yang makin kecil daripada berhenti
  // menyimpan sama sekali.
  remove(STORAGE_KEYS.TRANSCRIPT);
  for (const part of [2, 4, 8, 16]) {
    const slice = trimmed.slice(-Math.max(1, Math.floor(CONFIG.MAX_STORED_ROWS / part)));
    if (write(STORAGE_KEYS.TRANSCRIPT, slice)) return true;
    remove(STORAGE_KEYS.TRANSCRIPT);
  }
  return false;
}

export const clearTranscript = () => remove(STORAGE_KEYS.TRANSCRIPT);

// --- Model hasil resolve ListModels (cache supaya tidak query tiap reload) ---
export const getCachedModel = () => read(STORAGE_KEYS.MODEL, null);
export const setCachedModel = (m) => (m ? write(STORAGE_KEYS.MODEL, m) : remove(STORAGE_KEYS.MODEL));

// --- Tingkat kompatibilitas payload Gemini (lihat translator.js) ---
export function getCachedMode() {
  const v = read(STORAGE_KEYS.MODE, 0);
  return Number.isInteger(v) && v >= 0 && v <= 2 ? v : 0;
}
export const setCachedMode = (m) => write(STORAGE_KEYS.MODE, m);

// --- Ringkasan rapat terakhir ---
export const getSummary = () => read(STORAGE_KEYS.SUMMARY, '') || '';
export const setSummary = (t) => (t ? write(STORAGE_KEYS.SUMMARY, t) : remove(STORAGE_KEYS.SUMMARY));

// --- Glossary ---
export const getStoredGlossary = () => read(STORAGE_KEYS.GLOSSARY, null);
export const setStoredGlossary = (list) => write(STORAGE_KEYS.GLOSSARY, list);
