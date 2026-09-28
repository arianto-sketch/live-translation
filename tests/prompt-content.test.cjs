// Memverifikasi isi prompt yang benar-benar dikirim ke Gemini:
// briefing rapat, glossary, dan konteks kalimat sebelumnya beserta terjemahannya.
const { chromium } = require('playwright-core');
const FAKE = `(() => {
  class F { constructor(){this._r=false;window.__i=this;} start(){if(this._r){const e=new Error('x');e.name='InvalidStateError';throw e;}this._r=true;setTimeout(()=>this.onstart&&this.onstart(),0);} stop(){if(!this._r)return;this._r=false;setTimeout(()=>this.onend&&this.onend(),0);} abort(){this.stop();} }
  window.webkitSpeechRecognition=F; window.SpeechRecognition=F;
  window.__emit=(t,f)=>{const r=[{0:{transcript:t,confidence:.9},isFinal:f,length:1}];r.length=1;window.__i.onresult({resultIndex:0,results:r});};
})();`;
const out=[]; const check=(n,ok,x='')=>{out.push(ok);console.log(`${ok?'PASS':'FAIL'}  ${n}${x?'  — '+x:''}`);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

(async()=>{
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args:['--no-sandbox'] });
  const ctx = await b.newContext();
  await ctx.addInitScript(FAKE);
  const bodies = [];
  const authHeaders = [];
  const urls = [];
  await ctx.route('**://generativelanguage.googleapis.com/**', async (route) => {
    const url = route.request().url();
    urls.push(url);
    authHeaders.push(route.request().headers());
    if (url.includes('/models?')) return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ models:[{ name:'models/gemini-2.5-flash-lite', supportedGenerationMethods:['generateContent'] }] }) });
    const body = JSON.parse(route.request().postData()||'{}');
    bodies.push(body);
    const sent = body.contents[0].parts[0].text;
    const m = sent.match(/<<<\n([\s\S]*?)\n>>>/);
    return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ candidates:[{ content:{ parts:[{ text:'[ID]'+(m?m[1]:'?') }] }, finishReason:'STOP' }] }) });
  });
  const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(String(e)));
  await p.goto((process.env.BASE || 'http://localhost:8000'),{waitUntil:'networkidle'});

  await p.fill('#inpKey','K'); await p.dispatchEvent('#inpKey','change');
  await p.waitForFunction(()=>document.getElementById('meta').textContent.includes('model:'),null,{timeout:5000});

  // Buat profil rapat
  await p.click('#btnMeeting');
  await p.fill('#inpProfileName','Weekly Client Sakura');
  await p.fill('#txtBriefing','Rapat migrasi database proyek Hando dengan PT Sakura. Peserta: Tanaka-san (CTO), Yamada-san (PM).');
  await p.fill('#txtGlossary','Hando\n請求書 = invoice');
  await p.click('#btnProfileSave');
  await sleep(300);
  await p.click('#btnMeeting');

  await p.click('#btnToggle'); await sleep(200);
  await p.evaluate(()=>window.__emit('来週までに請求書を送ってください。',true));
  await p.waitForFunction(()=>((document.querySelector('#rows .row .cell-dst')||{}).textContent||'').includes('[ID]'),null,{timeout:8000});
  await p.evaluate(()=>window.__emit('Handoの移行スケジュールを確認します。',true));
  await p.waitForFunction(()=>document.querySelectorAll('#rows .row').length===2,null,{timeout:6000});
  await sleep(1500);

  check('dua request terkirim', bodies.length===2, String(bodies.length));
  check('API key dikirim lewat header, bukan query string',
    authHeaders.every((h) => h['x-goog-api-key'] === 'K') && urls.every((u) => !u.includes('key=')),
    urls[0] ? urls[0].split('?')[1] || '(tanpa query)' : '');
  const sys = bodies[1].systemInstruction.parts[0].text;
  const user = bodies[1].contents[0].parts[0].text;

  check('briefing rapat masuk ke system prompt', sys.includes('Tanaka-san') && sys.includes('PT Sakura'));
  check('briefing ditandai sebagai konteks, bukan bahan terjemahan', /JANGAN diterjemahkan/i.test(sys));
  check('glossary "biarkan apa adanya" masuk', sys.includes('"Hando" biarkan apa adanya'));
  check('glossary padanan wajib masuk', sys.includes('"請求書" selalu diterjemahkan menjadi "invoice"'));
  check('bahasa target ada di system prompt', sys.includes('Bahasa Indonesia'));

  check('kalimat sebelumnya jadi konteks', user.includes('来週までに請求書を送ってください。'));
  check('terjemahan sebelumnya ikut sebagai konteks', /来週までに請求書を送ってください。 -> \[ID\]/.test(user), user.split('\n')[1]);
  check('hanya kalimat sekarang di dalam penanda', /<<<\nHandoの移行スケジュールを確認します。\n>>>/.test(user));
  check('tanpa JS error', errs.length===0, errs.join(' | '));

  // Profil bertahan setelah refresh
  await p.reload({waitUntil:'networkidle'});
  const name = await p.inputValue('#inpProfileName');
  const brief = await p.inputValue('#txtBriefing');
  check('profil aktif pulih setelah refresh', name==='Weekly Client Sakura' && brief.includes('Tanaka-san'), name);

  await b.close();
  const f=out.filter(x=>!x).length;
  console.log(`\n${out.length-f}/${out.length} lulus`);
  process.exit(f?1:0);
})().catch(e=>{console.error('HARNESS ERROR',e);process.exit(2);});
