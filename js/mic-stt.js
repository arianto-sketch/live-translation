// mic-stt.js — pembungkus Web Speech API.
//
// Bagian paling rawan di seluruh aplikasi: SpeechRecognition di Chrome berhenti
// sendiri saat hening (biasanya <60 detik) dan kadang mati tanpa memicu `onend`
// sama sekali. Karena itu ada DUA lapis pertahanan:
//   1. handler `onend` yang me-restart selama flag isListening masih true
//   2. watchdog yang memaksa restart kalau tidak ada aktivitas sama sekali
// Handler dipasang SATU KALI di constructor dan instance-nya dipakai ulang,
// supaya tidak ada listener yang bocor dan menumpuk tiap restart.

import { CONFIG } from './config.js';

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

const WATCHDOG_INTERVAL_MS = 10000;
const WATCHDOG_IDLE_MS = 25000;

export const isSTTSupported = () => Boolean(SpeechRecognition);

export class MicSTT {
  constructor({ lang = CONFIG.LANGS[CONFIG.DEFAULT_SOURCE].code, onInterim, onFinal, onState, onError } = {}) {
    if (!SpeechRecognition) throw new Error('SpeechRecognition tidak tersedia di browser ini.');

    this.onInterim = onInterim || (() => {});
    this.onFinal = onFinal || (() => {});
    this.onState = onState || (() => {});
    this.onError = onError || (() => {});

    this.isListening = false;     // niat user, bukan status engine
    this.isRunning = false;       // status engine sebenarnya
    this._restartTimer = null;
    this._watchdogTimer = null;
    this._burst = 0;              // restart beruntun yang gagal menghasilkan audio
    this._lastStartAt = 0;
    this._lastActivityAt = 0;
    this._phraseStartAt = null;   // untuk timestamp mulai kalimat (dipakai .srt)

    const rec = new SpeechRecognition();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    this.rec = rec;

    rec.onstart = () => {
      this.isRunning = true;
      this._lastStartAt = Date.now();
      this._lastActivityAt = Date.now();
      this.onState('listening');
    };

    rec.onaudiostart = () => { this._lastActivityAt = Date.now(); };
    rec.onspeechstart = () => {
      this._lastActivityAt = Date.now();
      this._burst = 0; // ada suara masuk → sesi ini sehat
    };

    rec.onresult = (event) => {
      this._lastActivityAt = Date.now();
      this._burst = 0;
      let interim = '';

      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = (result[0] && result[0].transcript ? result[0].transcript : '').trim();
        if (!text) continue;

        if (result.isFinal) {
          const startedAt = this._phraseStartAt || Date.now();
          this._phraseStartAt = null;
          this.onFinal({
            text,
            confidence: result[0].confidence,
            startedAt,
            endedAt: Date.now(),
          });
        } else {
          if (this._phraseStartAt === null) this._phraseStartAt = Date.now();
          interim += text;
        }
      }

      this.onInterim(interim);
    };

    rec.onerror = (event) => {
      const code = event.error || 'unknown';
      this._lastActivityAt = Date.now();

      // Error fatal: percuma restart, izin tidak akan tiba-tiba muncul.
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        this.isListening = false;
        this._clearTimers();
        this.onError(code, { fatal: true });
        return;
      }

      // 'no-speech' itu normal saat hening — jangan ributkan ke user,
      // tapi tetap dihitung supaya restart tidak jadi loop kencang.
      if (code === 'no-speech' || code === 'aborted') {
        this.onError(code, { fatal: false, quiet: true });
        return;
      }

      this._burst += 1;
      this.onError(code, { fatal: false });
    };

    rec.onend = () => {
      this.isRunning = false;
      // Kalimat yang terputus saat engine mati tidak boleh menyumbangkan waktu
      // mulainya ke kalimat berikutnya — timestamp barisnya jadi salah dan cue
      // .srt bisa mulai sebelum cue sebelumnya. Teks interim-nya juga harus
      // dibersihkan, kalau tidak tulisan abu-abu itu menetap di layar.
      this._phraseStartAt = null;
      this.onInterim('');
      if (!this.isListening) {
        this.onState('stopped');
        return;
      }
      // Sesi yang mati kurang dari 1 detik setelah start = kemungkinan gagal beruntun.
      if (Date.now() - this._lastStartAt < 1000) this._burst += 1;
      this._scheduleRestart();
    };
  }

  /**
   * Ganti bahasa pengenalan. Web Speech API membaca `lang` saat sesi dimulai,
   * jadi sesi yang sedang jalan harus dihentikan; handler `onend` yang sudah ada
   * akan menyalakannya kembali dengan bahasa baru.
   */
  setLang(code) {
    if (!code || this.rec.lang === code) return;
    this.rec.lang = code;
    if (!this.isListening) return;
    this._phraseStartAt = null;
    try {
      this.rec.stop();
    } catch {
      this.isRunning = false;
      this._scheduleRestart();
    }
  }

  start() {
    if (this.isListening) return;
    this.isListening = true;
    this._burst = 0;
    this._phraseStartAt = null;
    this.onState('starting');
    this._startEngine();
    this._startWatchdog();
  }

  stop() {
    this.isListening = false;
    this._clearTimers();
    this._phraseStartAt = null;
    try {
      this.rec.stop();
    } catch {
      /* sudah berhenti */
    }
    this.onState('stopped');
  }

  // --- internal ---

  _startEngine() {
    if (!this.isListening) return;
    try {
      this.rec.start();
    } catch (err) {
      // InvalidStateError = engine sebenarnya masih jalan. Jangan panik,
      // jangan bikin instance baru (itu sumber kebocoran handler).
      if (err && err.name === 'InvalidStateError') {
        this.isRunning = true;
        return;
      }
      this._burst += 1;
      this.onError('start-failed', { fatal: false, detail: String(err) });
      this._scheduleRestart();
    }
  }

  _scheduleRestart() {
    if (!this.isListening || this._restartTimer) return;
    const over = Math.max(0, this._burst - CONFIG.STT_RESTART_BURST_LIMIT);
    const delay = Math.min(
      CONFIG.STT_RESTART_DELAY_MS * 2 ** over,
      CONFIG.STT_RESTART_MAX_DELAY_MS,
    );
    this.onState('restarting');
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null;
      this._startEngine();
    }, delay);
  }

  _startWatchdog() {
    if (this._watchdogTimer) return;
    this._watchdogTimer = setInterval(() => {
      if (!this.isListening) return;
      const idleFor = Date.now() - this._lastActivityAt;
      if (idleFor < WATCHDOG_IDLE_MS) return;

      // Engine diam terlalu lama. Kalau masih "jalan", paksa berhenti supaya
      // onend menyalakan ulang; kalau memang sudah mati, nyalakan langsung.
      this._lastActivityAt = Date.now();
      if (this.isRunning) {
        try {
          this.rec.stop();
        } catch {
          this.isRunning = false;
          this._scheduleRestart();
        }
      } else {
        this._scheduleRestart();
      }
    }, WATCHDOG_INTERVAL_MS);
  }

  _clearTimers() {
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
    if (this._watchdogTimer) {
      clearInterval(this._watchdogTimer);
      this._watchdogTimer = null;
    }
  }
}
