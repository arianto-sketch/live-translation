// Uji koreksi transkrip + antrean paralel dengan rem global saat rate limit.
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

async function boot(b, handler) {
  const ctx = await b.newContext();
  await ctx.addInitScript(FAKE);
  await ctx.addInitScript(() => {
    localStorage.setItem('lt.apiKey', JSON.stringify('K'));
    localStorage.setItem('lt.resolvedModel', JSON.stringify('gemini-2.5-flash-lite'));
  });
  const state = { inFlight: 0, maxInFlight: 0, bodies: [], rate: 0 };
  await ctx.route('**://generativelanguage.googleapis.com/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/models?')) return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ models:[{ name:'models/gemini-2.5-flash-lite', supportedGenerationMethods:['generateContent'] }] }) });
    const body = JSON.parse(route.request().postData()||'{}');
    state.bodies.push(body);
    state.inFlight += 1;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    const done = (r) => { state.inFlight -= 1; return r; };
    await new Promise(r => setTimeout(r, 400)); // request lambat, supaya tumpang tindih terlihat
    const res = await handler(body, state, route);
    return done(res);
  });
  const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(String(e)));
  await p.goto((process.env.BASE || 'http://localhost:8000'),{waitUntil:'networkidle'});
  await p.waitForFunction(()=>document.getElementById('meta').textContent.includes('model:'),null,{timeout:8000});
  return { ctx, p, state, errs };
}

const ok = (text) => (route) => route.fulfill({ status:200, contentType:'application/json',
  body: JSON.stringify({ candidates:[{ content:{ parts:[{ text }] }, finishReason:'STOP' }] }) });

(async()=>{
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args:['--no-sandbox'] });

  // ---------- Antrean paralel ----------
  let { ctx, p, state, errs } = await boot(b, (body, st, route) => {
    const m = body.contents[0].parts[0].text.match(/<<<\n([\s\S]*?)\n>>>/);
    return ok('TR:' + (m ? m[1] : '?'))(route);
  });
  await p.click('#btnToggle'); await sleep(200);
  for (let i = 0; i < 6; i += 1) {
    await p.evaluate((n)=>window.__emit(`これは${n}番目のテスト文章です。`, true), i);
    await sleep(60);
  }
  await p.waitForFunction(()=>[...document.querySelectorAll('#rows .row .cell-dst')].every(c=>c.textContent.includes('TR:')),null,{timeout:20000});
  check('6 baris semuanya diterjemahkan', (await p.locator('#rows .row').count())===6);
  check('request berjalan bersamaan (bukan serial lagi)', state.maxInFlight >= 2, `maks ${state.maxInFlight} bersamaan`);
  check('tidak melebihi batas MAX_CONCURRENT', state.maxInFlight <= 2, `maks ${state.maxInFlight}`);
  check('tanpa JS error', errs.length===0, errs.join(' | '));
  await ctx.close();

  // ---------- Rate limit mengerem SEMUA jalur ----------
  ({ ctx, p, state, errs } = await boot(b, (body, st, route) => {
    st.rate += 1;
    if (st.rate <= 2) {
      return route.fulfill({ status:429, contentType:'application/json',
        body: JSON.stringify({ error:{ code:429, message:'Quota exceeded', details:[{ retryDelay:'2s' }] } }) });
    }
    const m = body.contents[0].parts[0].text.match(/<<<\n([\s\S]*?)\n>>>/);
    return ok('TR:' + (m ? m[1] : '?'))(route);
  }));
  await p.click('#btnToggle'); await sleep(200);
  for (let i = 0; i < 4; i += 1) {
    await p.evaluate((n)=>window.__emit(`レートリミットのテスト文章その${n}です。`, true), i);
    await sleep(60);
  }
  await p.waitForFunction(()=>document.getElementById('status').textContent.includes('Rate limit'),null,{timeout:10000});
  check('status menunjukkan rate limit', true);
  // Rem berlaku untuk pengiriman BARU: selama jeda 2 detik, tidak boleh ada
  // request tambahan yang berangkat di jalur mana pun.
  await sleep(600); // biarkan request yang sudah terbang selesai
  const sentAtPause = state.bodies.length;
  await sleep(900); // masih di dalam retryDelay 2 dtk
  check('rem berlaku global: tidak ada request baru selama jeda',
    state.bodies.length === sentAtPause, `${state.bodies.length - sentAtPause} request baru saat jeda`);
  await p.waitForFunction(()=>[...document.querySelectorAll('#rows .row .cell-dst')].every(c=>c.textContent.includes('TR:')),null,{timeout:30000});
  check('semua baris tetap selesai setelah rem dilepas', (await p.locator('#rows .row').count())===4);
  check('tidak ada teks yang hilang', errs.length===0, errs.join(' | '));
  await ctx.close();

  // ---------- Koreksi transkrip ----------
  ({ ctx, p, state, errs } = await boot(b, (body, st, route) => {
    const m = body.contents[0].parts[0].text.match(/<<<\n([\s\S]*?)\n>>>/);
    return ok('TR:' + (m ? m[1] : '?'))(route);
  }));
  await p.click('#btnToggle'); await sleep(200);
  await p.evaluate(()=>window.__emit('山田さんが担当します。', true));
  await p.waitForFunction(()=>(document.querySelector('#rows .row .cell-dst')||{}).textContent?.includes('TR:'),null,{timeout:10000});
  check('sel sumber memberi tahu cara mengoreksi', (await p.getAttribute('#rows .row .cell-src','title')).includes('Klik dua kali'));

  await p.dblclick('#rows .row .cell-src');
  check('klik dua kali membuka editor', await p.locator('#rows .row textarea').count() === 1);
  const before = state.bodies.length;
  await p.fill('#rows .row textarea', '田中さんが担当します。');
  await p.press('#rows .row textarea', 'Enter');
  await p.waitForFunction(()=>(document.querySelector('#rows .row .cell-dst')||{}).textContent?.includes('田中'),null,{timeout:10000});
  check('teks sumber tersimpan', (await p.textContent('#rows .row .cell-src')).includes('田中さん'));
  check('baris diterjemahkan ulang setelah dikoreksi', state.bodies.length === before + 1, `${state.bodies.length - before} request baru`);
  check('baris ditandai sudah diperbaiki', (await p.textContent('#rows .row .ts')).includes('diperbaiki'));

  // Escape membatalkan
  await p.dblclick('#rows .row .cell-src');
  await p.fill('#rows .row textarea', 'BATAL');
  await p.press('#rows .row textarea', 'Escape');
  await sleep(300);
  check('Escape membatalkan tanpa mengubah', (await p.textContent('#rows .row .cell-src')).includes('田中さん'));

  // Bertahan setelah refresh
  await p.reload({waitUntil:'networkidle'});
  check('koreksi bertahan setelah refresh', (await p.textContent('#rows .row .cell-src')).includes('田中さん'));
  check('koreksi tanpa JS error', errs.length===0, errs.join(' | '));
  await ctx.close();

  await b.close();
  const f=out.filter(x=>!x).length;
  console.log(`\n${out.length-f}/${out.length} lulus`);
  process.exit(f?1:0);
})().catch(e=>{console.error('HARNESS ERROR',e);process.exit(2);});
