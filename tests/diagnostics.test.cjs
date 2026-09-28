// Diagnosa sistem: setiap pemeriksaan melaporkan status yang benar untuk
// keadaan yang benar, dan hasil yang disalin tidak pernah memuat API key.
const { chromium } = require('playwright-core');
const BASE = process.env.BASE || 'http://localhost:8000';
const FIX = `${__dirname}/fixtures`;
const FAKE = `(() => {
  class F { constructor(){this.lang='';this._r=false;window.__i=this;}
    start(){if(this._r){const e=new Error('x');e.name='InvalidStateError';throw e;}this._r=true;setTimeout(()=>this.onstart&&this.onstart(),0);}
    stop(){if(!this._r)return;this._r=false;setTimeout(()=>this.onend&&this.onend(),0);} abort(){this.stop();} }
  window.webkitSpeechRecognition=F; window.SpeechRecognition=F;
})();`;
const out=[]; const check=(n,ok,x='')=>{out.push(ok);console.log(`${ok?'PASS':'FAIL'}  ${n}${x?'  — '+x:''}`);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function boot({ wav = 'loud', key = 'RAHASIA-123', gemini = 'ok' } = {}) {
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: ['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream',
           `--use-file-for-fake-audio-capture=${FIX}/${wav}.wav`],
  });
  const ctx = await b.newContext({ permissions:['microphone', 'clipboard-read', 'clipboard-write'] });
  await ctx.addInitScript(FAKE);
  await ctx.addInitScript((k) => {
    if (k) localStorage.setItem('lt.apiKey', JSON.stringify(k));
    localStorage.setItem('lt.resolvedModel', JSON.stringify('gemini-2.5-flash-lite'));
  }, key);
  await ctx.route('**://generativelanguage.googleapis.com/**', (route) => {
    if (gemini === 'bad') return route.fulfill({ status:400, contentType:'application/json',
      body: JSON.stringify({ error:{ code:400, message:'API key not valid. Please pass a valid API key.' } }) });
    return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ models:[{ name:'models/gemini-2.5-flash-lite', supportedGenerationMethods:['generateContent'] }] }) });
  });
  const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(String(e)));
  await p.goto(BASE,{waitUntil:'networkidle'});
  return { b, p, errs };
}

async function run(p) {
  // Tombol Diagnosa membuka/menutup panel — buka hanya kalau masih tertutup.
  if (await p.locator('#diagPanel').isHidden()) await p.click('#btnDiag');
  await p.click('#btnDiagRun');
  await p.waitForFunction(() => !document.getElementById('btnDiagRun').disabled
    && document.querySelectorAll('#diagList li').length === 9, null, { timeout: 30000 });
  return p.$$eval('#diagList li', (lis) => lis.map((li) => ({
    status: li.className.replace('diag-', ''),
    name: li.querySelector('.diag-name').textContent,
    detail: li.querySelector('.diag-detail').textContent,
  })));
}
const by = (rs, name) => rs.find((r) => r.name === name) || { status: 'hilang', detail: '' };

(async () => {
  // --- Keadaan sehat ---
  let { b, p, errs } = await boot();
  check('panel diagnosa tersembunyi sebelum diminta', await p.locator('#diagPanel').isHidden());
  let rs = await run(p);
  check('sembilan pemeriksaan dijalankan', rs.length === 9, String(rs.length));
  check('versi aplikasi ditampilkan', by(rs,'Versi aplikasi').status === 'ok' && /\d{4}\.\d{2}\.\d{2}/.test(by(rs,'Versi aplikasi').detail));
  check('konteks aman terdeteksi', by(rs,'Konteks aman').status === 'ok');
  check('browser dikenali sebagai Chrome desktop', by(rs,'Browser').status === 'ok', by(rs,'Browser').detail);
  check('izin mikrofon terbaca diizinkan', by(rs,'Izin mikrofon').status === 'ok', by(rs,'Izin mikrofon').detail);
  check('mic dengan suara normal -> level baik', by(rs,'Mikrofon & level suara').status === 'ok', by(rs,'Mikrofon & level suara').detail);
  check('engine pengenalan suara benar-benar dinyalakan', by(rs,'Engine pengenalan suara').status === 'ok', by(rs,'Engine pengenalan suara').detail);
  check('penyimpanan bisa ditulis', by(rs,'Penyimpanan browser').status === 'ok');
  check('Gemini terhubung dan menyebut modelnya', by(rs,'Koneksi Gemini').status === 'ok' && by(rs,'Koneksi Gemini').detail.includes('gemini-'), by(rs,'Koneksi Gemini').detail);
  check('CSP bersih saat normal', by(rs,'Content Security Policy').status === 'ok');
  check('versi juga tampil di status bar', (await p.textContent('#meta')).includes('v2026.'), await p.textContent('#meta'));

  // Laporan yang disalin tidak boleh membawa API key
  await p.click('#btnDiagCopy'); await sleep(300);
  const clip = await p.evaluate(() => navigator.clipboard.readText());
  check('laporan tersalin berisi semua pemeriksaan', clip.split('\n').filter((l) => /^[✓⚠✕–] /.test(l)).length === 9);
  check('laporan tersalin TIDAK memuat API key', !clip.includes('RAHASIA-123'));

  // Pelanggaran CSP yang terjadi kemudian ikut tertangkap
  await p.evaluate(() => fetch('https://example.com/x').catch(() => {}));
  await sleep(300);
  rs = await run(p);
  check('pelanggaran CSP tertangkap dan dilaporkan', by(rs,'Content Security Policy').status === 'warn' && by(rs,'Content Security Policy').detail.includes('example.com'), by(rs,'Content Security Policy').detail.slice(0,60));
  check('tanpa JS error', errs.length === 0, errs.join(' | '));

  // Saat sedang mendengarkan: mic dilewati, engine dilaporkan berjalan
  await p.click('#btnToggle'); await sleep(400);
  rs = await run(p);
  check('sedang mendengarkan -> pengukuran mic dilewati, bukan bentrok', by(rs,'Mikrofon & level suara').status === 'skip', by(rs,'Mikrofon & level suara').detail);
  check('sedang mendengarkan -> engine dilaporkan berjalan', by(rs,'Engine pengenalan suara').status === 'ok');
  await b.close();

  // --- Mic senyap & lemah ---
  ({ b, p } = await boot({ wav: 'silent' }));
  rs = await run(p);
  check('mic senyap -> gagal dengan penjelasan', by(rs,'Mikrofon & level suara').status === 'fail' && /tidak ada sinyal/.test(by(rs,'Mikrofon & level suara').detail), by(rs,'Mikrofon & level suara').detail);
  await b.close();
  ({ b, p } = await boot({ wav: 'weak' }));
  rs = await run(p);
  check('mic lemah -> peringatan', by(rs,'Mikrofon & level suara').status === 'warn', by(rs,'Mikrofon & level suara').detail);
  await b.close();

  // --- API key: kosong & ditolak ---
  ({ b, p } = await boot({ key: '' }));
  rs = await run(p);
  check('tanpa API key -> peringatan, bukan gagal', by(rs,'Koneksi Gemini').status === 'warn');
  await b.close();
  ({ b, p, errs } = await boot({ gemini: 'bad' }));
  rs = await run(p);
  check('API key ditolak -> gagal, pemeriksaan lain tetap jalan', by(rs,'Koneksi Gemini').status === 'fail' && rs.length === 9, by(rs,'Koneksi Gemini').detail);
  check('key ditolak dilaporkan sebagai jawaban, bukan kerusakan pemeriksaan', !by(rs,'Koneksi Gemini').detail.includes('pemeriksaan error'), by(rs,'Koneksi Gemini').detail);
  check('kegagalan satu pemeriksaan tidak melempar error', errs.length === 0, errs.join(' | '));
  await b.close();

  const f = out.filter((x) => !x).length;
  console.log(`\n${out.length - f}/${out.length} lulus`);
  process.exit(f ? 1 : 0);
})().catch((e) => { console.error('HARNESS ERROR', e); process.exit(2); });
