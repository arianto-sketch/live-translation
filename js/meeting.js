// meeting.js — profil rapat: briefing konteks + glossary yang dipakai ulang.
//
// Briefing adalah peningkatan kualitas terjemahan terbesar per usaha untuk rapat:
// nama peserta, nama produk, dan singkatan internal membuat Gemini berhenti
// menebak nama diri dan istilah khusus.

import { STORAGE_KEYS } from './config.js';

const KEY = STORAGE_KEYS.MEETINGS;

function read() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!raw || !Array.isArray(raw.profiles)) return { profiles: [], activeId: '' };
    return { profiles: raw.profiles, activeId: raw.activeId || '' };
  } catch {
    return { profiles: [], activeId: '' };
  }
}

function write(data) {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    /* quota penuh — profil tidak tersimpan, aplikasi tetap jalan */
  }
}

export const listProfiles = () => read().profiles;

export function getActiveProfile() {
  const { profiles, activeId } = read();
  return profiles.find((p) => p.id === activeId) || null;
}

export function setActiveProfile(id) {
  const data = read();
  data.activeId = data.profiles.some((p) => p.id === id) ? id : '';
  write(data);
  return getActiveProfile();
}

/** Simpan profil. Tanpa id -> bikin baru dan langsung dijadikan aktif. */
export function saveProfile({ id, name, briefing, glossaryText }) {
  const data = read();
  const clean = {
    name: String(name || '').trim() || 'Rapat tanpa nama',
    briefing: String(briefing || '').trim(),
    glossaryText: String(glossaryText || ''),
    updatedAt: Date.now(),
  };

  const existing = id ? data.profiles.find((p) => p.id === id) : null;
  if (existing) {
    Object.assign(existing, clean);
    data.activeId = existing.id;
  } else {
    const profile = { id: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, ...clean };
    data.profiles.push(profile);
    data.activeId = profile.id;
  }

  write(data);
  return getActiveProfile();
}

export function deleteProfile(id) {
  const data = read();
  data.profiles = data.profiles.filter((p) => p.id !== id);
  if (data.activeId === id) data.activeId = '';
  write(data);
  return data.profiles;
}

/** Potongan prompt dari briefing profil aktif. String kosong kalau tidak ada. */
export function briefingPromptBlock() {
  const active = getActiveProfile();
  if (!active || !active.briefing) return '';
  return `\nKonteks rapat (untuk membantu memilih istilah dan nama diri yang benar, JANGAN diterjemahkan atau ikut dikeluarkan):\n${active.briefing}`;
}
