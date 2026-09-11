// app.js — orkestrasi: menyambung mic-stt, translator, storage, dan ui.
// Tidak ada logika render atau logika API di sini.

import { CONFIG } from './config.js';
import * as store from './storage.js';
import { MicSTT, isSTTSupported } from './mic-stt.js';
import { Translator } from './translator.js';
import { getGlossary, setGlossary, parseGlossaryText, glossaryToText } from './glossary.js';
import * as ui from './ui.js';

const state = {
  rows: [],
  settings: store.getSettings(),
  mic: 'idle',          // idle | starting | listening | restarting | stopped
  micError: '',
  trans: { kind: 'idle' },
  countdownTimer: null,
  countdownUntil: 0,
  saveTimer: null,
  pendingFinal: null,
  debounceTimer: null,
  clearArmed: false,
};

let stt = null;
const translator = new Translator({ onRowUpdate: handleRowUpdate, onStatus: handleTransStatus });

const isDesktopChromium = () => {
  const ua = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|iPod/i.test(ua);
  return Boolean(window.chrome) && !mobile;
};

/* ---------- Bootstrap ---------- */

function init() {
  ui.bindElements();
  ui.initAutoScroll();
  buildFontOptions();
  applySettings();

  ui.els.inpKey.value = store.getApiKey();
  translator.setApiKey(ui.els.inpKey.value);
  translator.setTarget(state.settings.target);
  ui.els.txtGlossary.value = glossaryToText(getGlossary());

  state.rows = store.getTranscript();
  ui.renderAll(state.rows);

  wireControls();

  if (!isSTTSupported()) {
    ui.els.unsupported.hidden = false;
    ui.els.btnToggle.disabled = true;
    ui.setStatus('⚠ Browser tidak didukung', 'error');
    return;
  }

  stt = new MicSTT({
    lang: CONFIG.STT_LANG,
    onInterim: ui.setInterim,
    onFinal: handleFinal,
    onState: handleMicState,
    onError: handleMicError,
  });

  if (!isDesktopChromium()) {
    ui.showBanner(
      'Browser ini punya Web Speech API tapi belum diuji. Kalau transkripsi tidak muncul, pakai <strong>Chrome atau Edge desktop</strong>.',
      'warn',
    );
  }

  const cached = store.getCachedModel();
  if (cached) ui.setMeta(`model: ${cached}`);
  renderStatus();
}

function buildFontOptions() {
  ui.els.selFont.innerHTML = CONFIG.FONT_SIZES.map((s) => `<option value="${s}">${s}px</option>`).join('');
}

function applySettings() {
  const { target, fontSize } = state.settings;
  ui.els.selTarget.value = target;
  ui.els.selFont.value = String(fontSize);
  document.documentElement.style.setProperty('--transcript-size', `${fontSize}px`);
  ui.els.headTarget.textContent = `Terjemahan — ${CONFIG.TARGET_LANGS[target].label}`;
}

/* ---------- Kontrol ---------- */

function wireControls() {
  ui.els.btnToggle.addEventListener('click', toggleListening);

  ui.els.selTarget.addEventListener('change', (e) => {
    state.settings = store.setSettings({ target: e.target.value });
    translator.setTarget(e.target.value);
    applySettings();
  });

  ui.els.selFont.addEventListener('change', (e) => {
    state.settings = store.setSettings({ fontSize: Number(e.target.value) });
    applySettings();
  });

  ui.els.inpKey.addEventListener('change', onApiKeyChange);
  ui.els.inpKey.addEventListener('blur', onApiKeyChange);

  ui.els.btnKeyShow.addEventListener('click', () => {
    const showing = ui.els.inpKey.type === 'text';
    ui.els.inpKey.type = showing ? 'password' : 'text';
    ui.els.btnKeyShow.textContent = showing ? 'Lihat' : 'Tutup';
  });

  ui.els.btnGlossary.addEventListener('click', () => {
    ui.els.glossaryPanel.hidden = !ui.els.glossaryPanel.hidden;
  });

  ui.els.btnGlossarySave.addEventListener('click', () => {
    const list = setGlossary(parseGlossaryText(ui.els.txtGlossary.value));
    ui.els.glossaryHint.textContent = `Tersimpan — ${list.length} istilah.`;
    setTimeout(() => { ui.els.glossaryHint.textContent = ''; }, 2500);
  });

  ui.els.btnCopy.addEventListener('click', async () => {
    if (!state.rows.length) return;
    const ok = await ui.copyAll(state.rows);
    ui.els.btnCopy.textContent = ok ? 'Tersalin' : 'Gagal';
    setTimeout(() => { ui.els.btnCopy.textContent = 'Salin'; }, 1800);
  });

  ui.els.btnTxt.addEventListener('click', () => state.rows.length && ui.exportTxt(state.rows));
  ui.els.btnSrt.addEventListener('click', () => state.rows.length && ui.exportSrt(state.rows));
  ui.els.btnClear.addEventListener('click', onClear);

  // Delegasi tombol "coba lagi" — baris bisa datang dan pergi dari DOM.
  ui.els.rows.addEventListener('click', (e) => {
    const id = e.target && e.target.dataset ? e.target.dataset.retry : null;
    if (id) retryRow(id);
  });

  window.addEventListener('beforeunload', () => persist(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persist(true);
  });
}

async function onApiKeyChange() {
  const key = ui.els.inpKey.value.trim();
  const previous = store.getApiKey();
  if (key === previous) return;

  store.setApiKey(key);
  store.setCachedModel(null);
  store.setCachedMode(0); // model baru bisa menerima payload penuh lagi
  translator.setApiKey(key);

  if (!key) {
    ui.setMeta('');
    renderStatus();
    return;
  }

  ui.setMeta('memeriksa model…');
  try {
    const model = await translator.resolveModel({ force: true });
    ui.setMeta(`model: ${model}`);
    ui.hideBanner();
    // Baris yang tadinya tidak bisa diterjemahkan sekarang bisa diproses.
    state.rows.filter((r) => r.state === 'off').forEach((r) => enqueue(r));
  } catch (err) {
    ui.setMeta('');
    ui.showBanner(`⚠ API key bermasalah: ${err.message}. Ambil key baru di Google AI Studio lalu tempel ulang.`, 'error');
  }
  renderStatus();
}

function onClear() {
  if (!state.clearArmed) {
    state.clearArmed = true;
    ui.els.btnClear.textContent = 'Yakin?';
    setTimeout(() => {
      state.clearArmed = false;
      ui.els.btnClear.textContent = 'Bersihkan';
    }, 3000);
    return;
  }
  state.clearArmed = false;
  ui.els.btnClear.textContent = 'Bersihkan';
  state.rows = [];
  state.pendingFinal = null;
  translator.clear();
  store.clearTranscript();
  ui.renderAll(state.rows);
  ui.setInterim('');
}

function toggleListening() {
  if (!stt) return;
  if (stt.isListening) {
    flushPending();
    stt.stop();
  } else {
    ui.hideBanner();
    state.micError = '';
    stt.start();
  }
  updateToggleButton();
}

function updateToggleButton() {
  const on = Boolean(stt && stt.isListening);
  ui.els.btnToggle.classList.toggle('is-on', on);
  ui.els.btnToggleLabel.textContent = on ? 'Berhenti' : 'Mulai';
}

/* ---------- Alur transkrip ---------- */

function handleMicState(s) {
  state.mic = s;
  if (s === 'stopped') ui.setInterim('');
  updateToggleButton();
  renderStatus();
}

function handleMicError(code, info = {}) {
  if (info.fatal) {
    state.micError = code;
    updateToggleButton();
    ui.showBanner(
      'Akses mikrofon ditolak. Klik ikon gembok di address bar → izinkan Microphone, lalu muat ulang halaman. ' +
      'Halaman juga harus dibuka lewat <code>http://localhost</code> atau HTTPS, bukan <code>file://</code>.',
      'error',
    );
  } else if (code === 'network') {
    state.micError = code;
    ui.showBanner('Koneksi ke layanan pengenalan suara Google terputus. Transkripsi akan mencoba menyambung lagi otomatis.', 'warn');
  } else if (!info.quiet) {
    state.micError = code;
  }
  renderStatus();
}

function handleFinal({ text, startedAt, endedAt }) {
  const clean = text.trim();
  if (!clean) return;

  clearTimeout(state.debounceTimer);

  let merged = clean;
  let start = startedAt;
  if (state.pendingFinal) {
    merged = `${state.pendingFinal.text}${clean}`;
    start = state.pendingFinal.startedAt;
    state.pendingFinal = null;
  }

  // Kalimat pendek ditahan sebentar supaya tidak boros satu request per gumaman.
  if (merged.length < CONFIG.SHORT_TEXT_CHARS) {
    state.pendingFinal = { text: merged, startedAt: start, endedAt };
    state.debounceTimer = setTimeout(flushPending, CONFIG.DEBOUNCE_MS);
    return;
  }

  commitRow(merged, start, endedAt);
}

function flushPending() {
  clearTimeout(state.debounceTimer);
  const p = state.pendingFinal;
  state.pendingFinal = null;
  if (p && p.text.trim()) commitRow(p.text.trim(), p.startedAt, p.endedAt);
}

function commitRow(jp, startedAt, endedAt) {
  const row = {
    id: `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    startedAt,
    endedAt: endedAt || startedAt,
    jp,
    translation: '',
    state: translator.apiKey ? 'queued' : 'off',
    error: '',
  };
  state.rows.push(row);
  ui.appendRow(row);
  ui.setInterim('');
  if (row.state === 'queued') enqueue(row);
  persist();
  renderStatus();
}

function contextFor(row) {
  const idx = state.rows.indexOf(row);
  const from = Math.max(0, idx - CONFIG.CONTEXT_LINES);
  return state.rows.slice(from, idx).map((r) => r.jp);
}

function enqueue(row) {
  row.state = 'queued';
  row.error = '';
  ui.updateRow(row);
  translator.push({ id: row.id, text: row.jp, context: contextFor(row) });
}

function retryRow(id) {
  const row = state.rows.find((r) => r.id === id);
  if (!row) return;
  if (!translator.apiKey) {
    ui.showBanner('Isi dulu Gemini API key di bar atas sebelum menerjemahkan.', 'warn');
    return;
  }
  enqueue(row);
  renderStatus();
}

function handleRowUpdate(id, patch) {
  const row = state.rows.find((r) => r.id === id);
  if (!row) return;
  Object.assign(row, patch);
  ui.updateRow(row);
  if (patch.state === 'done' || patch.state === 'error') persist();
}

function handleTransStatus(s) {
  state.trans = s;
  if (s.kind === 'rate-limit' || s.kind === 'retrying') startCountdown(s.waitMs || 0);
  else stopCountdown();
  renderStatus();
}

/* ---------- Status bar ---------- */

function startCountdown(ms) {
  stopCountdown();
  state.countdownUntil = Date.now() + ms;
  state.countdownTimer = setInterval(() => {
    if (Date.now() >= state.countdownUntil) stopCountdown();
    renderStatus();
  }, 500);
}

function stopCountdown() {
  if (state.countdownTimer) clearInterval(state.countdownTimer);
  state.countdownTimer = null;
  state.countdownUntil = 0;
}

function renderStatus() {
  const t = state.trans || { kind: 'idle' };

  if (state.micError === 'not-allowed' || state.micError === 'service-not-allowed') {
    ui.setStatus('✕ Mic ditolak', 'error');
  } else if (t.kind === 'rate-limit') {
    const left = Math.max(0, Math.ceil((state.countdownUntil - Date.now()) / 1000));
    ui.setStatus(`⚠ Rate limit — coba lagi ${left}s`, 'warn');
  } else if (t.kind === 'retrying') {
    const left = Math.max(0, Math.ceil((state.countdownUntil - Date.now()) / 1000));
    ui.setStatus(`⚠ ${t.message || 'Gagal'} — coba lagi ${left}s`, 'warn');
  } else if (t.kind === 'error') {
    ui.setStatus(`✕ ${t.message || 'Terjemahan gagal'}`, 'error');
  } else if (t.kind === 'translating') {
    ui.setStatus(`⏳ Menerjemahkan${t.pending > 1 ? ` (${t.pending} antre)` : ''}`, 'working');
  } else if (state.mic === 'listening') {
    ui.setStatus('● Mendengarkan', 'listening');
  } else if (state.mic === 'starting' || state.mic === 'restarting') {
    ui.setStatus('◌ Menyambung mikrofon…', 'working');
  } else if (state.micError === 'network') {
    ui.setStatus('⚠ Koneksi pengenalan suara terputus', 'warn');
  } else {
    ui.setStatus('● Siap');
  }

  const bits = [];
  if (state.rows.length) bits.push(`${state.rows.length} baris`);
  if (!translator.apiKey) bits.push('API key belum diisi — terjemahan mati');
  const model = store.getCachedModel();
  if (model && translator.apiKey) bits.push(`model: ${model}`);
  ui.setMeta(bits.join(' · '));
}

/* ---------- Persistensi ---------- */

function persist(immediate = false) {
  if (immediate) {
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
    store.setTranscript(state.rows);
    return;
  }
  if (state.saveTimer) return;
  state.saveTimer = setTimeout(() => {
    state.saveTimer = null;
    store.setTranscript(state.rows);
  }, CONFIG.SAVE_DEBOUNCE_MS);
}

init();
