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
export function getTranscript() {
  const rows = read(STORAGE_KEYS.TRANSCRIPT, []);
  return Array.isArray(rows) ? rows : [];
}

export function setTranscript(rows) {
  const trimmed = rows.slice(-CONFIG.MAX_STORED_ROWS);
  if (!write(STORAGE_KEYS.TRANSCRIPT, trimmed)) {
    // Kalau quota penuh, coba simpan separuh terakhir daripada kehilangan semuanya.
    write(STORAGE_KEYS.TRANSCRIPT, trimmed.slice(-Math.floor(CONFIG.MAX_STORED_ROWS / 4)));
  }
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
