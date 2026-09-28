// translator.js — client Gemini: resolve model, antrean serial, exponential backoff.
//
// Aturan yang dipegang modul ini:
//   - Hanya hasil `final` yang masuk ke sini (interim tidak pernah dikirim).
//   - Satu antrean serial. Tidak pernah ada dua request jalan bersamaan,
//     supaya rate limit free tier tidak langsung jebol.
//   - Teks yang gagal TIDAK PERNAH dibuang. Gagal sementara -> antre ulang;
//     gagal permanen -> baris ditandai error dan bisa dicoba lagi manual.

import { CONFIG } from './config.js';
import { getCachedModel, setCachedModel, getCachedMode, setCachedMode } from './storage.js';
import { glossaryPromptBlock } from './glossary.js';
import { briefingPromptBlock } from './meeting.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Tingkat kompatibilitas payload tertinggi (lihat _buildPayload).
const MAX_COMPAT_MODE = 2;

export class TranslationError extends Error {
  constructor(message, { retryable = false, code = '' } = {}) {
    super(message);
    this.name = 'TranslationError';
    this.retryable = retryable;
    this.code = code;
  }
}

function buildSystemPrompt(sourceName, targetName) {
  return [
    `Anda adalah mesin penerjemah profesional dari ${sourceName} ke ${targetName}.`,
    'Aturan keluaran:',
    `- Keluarkan HANYA hasil terjemahan dalam ${targetName}. Tanpa penjelasan, tanpa romaji, tanpa furigana, tanpa tanda kutip, tanpa label apa pun.`,
    '- Jangan menambah atau mengurangi informasi, dan jangan merapikan isi pembicaraan.',
    '- Pertahankan nada bicara (formal atau kasual) sedekat mungkin dengan sumbernya.',
    '- Istilah teknis, nama produk, nama perusahaan, dan singkatan berbahasa Inggris dibiarkan apa adanya.',
    '- Angka, satuan, tanggal, dan nama diri disalin persis.',
    `- Masukan berasal dari pengenalan suara dan bisa mengandung salah dengar. Terjemahkan apa yang paling mungkin dimaksud; jangan menambahkan catatan atau tanda tanya tentang keraguan itu.`,
    '- Kalau masukan bukan kalimat bermakna (gumaman, potongan bunyi, atau kosong), kembalikan string kosong. Jangan mengarang.',
  ].join('\n') + briefingPromptBlock() + glossaryPromptBlock();
}

function buildUserPrompt(text, context) {
  const parts = [];
  if (context && context.length) {
    // Terjemahan sebelumnya ikut dikirim, bukan hanya kalimat Jepangnya: itu yang
    // membuat istilah dan nama diri konsisten sepanjang rapat.
    parts.push('Kalimat sebelumnya beserta terjemahan yang sudah dipakai (JANGAN diterjemahkan ulang, hanya untuk menyambung makna dan menjaga konsistensi istilah):');
    context.forEach((c, i) => {
      const jp = typeof c === 'string' ? c : c.jp;
      const tr = typeof c === 'string' ? '' : c.tr;
      parts.push(tr ? `${i + 1}. ${jp} -> ${tr}` : `${i + 1}. ${jp}`);
    });
    parts.push('');
  }
  parts.push('Terjemahkan HANYA kalimat di antara penanda berikut:');
  parts.push('<<<');
  parts.push(text);
  parts.push('>>>');
  return parts.join('\n');
}

async function fetchJSON(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { res, body };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new TranslationError('Permintaan timeout', { retryable: true, code: 'timeout' });
    }
    throw new TranslationError('Tidak ada koneksi ke Gemini', { retryable: true, code: 'network' });
  } finally {
    clearTimeout(timer);
  }
}

/** Ambil penjelasan field yang ditolak dari body error Gemini, kalau ada. */
function fieldViolationsFromBody(body) {
  const details = body && body.error && body.error.details;
  if (!Array.isArray(details)) return '';
  const out = [];
  for (const d of details) {
    if (!d || !Array.isArray(d.fieldViolations)) continue;
    for (const v of d.fieldViolations) {
      const bit = [v.field, v.description].filter(Boolean).join(': ');
      if (bit) out.push(bit);
    }
  }
  return out.length ? ` (${out.join('; ')})` : '';
}

/** Ambil retryDelay dari body error Gemini ("21s") kalau ada. */
function retryDelayFromBody(body) {
  const details = body && body.error && body.error.details;
  if (!Array.isArray(details)) return 0;
  for (const d of details) {
    if (d && typeof d.retryDelay === 'string') {
      const m = d.retryDelay.match(/^(\d+(?:\.\d+)?)s$/);
      if (m) return Math.round(parseFloat(m[1]) * 1000);
    }
  }
  return 0;
}

export class Translator {
  constructor({ onRowUpdate, onStatus } = {}) {
    this.onRowUpdate = onRowUpdate || (() => {});
    this.onStatus = onStatus || (() => {});
    this.apiKey = '';
    this.sourceName = CONFIG.LANGS[CONFIG.DEFAULT_SOURCE].name;
    this.targetName = CONFIG.LANGS[CONFIG.DEFAULT_TARGET].name;
    this.model = getCachedModel();
    this.mode = getCachedMode(); // tingkat kompatibilitas payload yang terbukti jalan
    this.queue = [];
    this.inFlight = 0;
    this.pausedUntil = 0;   // rem global saat kena rate limit
    this.pumpTimer = null;
    this.epoch = 0;         // dinaikkan oleh clear(); job dari epoch lama dibuang
  }

  /**
   * API key dikirim lewat header, BUKAN query string `?key=`. Query string ikut
   * tercatat di log proxy, appliance TLS-inspection perusahaan, dan bisa dibaca
   * ekstensi browser yang melihat URL permintaan; header tidak. Google menerima
   * keduanya, dan preflight CORS untuk header ini di-cache satu jam sehingga
   * biaya tambahannya praktis nol.
   */
  _authHeaders() {
    return { 'x-goog-api-key': this.apiKey };
  }

  setApiKey(key) {
    if (key !== this.apiKey) {
      this.apiKey = key || '';
      this.model = getCachedModel();
      this.mode = getCachedMode();
    }
  }

  setTarget(code) {
    this.targetName = (CONFIG.LANGS[code] || CONFIG.LANGS[CONFIG.DEFAULT_TARGET]).name;
  }

  setSource(code) {
    this.sourceName = (CONFIG.LANGS[code] || CONFIG.LANGS[CONFIG.DEFAULT_SOURCE]).name;
  }

  get pending() {
    return this.queue.length + this.inFlight;
  }

  push(job) {
    this.queue.push({ attempt: 0, epoch: this.epoch, ...job });
    this.onRowUpdate(job.id, { state: 'queued' }, job.gen);
    this._pump();
  }

  clear() {
    this.queue = [];
    // Job yang sudah terbang tidak bisa dibatalkan, tapi hasilnya bisa diabaikan:
    // tanpa ini, jalur retry-nya mengantre ulang ke antrean yang sudah dikosongkan
    // dan menyalakan lagi rem rate limit di atas transkrip kosong.
    this.epoch += 1;
    this.pausedUntil = 0;
    if (this.pumpTimer) {
      clearTimeout(this.pumpTimer);
      this.pumpTimer = null;
    }
  }

  /** Model dipilih dari ListModels dengan key user — bukan dari hardcode ingatan. */
  async resolveModel({ force = false } = {}) {
    if (this.model && !force) return this.model;
    if (!this.apiKey) throw new TranslationError('API key belum diisi', { code: 'no-key' });

    const url = `${CONFIG.GEMINI_API_BASE}/models?pageSize=200`;
    let list = [];
    try {
      const { res, body } = await fetchJSON(url, { headers: this._authHeaders() });
      if (!res.ok) throw this._httpError(res, body);
      list = Array.isArray(body && body.models) ? body.models : [];
    } catch (err) {
      if (err instanceof TranslationError && err.code === 'network') {
        this.model = CONFIG.GEMINI_MODEL_FALLBACK;
        return this.model;
      }
      throw err;
    }

    const usable = list
      .filter((m) => {
        const methods = m.supportedGenerationMethods || m.supportedActions || null;
        return methods ? methods.includes('generateContent') : true;
      })
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean);

    const picked =
      CONFIG.GEMINI_MODEL_CANDIDATES.find((c) => usable.includes(c)) ||
      usable.find((n) => CONFIG.GEMINI_MODEL_PREFER_RE.test(n) && !CONFIG.GEMINI_MODEL_REJECT_RE.test(n)) ||
      CONFIG.GEMINI_MODEL_FALLBACK;

    this.model = picked;
    setCachedModel(picked);
    return picked;
  }

  /**
   * Panggilan satu kali di luar antrean terjemahan — dipakai untuk ringkasan
   * rapat. Tetap memakai resolusi model, tangga kompatibilitas payload, dan
   * penanganan error yang sama, tapi tidak boleh tersangkut di belakang antrean
   * kalimat yang sedang berjalan.
   */
  async oneShot({ sys, user, maxOutputTokens = 4096, temperature = 0.3 } = {}) {
    const job = { prompts: { sys, user }, maxOutputTokens, temperature };
    let lastErr = null;

    for (let attempt = 0; attempt < CONFIG.MAX_ATTEMPTS; attempt += 1) {
      // Rem global berlaku dua arah: panggilan ini ikut menunggu kalau antrean
      // live sedang kena rate limit, dan 429-nya sendiri ikut mengerem antrean.
      const brake = this.pausedUntil - Date.now();
      if (brake > 0) await sleep(brake);

      try {
        return await this._request(job);
      } catch (err) {
        lastErr = err instanceof TranslationError ? err : new TranslationError(String(err && err.message ? err.message : err));
        if (!lastErr.retryable) throw lastErr;
        const base = Math.min(CONFIG.BACKOFF_BASE_MS * 2 ** attempt, CONFIG.BACKOFF_MAX_MS);
        const delay = Math.max(lastErr.retryAfterMs || 0, base);
        if (lastErr.code === 'rate-limit') this.pausedUntil = Math.max(this.pausedUntil, Date.now() + delay);
        await sleep(delay);
      }
    }
    throw lastErr;
  }

  /**
   * Beberapa request boleh jalan bersamaan supaya antrean tidak tertinggal jauh
   * di belakang pembicaraan pada rapat panjang. Rate limit direm secara GLOBAL,
   * bukan per jalur: kena 429 sekali berarti semua jalur menunggu, sehingga
   * paralelisme tidak memperburuk keadaan justru saat kuota sedang ketat.
   */
  _pump() {
    if (this.pumpTimer) return;

    const wait = this.pausedUntil - Date.now();
    if (wait > 0) {
      this.pumpTimer = setTimeout(() => {
        this.pumpTimer = null;
        this._pump();
      }, wait);
      return;
    }

    while (this.inFlight < CONFIG.MAX_CONCURRENT && this.queue.length) {
      const job = this.queue.shift();
      this.inFlight += 1;
      this._run(job);
    }

    if (!this.inFlight && !this.queue.length) this.onStatus({ kind: 'idle', pending: 0 });
  }

  async _run(job) {
    this.onRowUpdate(job.id, { state: 'translating' }, job.gen);
    this.onStatus({ kind: 'translating', pending: this.pending });

    try {
      const text = await this._request(job);
      if (job.epoch !== this.epoch) return;
      this.onRowUpdate(job.id, { state: 'done', translation: text, error: '' }, job.gen);
    } catch (err) {
      if (job.epoch !== this.epoch) return;
      const te = err instanceof TranslationError ? err : new TranslationError(String(err && err.message ? err.message : err));
      job.attempt += 1;

      if (te.retryable && job.attempt < CONFIG.MAX_ATTEMPTS) {
        const base = Math.min(CONFIG.BACKOFF_BASE_MS * 2 ** (job.attempt - 1), CONFIG.BACKOFF_MAX_MS);
        const delay = Math.max(te.retryAfterMs || 0, base) + Math.floor(Math.random() * 400);

        this.pausedUntil = Math.max(this.pausedUntil, Date.now() + delay);
        this.queue.unshift(job); // urutan kalimat dijaga: yang gagal kembali ke depan
        this.onRowUpdate(job.id, { state: 'retrying', error: te.message }, job.gen);
        this.onStatus({
          kind: te.code === 'rate-limit' ? 'rate-limit' : 'retrying',
          waitMs: delay,
          message: te.message,
          pending: this.pending,
        });
      } else {
        this.onRowUpdate(job.id, { state: 'error', error: te.message }, job.gen);
        this.onStatus({ kind: 'error', message: te.message, pending: this.pending });
      }
    } finally {
      this.inFlight -= 1;
      this._pump();
    }
  }

  /**
   * Tidak semua model menerima payload yang sama. `thinkingConfig` ditolak model
   * lama, dan sebagian model tidak mengenal `systemInstruction`. Google membalas
   * keduanya dengan 400 "Request contains an invalid argument" yang generik —
   * tidak menyebut field apa pun — jadi jangan mencocokkan pesan error.
   * Sebagai gantinya payload diturunkan bertahap sampai diterima, lalu mode yang
   * berhasil diingat supaya tidak mengulang tebakan tiap kalimat.
   *   0 = systemInstruction + thinkingConfig
   *   1 = systemInstruction saja
   *   2 = tanpa keduanya (system prompt digabung ke isi pesan)
   */
  _buildPayload(job, mode) {
    // Job terjemahan menyusun promptnya sendiri; job satu-kali (mis. ringkasan
    // rapat) membawa prompt jadi lewat `job.prompts`.
    const sys = job.prompts ? job.prompts.sys : buildSystemPrompt(this.sourceName, this.targetName);
    const context = job.getContext ? job.getContext() : job.context;
    const user = job.prompts ? job.prompts.user : buildUserPrompt(job.text, context);

    const generationConfig = {
      temperature: job.temperature ?? 0.2,
      topP: 0.9,
      maxOutputTokens: job.maxOutputTokens ?? 1024,
    };
    if (mode === 0) generationConfig.thinkingConfig = { thinkingBudget: 0 };

    const payload = {
      contents: [{ role: 'user', parts: [{ text: mode >= 2 ? `${sys}\n\n${user}` : user }] }],
      generationConfig,
    };
    if (mode < 2) payload.systemInstruction = { parts: [{ text: sys }] };
    return payload;
  }

  async _request(job, depth = 0) {
    if (!this.apiKey) throw new TranslationError('API key belum diisi', { code: 'no-key' });
    const model = await this.resolveModel();
    const modeUsed = this.mode;

    const url = `${CONFIG.GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`;
    const { res, body } = await fetchJSON(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this._authHeaders() },
      body: JSON.stringify(this._buildPayload(job, modeUsed)),
    });

    if (!res.ok) {
      const err = this._httpError(res, body, model);

      // Model tidak ada / sudah pensiun → resolve ulang lewat ListModels.
      if ((res.status === 404 || res.status === 400) && /model/i.test(err.rawMessage) && !job._modelRetried) {
        job._modelRetried = true;
        setCachedModel(null);
        this.model = null;
        await this.resolveModel({ force: true });
        return this._request(job, depth + 1);
      }

      // 400 lain → turunkan payload satu tingkat dan coba lagi. Dengan request
      // paralel, dua kegagalan bersamaan tidak boleh menaikkan tingkat dua kali
      // dan melewati tingkat di antaranya.
      if (res.status === 400 && err.code !== 'bad-key' && depth < 3) {
        if (this.mode === modeUsed && this.mode < MAX_COMPAT_MODE) {
          this.mode += 1;
          setCachedMode(this.mode);
        }
        if (this.mode !== modeUsed) return this._request(job, depth + 1);
      }

      throw err;
    }

    return this._extractText(body);
  }

  _extractText(body) {
    const cand = body && body.candidates && body.candidates[0];
    if (!cand) {
      const blocked = body && body.promptFeedback && body.promptFeedback.blockReason;
      if (blocked) throw new TranslationError(`Diblokir filter Gemini (${blocked})`, { code: 'blocked' });
      return '';
    }
    if (cand.finishReason === 'SAFETY') {
      throw new TranslationError('Diblokir filter keamanan Gemini', { code: 'safety' });
    }
    const parts = (cand.content && cand.content.parts) || [];
    const text = parts.map((p) => p.text || '').join('').trim();
    return text.replace(/^["'「『]+|["'」』]+$/g, '').trim();
  }

  _httpError(res, body, model = '') {
    const raw = String((body && body.error && body.error.message) || res.statusText || '');
    const status = res.status;
    const tag = (err) => { err.rawMessage = raw; return err; };

    if (status === 429) {
      const err = tag(new TranslationError('Rate limit Gemini', { retryable: true, code: 'rate-limit' }));
      err.retryAfterMs = retryDelayFromBody(body);
      return err;
    }
    if (status >= 500) {
      return tag(new TranslationError(`Server Gemini bermasalah (${status})`, { retryable: true, code: 'server' }));
    }
    if (status === 400 && /api key not valid/i.test(raw)) {
      return tag(new TranslationError('API key tidak valid', { code: 'bad-key' }));
    }
    if (status === 401 || status === 403) {
      return tag(new TranslationError('API key ditolak — cek key dan izin Generative Language API', { code: 'bad-key' }));
    }

    // Pesan 400 dari Gemini sering generik. Kalau ada fieldViolations, itulah
    // satu-satunya petunjuk field mana yang ditolak — jangan dibuang.
    const detail = fieldViolationsFromBody(body);
    const where = model ? ` [${model}]` : '';
    return tag(new TranslationError(`${raw || `Gagal (HTTP ${status})`}${detail}${where}`, { code: `http-${status}` }));
  }
}
