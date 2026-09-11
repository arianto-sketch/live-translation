// glossary.js — istilah yang harus dibiarkan apa adanya atau punya padanan tetap.
// Format tiap entri: { term: 'istilah di sumber', keep: true } atau
//                    { term: 'ソース', as: 'padanan wajib' }

import { getStoredGlossary, setStoredGlossary } from './storage.js';

const DEFAULT_GLOSSARY = [
  { term: 'LOGIQUE', keep: true },
  { term: 'API', keep: true },
  { term: 'SaaS', keep: true },
  { term: 'GitHub', keep: true },
  { term: 'AWS', keep: true },
];

let glossary = null;

export function getGlossary() {
  if (glossary === null) {
    const stored = getStoredGlossary();
    glossary = Array.isArray(stored) ? stored : DEFAULT_GLOSSARY.slice();
  }
  return glossary;
}

export function setGlossary(list) {
  glossary = Array.isArray(list) ? list : [];
  setStoredGlossary(glossary);
  return glossary;
}

/** Teks bebas (satu entri per baris) -> array glossary. "ソース = padanan" atau "istilah" saja. */
export function parseGlossaryText(text) {
  return String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [rawTerm, ...rest] = line.split('=');
      const term = rawTerm.trim();
      const as = rest.join('=').trim();
      if (!term) return null;
      return as ? { term, as } : { term, keep: true };
    })
    .filter(Boolean);
}

export function glossaryToText(list = getGlossary()) {
  return list.map((e) => (e.as ? `${e.term} = ${e.as}` : e.term)).join('\n');
}

/** Potongan prompt untuk Gemini. String kosong kalau glossary kosong. */
export function glossaryPromptBlock(list = getGlossary()) {
  if (!list || list.length === 0) return '';
  const lines = list.map((e) =>
    e.as ? `- "${e.term}" selalu diterjemahkan menjadi "${e.as}"` : `- "${e.term}" biarkan apa adanya, jangan diterjemahkan`,
  );
  return `\nGlossary wajib:\n${lines.join('\n')}`;
}
