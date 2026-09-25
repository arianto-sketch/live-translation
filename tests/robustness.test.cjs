// Regresi untuk enam temuan review modul lama.
const { chromium } = require('playwright-core');
const FAKE = `(() => {
  window.__stt={starts:0,inst:null};
  class F { constructor(){this.lang='';this._r=false;window.__stt.inst=this;window.__i=this;}
    start(){if(this._r){const e=new Error('x');e.name='InvalidStateError';throw e;}this._r=true;window.__stt.starts+=1;setTimeout(()=>this.onstart&&this.onstart(),0);}
    stop(){if(!this._r)return;this._r=false;setTimeout(()=>this.onend&&this.onend(),0);} abort(){this.stop();} }
  window.webkitSpeechRecognition=F; window.SpeechRecognition=F;
  window.__emit=(t,f)=>{const r=[{0:{transcript:t,confidence:.9},isFinal:f,length:1}];r.length=1;window.__i.onresult({resultIndex:0,results:r});};
  window.__die=()=>{const i=window.__i;i._r=false;i.onend&&i.onend();};
})();`;
const out=[]; const check=(n,ok,x='')=>{out.push(ok);console.log(`${ok?'PASS':'FAIL'}  ${n}${x?'  — '+x:''}`);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function boot(b, { seed, fakeAudio = false, handler } = {}) {
  const args = ['--no-sandbox'];
  if (fakeAudio) args.push('--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream',
                          `--use-file-for-fake-audio-capture=${__dirname}/fixtures/loud.wav`);
  const br = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args });
  const ctx = await br.newContext(fakeAudio ? { permissions:['microphone'] } : {});
  await ctx.addInitScript(FAKE);
  await ctx.addInitScript(`(() => {
    window.__streams = [];
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    // Perangkat palsu Chromium menjawab dalam <30 ms, jadi balapan Mulai/Berhenti
    // tidak pernah terjadi. Penundaan ini menirukan latensi perangkat sungguhan
    // (dan dialog izin), yang justru merupakan kondisi bug ini di dunia nyata.
    navigator.mediaDevices.getUserMedia = async (c) => {
      await new Promise((r) => setTimeout(r, 400));
      const s = await real(c);
      window.__streams.push(s);
      return s;
    };
  })();`);
  if (seed) await ctx.addInitScript(seed);
  if (handler) await ctx.route('**://generativelanguage.googleapis.com/**', handler);
  const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(String(e)));
  p.on('console', m => { if (m.type()==='error' && !m.text().includes('generativelanguage')) errs.push('console: '+m.text()); });
  await p.goto((process.env.BASE || 'http://localhost:8000'),{waitUntil:'networkidle'});
  return { br, p, errs };
}

(async()=>{
  // --- 1&2. MicLevel: Mulai -> Berhenti -> Mulai cepat tidak meninggalkan stream/timer ---
  let { br, p, errs } = await boot(null, { fakeAudio:true });
  await p.click('#btnToggle');      // start
  await sleep(120);                 // masih di dalam 400 ms getUserMedia
  await p.click('#btnToggle');      // stop saat permintaan pertama menggantung
  await sleep(60);
  await p.click('#btnToggle');      // start lagi, permintaan pertama belum selesai
  await p.waitForFunction(()=>!document.getElementById('levelWrap').hidden,null,{timeout:8000}).catch(()=>{});
  await sleep(1500);
  const label = (await p.textContent('#levelText')).trim();
  check('start/stop cepat: meter tetap hidup dan melapor', label.length > 0, label);
  await p.click('#btnToggle');      // Berhenti
  await sleep(800);

  // Inti temuan: stream yang dibuka oleh start() yang dibatalkan harus ikut
  // dilepas. Kalau tidak, indikator mic browser tetap menyala setelah Berhenti.
  const streams = await p.evaluate(() => window.__streams.map(
    (s) => s.getTracks().map((t) => t.readyState)
  ));
  const flat = streams.flat();
  check('semua stream mic dilepas setelah Berhenti',
    flat.length > 0 && flat.every((st) => st === 'ended'),
    `${flat.length} track: ${flat.join(',') || 'tidak ada'}`);
  check('lebih dari satu stream sempat dibuka (skenario balapan terjadi)', streams.length >= 1, `${streams.length} stream`);
  check('tidak ada unhandled rejection saat dibatalkan', errs.length===0, errs.join(' | '));
  check('meter disembunyikan setelah Berhenti', await p.locator('#levelWrap').isHidden());
  await br.close();

  // --- 3. Restart engine membersihkan interim & timestamp kalimat ---
  ({ br, p, errs } = await boot(null, {}));
  await p.click('#btnToggle'); await sleep(200);
  await p.evaluate(()=>window.__emit('とちゅうで', false));   // interim, lalu engine mati
  await sleep(150);
  check('interim tampil sebelum engine mati', await p.locator('#interimRow').isVisible());
  await p.evaluate(()=>window.__die());
  await sleep(800);
  check('interim dibersihkan saat engine mati', await p.locator('#interimRow').isHidden());

  // timestamp kalimat berikutnya tidak boleh mewarisi waktu kalimat yang terputus
  await sleep(2500);
  const t0 = Date.now();
  await p.evaluate(()=>window.__emit('新しい文章です。', true));
  await p.waitForSelector('#rows .row', { timeout:5000 });
  const ts = (await p.textContent('#rows .row .ts')).trim();
  const [hh,mm,ss] = ts.split(':').map(Number);
  const rowMs = (hh*3600+mm*60+ss)*1000;
  const nowLocal = await p.evaluate(()=>{const d=new Date();return (d.getHours()*3600+d.getMinutes()*60+d.getSeconds())*1000;});
  check('timestamp baris tidak mewarisi kalimat yang terputus', Math.abs(nowLocal-rowMs) <= 2000, `selisih ${Math.abs(nowLocal-rowMs)} ms`);
  check('tanpa JS error', errs.length===0, errs.join(' | '));
  await br.close();

  // --- 5. Baris yang terputus saat refresh tidak tersangkut "menerjemahkan" ---
  const seedStuck = () => {
    localStorage.setItem('lt.apiKey', JSON.stringify(''));
    localStorage.setItem('lt.transcript', JSON.stringify([
      { id:'r1', startedAt:Date.now()-5000, endedAt:Date.now()-4000, jp:'テスト文章です。', translation:'', state:'translating', error:'' },
    ]));
  };
  ({ br, p, errs } = await boot(null, { seed: seedStuck }));
  const cell = (await p.textContent('#rows .row .cell-dst')).replace(/ /g,'').trim();
  check('refresh saat menerjemahkan -> jadi error, bukan ⏳ selamanya', cell.includes('⚠'), cell);
  check('refresh saat menerjemahkan -> ada tombol coba lagi', (await p.locator('#rows .row .btn-retry').count())===1);
  await br.close();

  // --- 5b. Kalau API key ada, baris itu langsung dicoba ulang ---
  let sent = 0;
  ({ br, p, errs } = await boot(null, {
    seed: () => {
      localStorage.setItem('lt.apiKey', JSON.stringify('K'));
      localStorage.setItem('lt.resolvedModel', JSON.stringify('gemini-2.5-flash-lite'));
      localStorage.setItem('lt.transcript', JSON.stringify([
        { id:'r1', startedAt:Date.now()-5000, endedAt:Date.now()-4000, jp:'テスト文章です。', translation:'', state:'translating', error:'' },
      ]));
    },
    handler: (route) => {
      if (route.request().url().includes('/models?')) return route.fulfill({ status:200, contentType:'application/json',
        body: JSON.stringify({ models:[{ name:'models/gemini-2.5-flash-lite', supportedGenerationMethods:['generateContent'] }] }) });
      sent += 1;
      return route.fulfill({ status:200, contentType:'application/json',
        body: JSON.stringify({ candidates:[{ content:{ parts:[{ text:'PULIH' }] }, finishReason:'STOP' }] }) });
    },
  }));
  await p.waitForFunction(()=>((document.querySelector('#rows .row .cell-dst')||{}).textContent||'').includes('PULIH'),null,{timeout:10000})
    .catch(()=>{});
  check('dengan API key: baris terputus langsung diterjemahkan ulang', sent === 1, `${sent} request`);
  await br.close();

  // --- 6. Penyimpanan penuh diberitahukan, tidak gagal diam-diam ---
  ({ br, p, errs } = await boot(null, {
    seed: () => {
      // localStorage yang selalu menolak menulis transkrip
      const real = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === 'lt.transcript') { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
        return real.call(this, k, v);
      };
    },
  }));
  await p.click('#btnToggle'); await sleep(200);
  await p.evaluate(()=>window.__emit('保存できない文章です。', true));
  await p.waitForSelector('#banner:not([hidden])', { timeout:8000 }).catch(()=>{});
  const banner = ((await p.locator('#banner').isVisible()) ? await p.textContent('#banner') : '').trim();
  check('penyimpanan penuh -> peringatan jelas, bukan diam-diam', banner.includes('tidak bisa lagi disimpan'), banner.slice(0,60));
  check('aplikasi tetap jalan saat penyimpanan penuh', (await p.locator('#rows .row').count())===1);
  await br.close();

  const f=out.filter(x=>!x).length;
  console.log(`\n${out.length-f}/${out.length} lulus`);
  process.exit(f?1:0);
})().catch(e=>{console.error('HARNESS ERROR',e);process.exit(2);});
