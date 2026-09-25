// Uji meter level mic dengan perangkat audio palsu Chromium.
const { chromium } = require('playwright-core');
const SP = `${__dirname}/fixtures`;
const FAKE = `(() => {
  class F { constructor(){this._r=false;window.__i=this;} start(){if(this._r){const e=new Error('x');e.name='InvalidStateError';throw e;}this._r=true;setTimeout(()=>this.onstart&&this.onstart(),0);} stop(){if(!this._r)return;this._r=false;setTimeout(()=>this.onend&&this.onend(),0);} abort(){this.stop();} }
  window.webkitSpeechRecognition=F; window.SpeechRecognition=F;
  window.__emit=(t,f)=>{const r=[{0:{transcript:t,confidence:.9},isFinal:f,length:1}];r.length=1;window.__i.onresult({resultIndex:0,results:r});};
  window.__err=(code)=>{window.__i.onerror({error:code});};
})();`;
const out=[]; const check=(n,ok,x='')=>{out.push(ok);console.log(`${ok?'PASS':'FAIL'}  ${n}${x?'  — '+x:''}`);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function run(label, wav, expect) {
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
           `--use-file-for-fake-audio-capture=${wav}`],
  });
  const ctx = await b.newContext({ permissions: ['microphone'] });
  await ctx.addInitScript(FAKE);
  const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(String(e)));
  await p.goto((process.env.BASE || 'http://localhost:8000'), { waitUntil:'networkidle' });

  check(`${label}: meter tersembunyi sebelum Mulai`, await p.locator('#levelWrap').isHidden());
  await p.click('#btnToggle');
  await p.waitForSelector('#levelWrap:not([hidden])', { timeout: 8000 }).catch(()=>{});
  const visible = await p.locator('#levelWrap').isVisible();
  check(`${label}: meter muncul saat mendengarkan`, visible);
  if (!visible) { await b.close(); return; }

  await sleep(1500);
  const text = (await p.textContent('#levelText')).trim();
  const width = await p.evaluate(()=>document.getElementById('levelFill').style.width);
  check(`${label}: label level = "${expect.label}"`, text === expect.label, `${text} (bar ${width})`);

  // Peringatan muncul / tidak muncul sesuai level
  const waitMs = expect.warn === 'silent' ? 10000 : expect.warn === 'weak' ? 17000 : 12000;
  await sleep(waitMs);
  const bannerVisible = await p.locator('#banner').isVisible();
  const banner = bannerVisible ? (await p.textContent('#banner')).trim() : '';
  if (expect.warn) {
    check(`${label}: peringatan "${expect.warn}" muncul`, bannerVisible && banner.includes(expect.needle), banner.slice(0,70));
  } else {
    check(`${label}: tidak ada peringatan palsu`, !bannerVisible, banner.slice(0,70));
  }

  // Berhenti -> meter hilang, mic dilepas
  await p.click('#btnToggle');
  await sleep(500);
  check(`${label}: meter hilang setelah Berhenti`, await p.locator('#levelWrap').isHidden());
  check(`${label}: tanpa JS error`, errs.length===0, errs.join(' | '));
  await b.close();
}

// Peringatan level tidak boleh menimpa error penting seperti izin mic ditolak.
async function runDeniedGuard() {
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
           `--use-file-for-fake-audio-capture=${__dirname}/fixtures/silent.wav`],
  });
  const ctx = await b.newContext({ permissions: ['microphone'] });
  await ctx.addInitScript(FAKE);
  const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(String(e)));
  await p.goto((process.env.BASE || 'http://localhost:8000'), { waitUntil:'networkidle' });
  await p.click('#btnToggle');
  await sleep(600);
  await p.evaluate(()=>window.__err('not-allowed'));
  await sleep(11000); // lewat ambang peringatan "mic senyap"
  const banner = (await p.textContent('#banner')).trim();
  check('izin ditolak: banner tetap soal izin, tidak ditimpa peringatan level',
    banner.includes('Akses mikrofon ditolak'), banner.slice(0,70));
  check('izin ditolak: meter disembunyikan', await p.locator('#levelWrap').isHidden());
  check('izin ditolak: tanpa JS error', errs.length===0, errs.join(' | '));
  await b.close();
}

(async()=>{
  await run('suara normal', `${__dirname}/fixtures/loud.wav`, { label:'mic OK', warn:null });
  await run('suara lemah',  `${__dirname}/fixtures/weak.wav`, { label:'suara lemah', warn:'weak', needle:'terlalu lemah' });
  await run('mic senyap',   `${__dirname}/fixtures/silent.wav`, { label:'mic senyap', warn:'silent', needle:'tidak menangkap suara' });
  await runDeniedGuard();
  const f=out.filter(x=>!x).length;
  console.log(`\n${out.length-f}/${out.length} lulus`);
  process.exit(f?1:0);
})().catch(e=>{console.error('HARNESS ERROR',e);process.exit(2);});
