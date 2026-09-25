const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');

const BASE = process.env.BASE || 'http://localhost:8000';
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FAKE_STT = `
(() => {
  window.__stt = { starts: 0, stops: 0, inst: null };
  class FakeSR {
    constructor() {
      this.lang = ''; this.continuous = false; this.interimResults = false;
      this._running = false;
      window.__stt.inst = this;
    }
    start() {
      if (this._running) { const e = new Error('already started'); e.name = 'InvalidStateError'; throw e; }
      this._running = true; window.__stt.starts += 1;
      setTimeout(() => this.onstart && this.onstart(), 0);
    }
    stop() {
      if (!this._running) return;
      this._running = false; window.__stt.stops += 1;
      setTimeout(() => this.onend && this.onend(), 0);
    }
    abort() { this.stop(); }
  }
  window.webkitSpeechRecognition = FakeSR;
  window.SpeechRecognition = FakeSR;
  window.__emit = (text, isFinal) => {
    const inst = window.__stt.inst;
    const results = [{ 0: { transcript: text, confidence: 0.9 }, isFinal, length: 1 }];
    results.length = 1;
    inst.onresult({ resultIndex: 0, results });
  };
  window.__die = () => { const i = window.__stt.inst; i._running = false; i.onend && i.onend(); };
  window.__err = (code) => { window.__stt.inst.onerror({ error: code }); };
})();
`;

async function makeContext(browser, { stt = true, apiRoutes = true, state = null } = {}) {
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 900, height: 380 }, storageState: state || undefined });
  if (stt) await ctx.addInitScript(FAKE_STT);
  else await ctx.addInitScript(`delete window.webkitSpeechRecognition; delete window.SpeechRecognition;`);

  if (apiRoutes) {
    let genCalls = 0;
    ctx.__genCalls = () => genCalls;
    await ctx.route('**://generativelanguage.googleapis.com/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/models?')) {
        return route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({ models: [
            { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
          ] }),
        });
      }
      if (url.includes(':generateContent')) {
        genCalls += 1;
        if (genCalls === 1) {
          return route.fulfill({
            status: 429, contentType: 'application/json',
            body: JSON.stringify({ error: { code: 429, message: 'Quota exceeded', details: [{ retryDelay: '1s' }] } }),
          });
        }
        const body = JSON.parse(route.request().postData() || '{}');
        const sent = body.contents[0].parts[0].text;
        const m = sent.match(/<<<\n([\s\S]*?)\n>>>/);
        return route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'TR:' + (m ? m[1] : '?') }] }, finishReason: 'STOP' }] }),
        });
      }
      return route.fulfill({ status: 404, body: '{}' });
    });
  }
  return ctx;
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: ['--no-sandbox'],
  });

  // ---------- Skenario 1: alur utama ----------
  let ctx = await makeContext(browser);
  let page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await page.goto(BASE, { waitUntil: 'networkidle' });
  check('halaman termuat tanpa JS error', errors.length === 0, errors.join(' | '));
  check('banner "browser tidak didukung" tersembunyi saat STT ada', await page.locator('#unsupported').isHidden());

  // API key -> resolve model
  await page.fill('#inpKey', 'FAKE-KEY-123');
  await page.dispatchEvent('#inpKey', 'change');
  await page.waitForFunction(() => document.getElementById('meta').textContent.includes('model:'), null, { timeout: 5000 });
  const meta = await page.textContent('#meta');
  check('model di-resolve lewat ListModels (bukan hardcode)', meta.includes('gemini-2.5-flash-lite'), meta);

  // Mulai
  await page.click('#btnToggle');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('Mendengarkan'), null, { timeout: 5000 });
  check('status jadi "● Mendengarkan" setelah Mulai', true);
  check('tombol berubah jadi Berhenti', (await page.textContent('#btnToggleLabel')) === 'Berhenti');
  const sttCfg = await page.evaluate(() => {
    const i = window.__stt.inst; return { lang: i.lang, cont: i.continuous, interim: i.interimResults };
  });
  check('SpeechRecognition dikonfigurasi ja-JP/continuous/interim',
    sttCfg.lang === 'ja-JP' && sttCfg.cont === true && sttCfg.interim === true, JSON.stringify(sttCfg));

  // Tanpa akses mic sungguhan, meter harus MELAPOR alasannya, bukan hilang diam-diam
  await page.waitForFunction(
    () => (document.getElementById('levelText').textContent || '').includes('tidak tersedia'),
    null, { timeout: 8000 },
  ).catch(() => {});
  const naLabel = (await page.textContent('#levelText')).trim();
  const naTitle = await page.getAttribute('#levelWrap', 'title');
  check('mic tidak bisa dibuka -> meter melapor, tidak hilang', naLabel.includes('tidak tersedia'), naLabel);
  check('alasan kegagalan bisa dibaca user tanpa DevTools', Boolean(naTitle && naTitle.includes('tidak bisa dibuka')), String(naTitle).slice(0, 60));

  // Interim
  await page.evaluate(() => window.__emit('こんに', false));
  await page.waitForSelector('#interimRow:not([hidden])', { timeout: 3000 });
  check('hasil interim tampil di baris abu-abu', (await page.textContent('#interimText')) === 'こんに');

  // Final panjang -> baris permanen
  await page.evaluate(() => window.__emit('こんにちは、今日はいい天気ですね。', true));
  await page.waitForSelector('#rows .row', { timeout: 3000 });
  check('final jadi baris permanen', (await page.locator('#rows .row').count()) === 1);
  check('baris punya timestamp', /^\d{2}:\d{2}:\d{2}$/.test((await page.textContent('#rows .row .ts')).trim()));
  check('baris interim dibersihkan setelah final', await page.locator('#interimRow').isHidden());

  // 429 -> backoff -> sukses (teks tidak boleh hilang)
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('Rate limit'), null, { timeout: 5000 });
  check('status menampilkan "⚠ Rate limit — coba lagi Ns"', /Rate limit — coba lagi \d+s/.test(await page.textContent('#status')));
  await page.waitForFunction(
    () => ((document.querySelector('#rows .row .cell-dst') || {}).textContent || '').replace(/\u00a0/g, '').trim().startsWith('TR:'),
    null, { timeout: 15000 });
  const dst = (await page.textContent('#rows .row .cell-dst')).replace(/\u00a0/g, '').trim();
  check('baris yang kena 429 diantre ulang dan berhasil diterjemahkan', dst === 'TR:こんにちは、今日はいい天気ですね。', dst);

  // Segmentasi: potongan tanpa tanda akhir kalimat ditahan sampai kalimat utuh
  const before = await page.locator('#rows .row').count();
  await page.evaluate(() => window.__emit('明日の会議は', true));
  await sleep(300);
  check('potongan tanpa akhir kalimat ditahan', (await page.locator('#rows .row').count()) === before);
  await page.evaluate(() => window.__emit('何時からですか。', true));
  await page.waitForFunction((n) => document.querySelectorAll('#rows .row').length === n + 1, before, { timeout: 4000 });
  const joined = (await page.textContent('#rows .row:last-child .cell-src')).trim();
  check('potongan disatukan jadi satu kalimat utuh', joined.includes('明日の会議は何時からですか。'), joined);

  // Segmentasi: hening mengirim potongan yang belum berakhir titik
  const before2 = await page.locator('#rows .row').count();
  await page.evaluate(() => window.__emit('資料はあとで送ります', true));
  await page.waitForFunction((n) => document.querySelectorAll('#rows .row').length === n + 1, before2, { timeout: 6000 });
  check('potongan tanpa titik dikirim setelah hening', true);

  // Gumaman pendek dibuang
  const before3 = await page.locator('#rows .row').count();
  await page.evaluate(() => window.__emit('えー', true));
  await sleep(2500);
  check('gumaman sangat pendek tidak jadi baris', (await page.locator('#rows .row').count()) === before3);

  await sleep(800);

  // Auto-restart saat engine mati sendiri
  const startsBefore = await page.evaluate(() => window.__stt.starts);
  await page.evaluate(() => window.__die());
  await page.waitForFunction((n) => window.__stt.starts > n, startsBefore, { timeout: 6000 });
  check('SpeechRecognition auto-restart setelah onend', true, `starts ${startsBefore} -> ${await page.evaluate(() => window.__stt.starts)}`);
  const sameInstance = await page.evaluate(() => window.__stt.inst && typeof window.__stt.inst.onend === 'function');
  check('instance dipakai ulang (handler tidak bocor)', sameInstance);

  // no-speech tidak boleh memunculkan banner
  await page.evaluate(() => window.__err('no-speech'));
  await sleep(300);
  check('error "no-speech" tidak memunculkan banner', await page.locator('#banner').isHidden());

  // Auto-scroll berhenti saat user scroll ke atas (butuh konten yang overflow)
  for (let i = 0; i < 10; i += 1) {
    await page.evaluate((n) => window.__emit('これはスクロールのテスト用の長い文章です。番号' + n + '。', true), i);
    await sleep(60);
  }
  await page.waitForFunction(() => {
    const s = document.getElementById('scroller');
    return s.scrollHeight - s.clientHeight > 100;
  }, null, { timeout: 5000 });
  check('kontainer transkrip bisa di-scroll', true);
  await page.evaluate(() => { document.getElementById('scroller').scrollTop = 0; });
  await sleep(300);
  const jumpVisible = await page.locator('#btnJump').isVisible().catch(() => false);
  check('tombol "baris baru" muncul saat user scroll ke atas', jumpVisible);
  const topBefore = await page.evaluate(() => document.getElementById('scroller').scrollTop);
  await page.evaluate(() => window.__emit('自動スクロールが止まっているかの確認です。', true));
  await sleep(400);
  const topAfter = await page.evaluate(() => document.getElementById('scroller').scrollTop);
  check('auto-scroll berhenti saat user scroll ke atas', topAfter === topBefore, `${topBefore} -> ${topAfter}`);
  await page.click('#btnJump');
  await sleep(600);
  const atBottom = await page.evaluate(() => {
    const s = document.getElementById('scroller');
    return s.scrollHeight - s.scrollTop - s.clientHeight < 80;
  });
  check('tombol "baris baru" mengembalikan ke bawah', atBottom);

  // Panel rapat: glossary + briefing + profil
  check('panel rapat tersembunyi secara default', await page.locator('#meetingPanel').isHidden());
  await page.click('#btnMeeting');
  check('panel rapat bisa dibuka', await page.locator('#meetingPanel').isVisible());
  await page.fill('#txtGlossary', '請求書 = invoice\nLOGIQUE');
  await page.click('#btnProfileSave');
  await sleep(200);
  const gl = await page.evaluate(() => localStorage.getItem('lt.glossary'));
  check('glossary tersimpan tanpa profil', gl.includes('invoice') && gl.includes('LOGIQUE'), gl);

  await page.fill('#inpProfileName', 'Weekly Client X');
  await page.fill('#txtBriefing', 'Rapat proyek Hando. Peserta: Tanaka-san, Yamada-san.');
  await page.click('#btnProfileSave');
  await sleep(200);
  const prof = await page.evaluate(() => JSON.parse(localStorage.getItem('lt.meetings') || '{}'));
  check('profil rapat tersimpan', (prof.profiles || []).length === 1 && prof.profiles[0].name === 'Weekly Client X',
    JSON.stringify((prof.profiles || []).map((x) => x.name)));
  check('profil jadi aktif', prof.activeId === prof.profiles[0].id);
  check('briefing ikut tersimpan di profil', prof.profiles[0].briefing.includes('Tanaka-san'));
  await page.click('#btnMeeting');

  // Export .txt
  const [dlTxt] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.click('#btnTxt')]);
  const txtPath = await dlTxt.path();
  const txt = fs.readFileSync(txtPath, 'utf8');
  check('export .txt berisi transkrip + terjemahan', txt.includes('こんにちは') && txt.includes('TR:'), txt.split('\n')[0]);

  // Export .srt
  const [dlSrt] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.click('#btnSrt')]);
  const srt = fs.readFileSync(await dlSrt.path(), 'utf8');
  check('export .srt format timecode benar', /^1\r?\n00:00:00,000 --> 00:00:\d{2},\d{3}/.test(srt), srt.split('\n').slice(0, 2).join(' | '));

  // Stop
  await page.click('#btnToggle');
  await page.waitForFunction(() => document.getElementById('btnToggleLabel').textContent === 'Mulai', null, { timeout: 3000 });
  check('tombol Berhenti mengembalikan label ke Mulai', true);

  const rowCount = await page.evaluate(() => JSON.parse(localStorage.getItem('lt.transcript') || '[]').length);
  check('transkrip tersimpan di localStorage', rowCount >= 10, `${rowCount} baris`);
  const keyStored = await page.evaluate(() => localStorage.getItem('lt.apiKey'));
  check('API key hanya di localStorage', keyStored === '"FAKE-KEY-123"');

  // ---------- Skenario 2: refresh -> pulih ----------
  const storage = await ctx.storageState();
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('#rows .row', { timeout: 5000 });
  const restored = await page.locator('#rows .row').count();
  check('refresh: transkrip pulih', restored >= 10, `${restored} baris`);
  const restoredDst = (await page.textContent('#rows .row:first-child .cell-dst')).replace(/\u00a0/g, '').trim();
  check('refresh: terjemahan ikut pulih', restoredDst.startsWith('TR:'), restoredDst);

  // Clear (dua langkah)
  await page.click('#btnClear');
  check('Clear minta konfirmasi dulu', (await page.textContent('#btnClear')) === 'Yakin?');
  await page.click('#btnClear');
  await sleep(200);
  check('Clear mengosongkan transkrip', (await page.locator('#rows .row').count()) === 0);
  check('Clear menghapus localStorage', await page.evaluate(() => localStorage.getItem('lt.transcript') === null));
  await ctx.close();

  // ---------- Skenario 3: mic ditolak ----------
  ctx = await makeContext(browser);
  page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.click('#btnToggle');
  await sleep(200);
  await page.evaluate(() => window.__err('not-allowed'));
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('Mic ditolak'), null, { timeout: 4000 });
  check('izin mic ditolak -> status "✕ Mic ditolak"', true);
  check('izin mic ditolak -> banner penjelasan muncul', await page.locator('#banner').isVisible());
  const startsA = await page.evaluate(() => window.__stt.starts);
  await sleep(1500);
  const startsB = await page.evaluate(() => window.__stt.starts);
  check('izin mic ditolak -> tidak ada loop restart', startsA === startsB, `${startsA} vs ${startsB}`);
  await ctx.close();

  // ---------- Skenario 4: API key salah ----------
  ctx = await browser.newContext();
  await ctx.addInitScript(FAKE_STT);
  await ctx.route('**://generativelanguage.googleapis.com/**', (route) => route.fulfill({
    status: 400, contentType: 'application/json',
    body: JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }),
  }));
  page = await ctx.newPage();
  const errs4 = [];
  page.on('pageerror', (e) => errs4.push(String(e)));
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.fill('#inpKey', 'SALAH');
  await page.dispatchEvent('#inpKey', 'change');
  await page.waitForSelector('#banner:not([hidden])', { timeout: 6000 });
  const b = await page.textContent('#banner');
  check('API key salah -> banner jelas, app tidak crash', b.includes('API key') && errs4.length === 0, b.slice(0, 60));
  await ctx.close();

  // ---------- Skenario 5: koneksi mati ----------
  ctx = await makeContext(browser, { apiRoutes: false });
  await ctx.route('**://generativelanguage.googleapis.com/**', (route) => route.abort('internetdisconnected'));
  page = await ctx.newPage();
  const errs5 = [];
  page.on('pageerror', (e) => errs5.push(String(e)));
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.setItem('lt.apiKey', '"K"'));
  await page.reload({ waitUntil: 'networkidle' });
  await page.click('#btnToggle');
  await sleep(200);
  await page.evaluate(() => window.__emit('インターネットが切れています、これはテストです。', true));
  await page.waitForSelector('#rows .row', { timeout: 4000 });
  await sleep(2500);
  const cell = await page.textContent('#rows .row .cell-dst');
  check('internet putus -> baris tidak hilang, ditandai menunggu/gagal',
    cell.includes('⏳') || cell.includes('⚠'), cell);
  check('internet putus -> tidak crash', errs5.length === 0, errs5.join(' | '));
  await ctx.close();

  // ---------- Skenario 6: browser tanpa Web Speech API ----------
  ctx = await makeContext(browser, { stt: false });
  page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: 'networkidle' });
  check('browser tanpa STT -> banner peringatan tampil', await page.locator('#unsupported').isVisible());
  check('browser tanpa STT -> tombol Mulai dinonaktifkan', await page.locator('#btnToggle').isDisabled());
  check('browser tanpa STT -> status jelas', (await page.textContent('#status')).includes('Browser tidak didukung'));
  await ctx.close();

  await browser.close();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} lulus`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR', e); process.exit(2); });
