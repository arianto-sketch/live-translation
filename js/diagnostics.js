// diagnostics.js — pemeriksaan sistem yang dijalankan di browser user sendiri.
//
// Harness di tests/ memakai SpeechRecognition tiruan dan perangkat audio palsu,
// jadi ia tidak pernah bisa membuktikan bahwa mic, engine pengenalan suara, dan
// koneksi Gemini benar-benar jalan di komputer user. Modul ini menutup celah itu:
// satu klik, semua pemeriksaan jalan di Chrome sungguhan, hasilnya bisa disalin.
//
// Setiap pemeriksaan mengembalikan { name, status, detail } dengan status
// 'ok' | 'warn' | 'fail' | 'skip'. Tidak ada pemeriksaan yang boleh melempar —
// satu yang gagal tidak boleh menghentikan sisanya.

import { CONFIG } from './config.js';

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

// Pelanggaran CSP dicatat sejak modul dimuat, supaya yang terjadi sebelum tombol
// Diagnosa ditekan (mis. script yang disisipkan hosting) tetap tertangkap.
const cspViolations = [];
document.addEventListener('securitypolicyviolation', (e) => {
  cspViolations.push(`${e.violatedDirective} → ${e.blockedURI || '(inline)'}`);
});

const ok = (name, detail) => ({ name, status: 'ok', detail });
const warn = (name, detail) => ({ name, status: 'warn', detail });
const fail = (name, detail) => ({ name, status: 'fail', detail });
const skip = (name, detail) => ({ name, status: 'skip', detail });

async function safe(name, fn) {
  try {
    return await fn();
  } catch (err) {
    return fail(name, `pemeriksaan error: ${err && err.message ? err.message : err}`);
  }
}

function withTimeout(promise, ms, onTimeout) {
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(onTimeout()), ms))]);
}

// --- pemeriksaan satu per satu ---

function checkVersion() {
  return ok('Versi aplikasi', `${CONFIG.APP_VERSION} — cocokkan dengan README di GitHub untuk memastikan deploy terbaru sudah live`);
}

function checkBrowser() {
  const ua = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|iPod/i.test(ua);
  const edge = /Edg\//.test(ua);
  const chrome = Boolean(window.chrome) && /Chrome\//.test(ua);
  const ver = (ua.match(/(?:Chrome|Edg)\/(\d+)/) || [])[1];
  if (mobile) return warn('Browser', `perangkat mobile terdeteksi — aplikasi ini untuk desktop`);
  if (chrome) return ok('Browser', `${edge ? 'Edge' : 'Chrome'} ${ver || ''} desktop`.trim());
  return fail('Browser', 'bukan Chrome/Edge — Web Speech API kemungkinan besar tidak tersedia');
}

function checkSecureContext() {
  return window.isSecureContext
    ? ok('Konteks aman', `${location.protocol}//${location.host}`)
    : fail('Konteks aman', 'halaman bukan HTTPS/localhost — mikrofon tidak akan pernah diizinkan');
}

async function checkMicPermission() {
  if (!navigator.permissions || !navigator.permissions.query) {
    return skip('Izin mikrofon', 'browser tidak mendukung Permissions API');
  }
  const res = await navigator.permissions.query({ name: 'microphone' });
  if (res.state === 'granted') return ok('Izin mikrofon', 'diizinkan');
  if (res.state === 'prompt') return warn('Izin mikrofon', 'belum ditentukan — browser akan bertanya saat Mulai ditekan');
  return fail('Izin mikrofon', 'DITOLAK — klik ikon gembok di address bar → Microphone → Izinkan');
}

async function checkMicLevel({ listening }) {
  const name = 'Mikrofon & level suara';
  if (listening) return skip(name, 'tekan Berhenti dulu — pengukuran butuh mic yang tidak sedang dipakai');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return fail(name, 'getUserMedia tidak tersedia');
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (err) {
    return fail(name, `mic tidak bisa dibuka: ${err.name || err}`);
  }

  const track = stream.getAudioTracks()[0];
  const device = (track && track.label) || 'perangkat tanpa nama';
  const ctx = new AudioContext();
  try {
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);

    // Ambil RMS tertinggi selama jendela ukur — user diminta bicara selama itu.
    let peak = 0;
    const until = Date.now() + CONFIG.DIAG_MIC_SAMPLE_MS;
    while (Date.now() < until) {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
      peak = Math.max(peak, Math.sqrt(sum / buf.length));
      await new Promise((r) => setTimeout(r, 80));
    }

    const rms = peak.toFixed(3);
    if (peak < CONFIG.MIC_SILENT_RMS) return fail(name, `${device}: tidak ada sinyal (RMS ${rms}) — mic ter-mute atau salah perangkat`);
    if (peak < CONFIG.MIC_WEAK_RMS) return warn(name, `${device}: suara lemah (RMS ${rms}) — dekatkan mic atau naikkan gain`);
    return ok(name, `${device}: level baik (RMS ${rms})`);
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    ctx.close().catch(() => {});
  }
}

async function checkSpeechEngine({ listening, lang }) {
  const name = 'Engine pengenalan suara';
  if (!SpeechRecognition) return fail(name, 'Web Speech API tidak ada di browser ini');
  if (listening) return ok(name, 'sedang berjalan — sesi aktif membuktikan engine menyala');

  // Engine sungguhan dinyalakan sebentar lalu dimatikan. Ini satu-satunya cara
  // membuktikan ia benar-benar bisa start di mesin ini, bukan sekadar ada.
  const rec = new SpeechRecognition();
  rec.lang = lang;
  rec.continuous = false;
  rec.interimResults = false;

  const outcome = new Promise((resolve) => {
    rec.onstart = () => resolve(ok(name, `menyala (${lang})`));
    rec.onerror = (e) => {
      const code = e.error || 'unknown';
      if (code === 'not-allowed' || code === 'service-not-allowed') resolve(fail(name, `ditolak: ${code}`));
      else if (code === 'network') resolve(fail(name, 'tidak bisa menghubungi layanan pengenalan suara Google (network)'));
      else if (code === 'no-speech' || code === 'aborted') resolve(ok(name, `menyala (${lang})`));
      else resolve(warn(name, `error: ${code}`));
    };
  });

  try {
    rec.start();
  } catch (err) {
    return fail(name, `tidak bisa start: ${err.name || err}`);
  }

  const result = await withTimeout(outcome, CONFIG.DIAG_STT_TIMEOUT_MS,
    () => warn(name, 'tidak ada respons dalam 4 detik — engine mungkin tertahan'));
  try { rec.abort(); } catch { /* sudah berhenti */ }
  return result;
}

function checkStorage() {
  const name = 'Penyimpanan browser';
  const key = 'lt.__diag';
  try {
    localStorage.setItem(key, '1');
    const back = localStorage.getItem(key);
    localStorage.removeItem(key);
    return back === '1' ? ok(name, 'localStorage bisa ditulis dan dibaca') : fail(name, 'tulis/baca tidak konsisten');
  } catch (err) {
    return fail(name, `localStorage diblokir atau penuh: ${err.name || err}`);
  }
}

async function checkGemini({ translator }) {
  const name = 'Koneksi Gemini';
  if (!translator.apiKey) return warn(name, 'API key belum diisi — terjemahan dan ringkasan mati');
  // ListModels tidak memakai kuota generasi, jadi aman dipakai sebagai uji koneksi.
  try {
    const model = await translator.resolveModel({ force: true });
    return ok(name, `terhubung — model: ${model}`);
  } catch (err) {
    // Kegagalan di sini adalah jawaban, bukan kerusakan pemeriksaan.
    return fail(name, `${err && err.message ? err.message : err}`);
  }
}

function checkCsp() {
  const name = 'Content Security Policy';
  if (!cspViolations.length) return ok(name, 'tidak ada pelanggaran sejak halaman dimuat');
  return warn(name, `${cspViolations.length} diblokir: ${cspViolations.slice(0, 3).join('; ')} — kalau aplikasi bermasalah, host ini perlu ditambahkan ke CSP di index.html`);
}

/**
 * Jalankan semua pemeriksaan berurutan. `onProgress(name, doneSoFar)` dipanggil
 * sebelum tiap pemeriksaan, membawa hasil yang sudah selesai — supaya layar tidak
 * kehilangan hasil sebelumnya selama pemeriksaan berikutnya berjalan.
 */
export async function runDiagnostics({ translator, listening, lang, onProgress = () => {} }) {
  const steps = [
    ['Versi aplikasi', () => checkVersion()],
    ['Browser', () => checkBrowser()],
    ['Konteks aman', () => checkSecureContext()],
    ['Izin mikrofon', () => checkMicPermission()],
    ['Mikrofon & level suara', () => checkMicLevel({ listening })],
    ['Engine pengenalan suara', () => checkSpeechEngine({ listening, lang })],
    ['Penyimpanan browser', () => checkStorage()],
    ['Koneksi Gemini', () => checkGemini({ translator })],
    ['Content Security Policy', () => checkCsp()],
  ];

  const results = [];
  for (const [name, fn] of steps) {
    onProgress(name, results.slice());
    results.push(await safe(name, fn));
  }
  return results;
}

/** Laporan teks polos untuk disalin ke chat atau tiket. Tanpa API key. */
export function formatReport(results) {
  const mark = { ok: '✓', warn: '⚠', fail: '✕', skip: '–' };
  const lines = [
    `Diagnosa live-translation — ${new Date().toLocaleString('id-ID')}`,
    `URL: ${location.origin}${location.pathname}`,
    '',
    ...results.map((r) => `${mark[r.status]} ${r.name}: ${r.detail}`),
  ];
  return lines.join('\n');
}

export { cspViolations as _cspViolations };
