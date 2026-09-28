const { chromium } = require('playwright-core');
const BASE = process.env.BASE || 'http://localhost:8000';
const out=[]; const check=(n,ok,x='')=>{out.push(ok);console.log(`${ok?'PASS':'FAIL'}  ${n}${x?'  — '+x:''}`);};
(async()=>{
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args:['--no-sandbox'] });
  const ctx = await b.newContext();
  // Host uji dibuat BISA dijangkau. Tanpa ini, kegagalan jaringan lingkungan uji
  // terbaca seolah CSP yang memblokir — pemeriksaannya jadi lulus di kode yang
  // sama sekali tidak punya CSP.
  await ctx.route('https://example.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' }));
  await ctx.route('https://cdn.jsdelivr.net/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.__cdn = true;' }));
  const p = await ctx.newPage();
  const violations = [];
  p.on('console', m => { if (/Content Security Policy/i.test(m.text())) violations.push(m.text()); });
  await p.goto(BASE, { waitUntil:'networkidle' });

  // Dicatat SEBELUM probe di bawah, kalau tidak pelanggaran yang sengaja dipicu
  // ikut terhitung dan pemeriksaan ini jadi selalu gagal.
  const violationsOnLoad = violations.length;

  check('halaman normal tidak melanggar CSP-nya sendiri', violationsOnLoad === 0,
    violations.slice(0,2).join(' | '));

  check('CSP terpasang dan terbaca browser',
    Boolean(await p.$('meta[http-equiv="Content-Security-Policy"]')));

  // connect-src harus memblokir host selain Gemini
  const blocked = await p.evaluate(async () => {
    try { await fetch('https://example.com/probe'); return 'LOLOS'; }
    catch (e) { return 'DIBLOKIR'; }
  });
  check('connect-src memblokir host selain Gemini', blocked === 'DIBLOKIR', blocked);

  // script inline harus ditolak
  const inlineRan = await p.evaluate(() => new Promise((res) => {
    const s = document.createElement('script');
    s.textContent = 'window.__pwned = true;';
    document.head.appendChild(s);
    setTimeout(() => res(Boolean(window.__pwned)), 100);
  }));
  check('script inline ditolak CSP', inlineRan === false, String(inlineRan));

  // script dari CDN harus ditolak
  const cdnRan = await p.evaluate(() => new Promise((res) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/lodash@4/lodash.min.js';
    s.onload = () => res('DIMUAT'); s.onerror = () => res('DIBLOKIR');
    document.head.appendChild(s);
    setTimeout(() => res('TIMEOUT'), 3000);
  }));
  check('script dari CDN ditolak CSP', cdnRan === 'DIBLOKIR', cdnRan);

  await b.close();
  const f=out.filter(x=>!x).length;
  console.log(`\n${out.length-f}/${out.length} lulus`);
  process.exit(f?1:0);
})().catch(e=>{console.error('HARNESS ERROR',e);process.exit(2);});
