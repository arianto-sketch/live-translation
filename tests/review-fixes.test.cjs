// Regresi untuk sembilan temuan review kode.
const { chromium } = require('playwright-core');
const FAKE = `(() => {
  class F { constructor(){this.lang='';this._r=false;window.__i=this;}
    start(){if(this._r){const e=new Error('x');e.name='InvalidStateError';throw e;}this._r=true;setTimeout(()=>this.onstart&&this.onstart(),0);}
    stop(){if(!this._r)return;this._r=false;setTimeout(()=>this.onend&&this.onend(),0);} abort(){this.stop();} }
  window.webkitSpeechRecognition=F; window.SpeechRecognition=F;
  window.__emit=(t,f)=>{const r=[{0:{transcript:t,confidence:.9},isFinal:f,length:1}];r.length=1;window.__i.onresult({resultIndex:0,results:r});};
})();`;
const out=[]; const check=(n,ok,x='')=>{out.push(ok);console.log(`${ok?'PASS':'FAIL'}  ${n}${x?'  — '+x:''}`);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function boot(b, { handler, settings = {}, killAudio = false } = {}) {
  const ctx = await b.newContext();
  await ctx.addInitScript(FAKE);
  if (killAudio) await ctx.addInitScript(`delete window.AudioContext; delete window.webkitAudioContext;`);
  await ctx.addInitScript((st) => {
    localStorage.setItem('lt.apiKey', JSON.stringify('K'));
    localStorage.setItem('lt.resolvedModel', JSON.stringify('gemini-2.5-flash-lite'));
    localStorage.setItem('lt.settings', JSON.stringify({ source:'ja', target:'id', fontSize:18, segmentSilenceMs:800, ...st }));
  }, settings);
  const st = { bodies: [], sent: [] };
  await ctx.route('**://generativelanguage.googleapis.com/**', async (route) => {
    if (route.request().url().includes('/models?')) return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ models:[{ name:'models/gemini-2.5-flash-lite', supportedGenerationMethods:['generateContent'] }] }) });
    const body = JSON.parse(route.request().postData()||'{}');
    const m = body.contents[0].parts[0].text.match(/<<<\n([\s\S]*?)\n>>>/);
    st.bodies.push(body); st.sent.push(m ? m[1] : '');
    return handler(route, m ? m[1] : '', st);
  });
  const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(String(e)));
  await p.goto((process.env.BASE || 'http://localhost:8000'),{waitUntil:'networkidle'});
  return { ctx, p, st, errs };
}
const okReply = (text) => (route) => route.fulfill({ status:200, contentType:'application/json',
  body: JSON.stringify({ candidates:[{ content:{ parts:[{ text }] }, finishReason:'STOP' }] }) });

(async()=>{
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args:['--no-sandbox'] });

  // --- 1. Pemisah kata untuk bahasa latin ---
  let { ctx, p, st, errs } = await boot(b, { settings:{ source:'id', target:'en' }, handler:(r,src)=>okReply('TR')(r) });
  await p.click('#btnToggle'); await sleep(200);
  await p.evaluate(()=>window.__emit('halo semuanya', true));
  await sleep(150);
  await p.evaluate(()=>window.__emit('kita mulai rapatnya sekarang.', true));
  await p.waitForSelector('#rows .row', { timeout:5000 });
  const joined = (await p.textContent('#rows .row .cell-src')).replace(/^\d{2}:\d{2}:\d{2}\s*/, '').trim();
  check('sumber latin: potongan disambung pakai spasi', joined === 'halo semuanya kita mulai rapatnya sekarang.', joined);

  // Jepang tetap tanpa spasi
  await p.selectOption('#selSource','ja'); await sleep(400);
  await p.evaluate(()=>window.__emit('明日の会議は', true));
  await sleep(150);
  await p.evaluate(()=>window.__emit('何時からですか。', true));
  await p.waitForFunction(()=>document.querySelectorAll('#rows .row').length>=2,null,{timeout:5000});
  const jp = (await p.textContent('#rows .row:last-child .cell-src')).replace(/^\d{2}:\d{2}:\d{2}\s*/, '').trim();
  check('sumber Jepang: tetap disambung tanpa spasi', jp === '明日の会議は何時からですか。', jp);
  check('tanpa JS error', errs.length===0, errs.join(' | '));
  await ctx.close();

  // --- 2. Meter melapor walau gagal sebelum STT menyala ---
  ({ ctx, p, errs } = await boot(b, { killAudio:true, handler:(r)=>okReply('TR')(r) }));
  await p.click('#btnToggle');
  await p.waitForFunction(()=>(document.getElementById('levelText').textContent||'').includes('tidak tersedia'),null,{timeout:6000})
    .catch(()=>{});
  check('kegagalan sinkron tetap melapor, meter tidak hilang',
    (await p.textContent('#levelText')).includes('tidak tersedia'), await p.textContent('#levelText'));
  await ctx.close();

  // --- 3. Hasil basi tidak menimpa baris yang sudah dikoreksi ---
  // Request pertama sengaja lambat, supaya mendarat setelah koreksi.
  ({ ctx, p, st, errs } = await boot(b, { handler: async (route, src, s) => {
    if (s.sent.length === 1) { await new Promise(r=>setTimeout(r, 2500)); return okReply('LAMA:' + src)(route); }
    return okReply('BARU:' + src)(route);
  }}));
  await p.click('#btnToggle'); await sleep(200);
  await p.evaluate(()=>window.__emit('山田さんが担当します。', true));
  await p.waitForSelector('#rows .row', { timeout:5000 });
  await sleep(300);
  await p.dblclick('#rows .row .cell-src');
  await p.fill('#rows .row textarea', '田中さんが担当します。');
  await p.press('#rows .row textarea', 'Enter');
  await p.waitForFunction(()=>((document.querySelector('#rows .row .cell-dst')||{}).textContent||'').includes('BARU:'),null,{timeout:8000});
  await sleep(3000); // biarkan hasil lama mendarat
  const dst = (await p.textContent('#rows .row .cell-dst')).replace(/ /g,'').trim();
  check('hasil terjemahan basi tidak menimpa koreksi', dst.startsWith('BARU:') && dst.includes('田中'), dst);
  await ctx.close();

  // --- 4. Bersihkan membatalkan job yang sedang terbang ---
  ({ ctx, p, st, errs } = await boot(b, { handler: async (route, src, s) => {
    await new Promise(r=>setTimeout(r, 1200));
    return route.fulfill({ status:429, contentType:'application/json',
      body: JSON.stringify({ error:{ code:429, message:'Quota exceeded', details:[{ retryDelay:'5s' }] } }) });
  }}));
  await p.click('#btnToggle'); await sleep(200);
  await p.evaluate(()=>window.__emit('これは長めのテスト文章です。', true));
  await p.waitForSelector('#rows .row', { timeout:5000 });
  await sleep(300);
  await p.click('#btnClear'); await p.click('#btnClear');   // konfirmasi dua langkah
  await sleep(2500); // hasil 429 mendarat setelah transkrip dikosongkan
  const status = await p.textContent('#status');
  check('Bersihkan: tidak ada rate limit di atas transkrip kosong', !status.includes('Rate limit'), status);
  check('Bersihkan: transkrip tetap kosong', (await p.locator('#rows .row').count())===0);
  const sentAfter = st.sent.length;
  await sleep(1500);
  check('Bersihkan: job lama tidak diantre ulang', st.sent.length === sentAfter, `${st.sent.length - sentAfter} request baru`);
  check('tanpa JS error', errs.length===0, errs.join(' | '));
  await ctx.close();

  await b.close();
  const f=out.filter(x=>!x).length;
  console.log(`\n${out.length-f}/${out.length} lulus`);
  process.exit(f?1:0);
})().catch(e=>{console.error('HARNESS ERROR',e);process.exit(2);});
