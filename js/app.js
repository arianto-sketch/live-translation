// app.js — orkestrasi: menyambung mic-stt, translator, storage, dan ui.
// Tidak ada logika render atau logika API di sini.

import { CONFIG } from './config.js';
import * as store from './storage.js';
import { MicSTT, isSTTSupported } from './mic-stt.js';
import { MicLevel } from './mic-level.js';
import { Translator } from './translator.js';
import { getGlossary, setGlossary, parseGlossaryText, glossaryToText } from './glossary.js';
import * as meeting from './meeting.js';
import { summarize } from './summary.js';
// Diimpor di awal: modul ini mulai mencatat pelanggaran CSP sejak halaman dimuat.
import { runDiagnostics, formatReport } from './diagnostics.js';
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
  storageWarned: false,
  segment: null,       // potongan kalimat yang sedang dikumpulkan
  segmentTimer: null,
  clearArmed: false,
  hintTimer: null,
  bannerOwner: '',      // 'other' > 'mic' > 'lang' — peringatan ringan tidak menimpa error penting
  langHint: false,      // peringatan bahasa sumber sedang tampil
  wantLevel: false,     // user menekan Mulai; meter relevan meski stt belum menyala
  scriptMiss: 0,        // baris beruntun yang aksaranya tidak cocok bahasa sumber
  summaryBusy: false,
  diagBusy: false,
  diagResults: [],
  micHint: '',          // '' | 'silent' | 'weak'
  levelSignalAt: 0,     // terakhir kali ada sinyal sama sekali
  levelOkAt: 0,         // terakhir kali levelnya layak
};

let stt = null;
const micLevel = new MicLevel({
  onLevel: handleLevel,
  onUnavailable: handleLevelUnavailable,
});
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
  buildLangOptions();
  buildFontOptions();
  buildSilenceOptions();
  applySettings();

  ui.els.inpKey.value = store.getApiKey();
  translator.setApiKey(ui.els.inpKey.value);
  translator.setSource(state.settings.source);
  translator.setTarget(state.settings.target);
  refreshProfileSelect();
  const activeProfile = meeting.getActiveProfile();
  ui.els.txtBriefing.value = activeProfile ? activeProfile.briefing : '';
  ui.els.txtGlossary.value = activeProfile ? activeProfile.glossaryText : glossaryToText(getGlossary());

  state.rows = store.getTranscript();
  ui.renderAll(state.rows);
  // Baris yang terjemahannya terputus saat halaman dimuat ulang dipulihkan
  // sebagai `error` oleh storage; kalau API key ada, langsung coba lagi.
  if (translator.apiKey) state.rows.filter((r) => r.state === 'error').forEach(enqueue);
  const lastSummary = store.getSummary();
  if (lastSummary) showSummary(lastSummary);

  wireControls();

  if (!isSTTSupported()) {
    ui.els.unsupported.hidden = false;
    ui.els.btnToggle.disabled = true;
    ui.setStatus('⚠ Browser tidak didukung', 'error');
    return;
  }

  stt = new MicSTT({
    lang: CONFIG.LANGS[state.settings.source].code,
    onInterim: ui.setInterim,
    onFinal: handleFinal,
    onState: handleMicState,
    onError: handleMicError,
  });

  if (!isDesktopChromium()) {
    showBanner(
      'Browser ini punya Web Speech API tapi belum diuji. Kalau transkripsi tidak muncul, pakai <strong>Chrome atau Edge desktop</strong>.',
      'warn',
    );
  }

  const cached = store.getCachedModel();
  if (cached) ui.setMeta(`model: ${cached}`);
  renderStatus();
}

function buildLangOptions() {
  const entries = Object.entries(CONFIG.LANGS);
  ui.els.selSource.innerHTML = entries
    .map(([code, l]) => `<option value="${code}">${l.native}</option>`)
    .join('');
  buildTargetOptions();
}

/** Bahasa target tidak boleh sama dengan sumber — menerjemahkan ke dirinya sendiri tidak masuk akal. */
function buildTargetOptions() {
  const { source } = state.settings;
  ui.els.selTarget.innerHTML = Object.entries(CONFIG.LANGS)
    .filter(([code]) => code !== source)
    .map(([code, l]) => `<option value="${code}">${l.label}</option>`)
    .join('');
}

function buildFontOptions() {
  ui.els.selFont.innerHTML = CONFIG.FONT_SIZES.map((s) => `<option value="${s}">${s}px</option>`).join('');
}

function buildSilenceOptions() {
  const label = { 800: '0,8 dtk — cepat', 1500: '1,5 dtk — rapat', 2500: '2,5 dtk — mic ruangan' };
  ui.els.selSilence.innerHTML = CONFIG.SEGMENT_SILENCE_OPTIONS
    .map((ms) => `<option value="${ms}">${label[ms] || `${ms} ms`}</option>`)
    .join('');
}

function applySettings() {
  const { source, target, fontSize, segmentSilenceMs } = state.settings;
  ui.els.selSource.value = source;
  ui.els.selTarget.value = target;
  ui.els.selFont.value = String(fontSize);
  ui.els.selSilence.value = String(segmentSilenceMs);
  document.documentElement.style.setProperty('--transcript-size', `${fontSize}px`);
  ui.els.headSource.textContent = `${CONFIG.LANGS[source].native} — Transkrip`;
  ui.els.headTarget.textContent = `Terjemahan — ${CONFIG.LANGS[target].label}`;
}

/* ---------- Kontrol ---------- */

function wireControls() {
  ui.els.btnToggle.addEventListener('click', toggleListening);

  ui.els.selSource.addEventListener('change', (e) => onSourceChange(e.target.value));

  ui.els.selTarget.addEventListener('change', (e) => {
    state.settings = store.setSettings({ target: e.target.value });
    translator.setTarget(e.target.value);
    applySettings();
  });

  ui.els.selFont.addEventListener('change', (e) => {
    state.settings = store.setSettings({ fontSize: Number(e.target.value) });
    applySettings();
  });

  ui.els.selSilence.addEventListener('change', (e) => {
    state.settings = store.setSettings({ segmentSilenceMs: Number(e.target.value) });
  });

  ui.els.inpKey.addEventListener('change', onApiKeyChange);
  ui.els.inpKey.addEventListener('blur', onApiKeyChange);

  ui.els.btnKeyShow.addEventListener('click', () => {
    const showing = ui.els.inpKey.type === 'text';
    ui.els.inpKey.type = showing ? 'password' : 'text';
    ui.els.btnKeyShow.textContent = showing ? 'Lihat' : 'Tutup';
  });

  ui.els.btnMeeting.addEventListener('click', () => {
    ui.els.meetingPanel.hidden = !ui.els.meetingPanel.hidden;
  });

  ui.els.selProfile.addEventListener('change', (e) => loadProfile(e.target.value));
  ui.els.btnProfileSave.addEventListener('click', () => saveProfile(ui.els.selProfile.value));
  ui.els.btnProfileNew.addEventListener('click', () => saveProfile(''));
  ui.els.btnProfileDelete.addEventListener('click', onDeleteProfile);

  ui.els.btnDiag.addEventListener('click', () => {
    ui.els.diagPanel.hidden = !ui.els.diagPanel.hidden;
  });
  ui.els.btnDiagClose.addEventListener('click', () => { ui.els.diagPanel.hidden = true; });
  ui.els.btnDiagRun.addEventListener('click', runDiag);
  ui.els.btnDiagCopy.addEventListener('click', async () => {
    if (!state.diagResults.length) return;
    const okCopied = await ui.copyText(formatReport(state.diagResults));
    ui.els.btnDiagCopy.textContent = okCopied ? 'Tersalin' : 'Gagal';
    setTimeout(() => { ui.els.btnDiagCopy.textContent = 'Salin hasil'; }, 1800);
  });

  ui.els.btnSummary.addEventListener('click', runSummary);
  ui.els.btnSummaryClose.addEventListener('click', () => { ui.els.summaryPanel.hidden = true; });

  ui.els.btnSummaryCopy.addEventListener('click', async () => {
    const ok = await ui.copyText(ui.els.summaryText.textContent);
    ui.els.btnSummaryCopy.textContent = ok ? 'Tersalin' : 'Gagal';
    setTimeout(() => { ui.els.btnSummaryCopy.textContent = 'Salin'; }, 1800);
  });

  ui.els.btnSummaryMd.addEventListener('click', () => {
    const text = ui.els.summaryText.textContent;
    if (text) ui.exportMd(text);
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

  // Klik dua kali pada teks sumber untuk memperbaiki salah dengar.
  ui.els.rows.addEventListener('dblclick', (e) => {
    const cell = e.target.closest && e.target.closest('.cell-src');
    if (!cell) return;
    const node = cell.parentElement;
    const row = state.rows.find((r) => r.id === node.dataset.id);
    if (!row) return;
    ui.beginEdit(node, row, {
      onSave: (text) => saveRowEdit(row, text),
      onCancel: () => ui.updateRowSource(row),
    });
  });

  window.addEventListener('beforeunload', () => persist(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') persist(true);
  });
}

/* ---------- Profil rapat ---------- */

function refreshProfileSelect() {
  const profiles = meeting.listProfiles();
  const active = meeting.getActiveProfile();
  ui.els.selProfile.innerHTML = ['<option value="">— Tanpa profil —</option>']
    .concat(profiles.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`))
    .join('');
  ui.els.selProfile.value = active ? active.id : '';
  ui.els.inpProfileName.value = active ? active.name : '';
  ui.els.btnProfileDelete.disabled = !active;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function loadProfile(id) {
  const profile = meeting.setActiveProfile(id);
  if (profile) {
    ui.els.inpProfileName.value = profile.name;
    ui.els.txtBriefing.value = profile.briefing;
    ui.els.txtGlossary.value = profile.glossaryText;
    setGlossary(parseGlossaryText(profile.glossaryText));
    meetingHint(`Profil "${profile.name}" dimuat.`);
  } else {
    ui.els.inpProfileName.value = '';
    meetingHint('Tanpa profil — briefing dan glossary di bawah tetap dipakai.');
  }
  ui.els.btnProfileDelete.disabled = !profile;
}

function saveProfile(id) {
  // Glossary selalu disimpan, ada profil atau tidak.
  const list = setGlossary(parseGlossaryText(ui.els.txtGlossary.value));
  const name = ui.els.inpProfileName.value.trim();

  if (!id && !name) {
    meetingHint(`Glossary tersimpan (${list.length} istilah). Isi nama profil untuk menyimpan briefing.`);
    return;
  }

  const saved = meeting.saveProfile({
    id,
    name,
    briefing: ui.els.txtBriefing.value,
    glossaryText: ui.els.txtGlossary.value,
  });

  if (!saved) {
    meetingHint('');
    showBanner(
      '⚠ Profil rapat gagal disimpan — penyimpanan browser penuh atau diblokir. ' +
      'Briefing yang sedang terisi tetap dipakai untuk sesi ini.',
      'warn',
    );
    return;
  }

  refreshProfileSelect();
  meetingHint(`Profil "${saved.name}" tersimpan — ${list.length} istilah glossary.`);
}

function onDeleteProfile() {
  const id = ui.els.selProfile.value;
  if (!id) return;
  meeting.deleteProfile(id);
  ui.els.txtBriefing.value = '';
  refreshProfileSelect();
  meetingHint('Profil dihapus.');
}

function meetingHint(text) {
  ui.els.meetingHint.textContent = text;
  clearTimeout(state.hintTimer);
  state.hintTimer = setTimeout(() => { ui.els.meetingHint.textContent = ''; }, 3500);
}

/* ---------- Diagnosa ---------- */

async function runDiag() {
  if (state.diagBusy) return;
  state.diagBusy = true;
  ui.els.btnDiagRun.disabled = true;
  ui.els.diagStatus.textContent = '';
  ui.els.diagStatus.className = 'hint';
  state.diagResults = [];

  try {
    state.diagResults = await runDiagnostics({
      translator,
      listening: Boolean(stt && stt.isListening),
      lang: CONFIG.LANGS[state.settings.source].code,
      onProgress: (name, done) => {
        ui.els.diagStatus.textContent = name === 'Mikrofon & level suara'
          ? 'bicara sekarang — mengukur mikrofon…'
          : `memeriksa: ${name}…`;
        ui.renderDiagnostics([...done, { name, status: 'pending', detail: 'memeriksa…' }]);
      },
    });
    ui.renderDiagnostics(state.diagResults);
    const bad = state.diagResults.filter((r) => r.status === 'fail').length;
    const warnCount = state.diagResults.filter((r) => r.status === 'warn').length;
    ui.els.diagStatus.textContent = bad
      ? `${bad} gagal, ${warnCount} peringatan`
      : warnCount ? `${warnCount} peringatan` : 'semua baik';
    // Warna mengikuti isi kabarnya — peringatan tidak boleh tampil hijau.
    ui.els.diagStatus.className = `hint${bad ? ' hint-fail' : warnCount ? ' hint-warn' : ''}`;
  } finally {
    state.diagBusy = false;
    ui.els.btnDiagRun.disabled = false;
  }
}

/* ---------- Ringkasan rapat ---------- */

function showSummary(text) {
  ui.els.summaryPanel.hidden = false;
  ui.els.summaryText.textContent = text;
}

async function runSummary() {
  if (state.summaryBusy) return;

  if (!translator.apiKey) {
    showBanner('Isi dulu Gemini API key di bar atas sebelum membuat ringkasan.', 'warn');
    return;
  }

  state.summaryBusy = true;
  ui.els.btnSummary.disabled = true;
  ui.els.summaryPanel.hidden = false;
  ui.els.summaryStatus.textContent = 'menyusun ringkasan…';

  try {
    const text = await summarize(state.rows, translator);
    showSummary(text);
    store.setSummary(text);
    ui.els.summaryStatus.textContent = `selesai · ${state.rows.length} baris`;
  } catch (err) {
    // Ringkasan sebelumnya tetap dipertahankan — percobaan yang gagal tidak
    // boleh menghapus hasil yang sudah ada.
    const had = Boolean(ui.els.summaryText.textContent);
    ui.els.summaryStatus.textContent = had ? 'percobaan terakhir gagal' : '';
    if (!had) ui.els.summaryPanel.hidden = true;
    showBanner(`⚠ Ringkasan gagal: ${escapeHtml(err.message)}`, 'error');
  } finally {
    state.summaryBusy = false;
    ui.els.btnSummary.disabled = false;
  }
}

/* ---------- Bahasa ---------- */

function onSourceChange(source) {
  if (!CONFIG.LANGS[source]) return;
  // Potongan yang masih tertahan masih berbahasa lama — kirim dulu, jangan
  // sampai tersambung dengan hasil pertama bahasa baru.
  flushSegment();
  let { target } = state.settings;
  // Kalau target jadi sama dengan sumber, pindahkan ke bahasa lain yang tersedia.
  if (target === source) target = Object.keys(CONFIG.LANGS).find((c) => c !== source);

  state.settings = store.setSettings({ source, target });
  buildTargetOptions();
  applySettings();

  translator.setSource(source);
  translator.setTarget(target);
  if (stt) stt.setLang(CONFIG.LANGS[source].code);

  state.scriptMiss = 0;
  clearLangHint();
}

/**
 * Satu-satunya pemeriksaan bahasa yang bisa diandalkan tanpa memanggil API:
 * aksara. Sumber Jepang tanpa kana/kanji, atau sumber latin yang justru
 * memunculkan kana, berarti bahasa sumbernya salah pilih.
 *
 * Batasnya jujur: Indonesia dan Inggris sama-sama aksara latin, jadi salah pilih
 * di antara keduanya TIDAK bisa dideteksi dengan cara ini.
 */
function checkScript(text) {
  const source = CONFIG.LANGS[state.settings.source];
  const hasJp = CONFIG.JP_SCRIPT_RE.test(text);
  const mismatch = source.script === 'jp' ? !hasJp : hasJp;

  if (!mismatch) {
    state.scriptMiss = 0;
    clearLangHint();
    return;
  }

  state.scriptMiss += 1;
  if (state.scriptMiss < CONFIG.SCRIPT_MISMATCH_LIMIT || state.langHint) return;
  if (state.bannerOwner === 'other' || state.bannerOwner === 'mic') return;

  state.langHint = true;
  showBanner(
    `⚠ Transkrip tidak terlihat seperti ${source.name}. Kalau pembicara berganti bahasa, ` +
    'ubah <strong>Bahasa sumber</strong> di bar atas — Web Speech API hanya mengenali satu ' +
    'bahasa per sesi, jadi tidak bisa berpindah sendiri.',
    'warn',
    'lang',
  );
}

function clearLangHint() {
  if (!state.langHint) return;
  state.langHint = false;
  hideBanner('lang');
}

/* ---------- Banner ---------- */

function showBanner(html, kind, owner = 'other') {
  state.bannerOwner = owner;
  ui.showBanner(html, kind);
}

function hideBanner(owner = '') {
  if (owner && state.bannerOwner !== owner) return;
  state.bannerOwner = '';
  ui.hideBanner();
}

/* ---------- Level mikrofon ---------- */

const LEVEL_LABEL = { silent: 'mic senyap', weak: 'suara lemah', ok: 'mic OK' };

/**
 * Meter tidak boleh hilang tanpa penjelasan — seluruh gunanya adalah memberi tahu
 * user keadaan mic-nya. Kalau stream pengukur tidak bisa dibuka, alasannya
 * ditampilkan apa adanya supaya bisa dilaporkan tanpa membuka DevTools.
 */
function handleLevelUnavailable(reason) {
  // Sengaja memeriksa niat user, bukan stt.isListening: pengukur dibuka lebih
  // dulu, jadi kegagalan sinkron (browser tanpa AudioContext, halaman non-secure)
  // tiba sebelum SpeechRecognition sempat menyala.
  if (!state.wantLevel) {
    ui.setLevel({ visible: false });
    return;
  }
  ui.setLevel({
    visible: true,
    ratio: 0,
    grade: 'na',
    label: 'level tidak tersedia',
    title: `Pengukur level mic tidak bisa dibuka: ${reason}. Transkripsi sendiri tidak terpengaruh.`,
  });
}

const MIC_HINT_TEXT = {
  silent:
    '⚠ Mikrofon tidak menangkap suara sama sekali. Cek mic mana yang dipakai Chrome ' +
    '(ikon gembok di address bar → Microphone), pastikan tidak sedang di-mute, ' +
    'lalu naikkan Microphone Boost di pengaturan suara sistem.',
  weak:
    '⚠ Suara tertangkap tapi terlalu lemah — mic kemungkinan terlalu jauh. ' +
    'Dekatkan mic ke pembicara atau naikkan gain; transkripsi pada level ini hampir pasti meleset.',
};

function handleLevel({ rms, active }) {
  if (!active || !stt || !stt.isListening) {
    ui.setLevel({ visible: false });
    return;
  }

  const now = Date.now();
  const grade = rms < CONFIG.MIC_SILENT_RMS ? 'silent' : rms < CONFIG.MIC_WEAK_RMS ? 'weak' : 'ok';
  if (grade !== 'silent') state.levelSignalAt = now;
  if (grade === 'ok') state.levelOkAt = now;

  ui.setLevel({
    visible: true,
    ratio: rms / CONFIG.MIC_GOOD_RMS,
    grade,
    label: LEVEL_LABEL[grade],
  });

  let hint = '';
  if (now - state.levelSignalAt > CONFIG.MIC_SILENT_WARN_MS) hint = 'silent';
  else if (now - state.levelOkAt > CONFIG.MIC_WEAK_WARN_MS) hint = 'weak';
  applyMicHint(hint);
}

function applyMicHint(hint) {
  if (hint === state.micHint) return;
  state.micHint = hint;
  if (hint) {
    // Jangan menimpa error yang lebih penting (izin ditolak, API key salah).
    if (state.bannerOwner === 'other') return;
    state.langHint = false;
    showBanner(MIC_HINT_TEXT[hint], 'warn', 'mic');
  } else {
    hideBanner('mic');
  }
}

function resetLevelTracking() {
  const now = Date.now();
  state.levelSignalAt = now;
  state.levelOkAt = now;
  state.micHint = '';
  ui.setLevel({ visible: false });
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
    hideBanner();
    // Baris yang tadinya tidak bisa diterjemahkan sekarang bisa diproses.
    state.rows.filter((r) => r.state === 'off').forEach((r) => enqueue(r));
  } catch (err) {
    ui.setMeta('');
    showBanner(`⚠ API key bermasalah: ${escapeHtml(err.message)}. Ambil key baru di Google AI Studio lalu tempel ulang.`, 'error');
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
  clearTimeout(state.segmentTimer);
  state.segment = null;
  translator.clear();
  store.clearTranscript();
  store.setSummary('');
  ui.els.summaryPanel.hidden = true;
  ui.els.summaryText.textContent = '';
  ui.renderAll(state.rows);
  ui.setInterim('');
}

function toggleListening() {
  if (!stt) return;
  if (stt.isListening) {
    flushSegment();
    stt.stop();
    state.wantLevel = false;
    micLevel.stop();
    resetLevelTracking();
  } else {
    hideBanner();
    state.micError = '';
    state.wantLevel = true;
    resetLevelTracking();
    // Pengukur dulu: kalau Chrome menolak permintaan mic kedua, permintaan pertama
    // yang menang. SpeechRecognition menyala tepat setelahnya, tanpa menunggu.
    micLevel.start().catch(() => {});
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
  if (s === 'stopped') {
    ui.setInterim('');
    ui.setLevel({ visible: false });
  }
  updateToggleButton();
  renderStatus();
}

function handleMicError(code, info = {}) {
  if (info.fatal) {
    state.micError = code;
    state.wantLevel = false;
    micLevel.stop();
    resetLevelTracking();
    updateToggleButton();
    showBanner(
      'Akses mikrofon ditolak. Klik ikon gembok di address bar → izinkan Microphone, lalu muat ulang halaman. ' +
      'Halaman juga harus dibuka lewat <code>http://localhost</code> atau HTTPS, bukan <code>file://</code>.',
      'error',
    );
  } else if (code === 'network') {
    state.micError = code;
    showBanner('Koneksi ke layanan pengenalan suara Google terputus. Transkripsi akan mencoba menyambung lagi otomatis.', 'warn');
  } else if (!info.quiet) {
    state.micError = code;
  }
  renderStatus();
}

// Web Speech API memotong hasil `final` di tempat yang sembarangan — sering di
// tengah kalimat saat pembicara menarik napas. Untuk rapat, potongan itu
// disatukan dulu sampai kalimatnya utuh, baru dikirim ke Gemini. Sebuah segmen
// dikirim kalau salah satu terpenuhi:
//   a. berakhir dengan tanda akhir kalimat Jepang (。！？)
//   b. sudah melewati SEGMENT_MAX_CHARS (monolog tanpa titik)
//   c. hening selama ambang yang dipilih user (mic ruangan butuh lebih longgar)
//   d. user menekan Berhenti
function handleFinal({ text, startedAt, endedAt }) {
  const clean = text.trim();
  if (!clean) return;

  clearTimeout(state.segmentTimer);

  const buf = state.segment;
  // Jepang ditulis tanpa spasi, bahasa latin tidak. Menyambung potongan tanpa
  // pemisah akan melahirkan "halo semuanyakita mulai rapat" — rusak di transkrip,
  // di prompt Gemini, dan di export.
  const sep = CONFIG.LANGS[state.settings.source].script === 'jp' ? '' : ' ';
  state.segment = {
    text: buf ? `${buf.text}${sep}${clean}` : clean,
    startedAt: buf ? buf.startedAt : startedAt,
    endedAt: endedAt || Date.now(),
  };

  if (CONFIG.SENTENCE_END_RE.test(state.segment.text)) return flushSegment('kalimat utuh');
  if (state.segment.text.length >= CONFIG.SEGMENT_MAX_CHARS) return flushSegment('terlalu panjang');

  state.segmentTimer = setTimeout(() => flushSegment('hening'), state.settings.segmentSilenceMs);
  renderStatus();
  return undefined;
}

function flushSegment() {
  clearTimeout(state.segmentTimer);
  state.segmentTimer = null;
  const seg = state.segment;
  state.segment = null;
  if (!seg) return;

  const text = seg.text.trim();
  // Potongan sangat pendek yang berdiri sendiri hampir selalu gumaman ("えー", "はい")
  // yang tidak ada gunanya diterjemahkan dan tetap memakan kuota.
  if (text.length < CONFIG.SEGMENT_MIN_CHARS) {
    renderStatus();
    return;
  }
  commitRow(text, seg.startedAt, seg.endedAt);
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
  checkScript(jp);
  if (row.state === 'queued') enqueue(row);
  persist();
  renderStatus();
}

function contextFor(row) {
  const idx = state.rows.indexOf(row);
  const from = Math.max(0, idx - CONFIG.CONTEXT_LINES);
  return state.rows
    .slice(from, idx)
    .map((r) => ({ jp: r.jp, tr: r.state === 'done' ? r.translation : '' }));
}

function enqueue(row) {
  // Tiap pengiriman punya generasi sendiri. Dengan request paralel, hasil dari
  // teks lama bisa mendarat setelah baris dikoreksi — generasi basi dibuang.
  row.gen = (row.gen || 0) + 1;
  row.state = 'queued';
  row.error = '';
  ui.updateRow(row);
  translator.push({ id: row.id, gen: row.gen, text: row.jp, getContext: () => contextFor(row) });
}

/**
 * Transkrip hasil pengenalan suara sering salah pada nama diri. Memperbaikinya
 * di sini memperbaiki terjemahannya juga — barisnya diterjemahkan ulang.
 */
function saveRowEdit(row, text) {
  const clean = String(text || '').trim();
  if (!clean || clean === row.jp) {
    ui.updateRowSource(row);
    return;
  }

  row.jp = clean;
  row.edited = true;
  ui.updateRowSource(row);
  persist(true);

  if (translator.apiKey) {
    enqueue(row);
  } else {
    row.state = 'off';
    row.translation = '';
    ui.updateRow(row);
  }
  renderStatus();
}

function retryRow(id) {
  const row = state.rows.find((r) => r.id === id);
  if (!row) return;
  if (!translator.apiKey) {
    showBanner('Isi dulu Gemini API key di bar atas sebelum menerjemahkan.', 'warn');
    return;
  }
  enqueue(row);
  renderStatus();
}

function handleRowUpdate(id, patch, gen) {
  const row = state.rows.find((r) => r.id === id);
  if (!row) return;
  if (gen !== undefined && gen !== (row.gen || 0)) return; // hasil dari teks lama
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
  bits.push(`v${CONFIG.APP_VERSION}`);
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
    reportPersist(store.setTranscript(state.rows));
    return;
  }
  if (state.saveTimer) return;
  state.saveTimer = setTimeout(() => {
    state.saveTimer = null;
    reportPersist(store.setTranscript(state.rows));
  }, CONFIG.SAVE_DEBOUNCE_MS);
}

/**
 * Penyimpanan yang berhenti bekerja diam-diam lebih berbahaya daripada yang
 * gagal berisik: user mengira transkripnya aman, lalu refresh memunculkan
 * potongan lama. Beri tahu sekali per sesi.
 */
function reportPersist(okSaved) {
  if (okSaved || state.storageWarned) return;
  state.storageWarned = true;
  showBanner(
    '⚠ Transkrip tidak bisa lagi disimpan — penyimpanan browser penuh. ' +
    'Sesi ini tetap jalan, tapi <strong>refresh akan kehilangan transkripnya</strong>. ' +
    'Export ke .txt sekarang, lalu tekan Bersihkan untuk melanjutkan.',
    'warn',
  );
}

init();
