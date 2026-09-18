// mic-level.js — pengukur level mikrofon.
//
// Web Speech API tidak memberi akses ke audionya sama sekali: Chrome menangkap,
// memproses, dan mengirim sendiri ke server Google. Jadi modul ini membuka
// stream-nya SENDIRI lewat getUserMedia hanya untuk mengukur level — tidak untuk
// transkripsi, dan tidak mengganggu SpeechRecognition yang jalan bersamaan.
//
// echoCancellation/noiseSuppression/autoGainControl sengaja dimatikan: AGC akan
// mengangkat suara yang sebenarnya lemah dan justru menyembunyikan gejala
// "mic terlalu jauh" yang ingin kita tunjukkan ke user.

import { CONFIG } from './config.js';

export class MicLevel {
  constructor({ onLevel, onUnavailable } = {}) {
    this.onLevel = onLevel || (() => {});
    this.onUnavailable = onUnavailable || (() => {});
    this.retried = false;
    this.retryTimer = null;
    this.stream = null;
    this.ctx = null;
    this.analyser = null;
    this.buffer = null;
    this.timer = null;
    this.running = false;
  }

  async start() {
    if (this.running) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.AudioContext) {
      this._fail('tidak didukung browser');
      return false;
    }

    this.running = true;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch (err) {
      this.running = false;
      const reason = (err && err.name) || 'gagal';

      // Chrome bisa menolak permintaan kedua saat SpeechRecognition baru merebut
      // mic. Coba sekali lagi setelah jeda; kalau tetap gagal, laporkan apa adanya
      // supaya user tahu alasannya tanpa membuka DevTools.
      if (!this.retried && reason !== 'NotAllowedError') {
        this.retried = true;
        this._fail(`${reason} — mencoba ulang`);
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          this.start();
        }, CONFIG.MIC_LEVEL_RETRY_MS);
        return false;
      }

      this._fail(reason);
      return false;
    }

    // start() bisa dibatalkan saat await di atas masih berjalan.
    if (!this.running) {
      this._releaseStream();
      return false;
    }

    this.ctx = new AudioContext();
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        /* lanjut saja; meter mungkin diam */
      }
    }

    const source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0;
    source.connect(this.analyser);
    this.buffer = new Float32Array(this.analyser.fftSize);

    this.timer = setInterval(() => this._sample(), CONFIG.MIC_LEVEL_INTERVAL_MS);
    return true;
  }

  stop() {
    this.running = false;
    this.retried = false;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.analyser = null;
    this.buffer = null;
    this._releaseStream();
    this.onLevel({ rms: 0, peak: 0, active: false });
  }

  _fail(reason) {
    // Jangan hilang tanpa penjelasan: seluruh gunanya modul ini adalah memberi tahu
    // user apa yang terjadi dengan mic-nya.
    console.warn(`[mic-level] tidak tersedia: ${reason}`);
    this.onUnavailable(reason);
  }

  _releaseStream() {
    if (!this.stream) return;
    this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }

  _sample() {
    if (!this.analyser || !this.buffer) return;
    this.analyser.getFloatTimeDomainData(this.buffer);

    let sum = 0;
    let peak = 0;
    for (let i = 0; i < this.buffer.length; i += 1) {
      const v = this.buffer[i];
      sum += v * v;
      const abs = v < 0 ? -v : v;
      if (abs > peak) peak = abs;
    }

    this.onLevel({ rms: Math.sqrt(sum / this.buffer.length), peak, active: true });
  }
}
