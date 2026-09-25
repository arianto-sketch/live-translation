// Menguji tangga kompatibilitas payload: model yang menolak thinkingConfig
// dan/atau systemInstruction dengan 400 generik harus tetap berhasil.
const { chromium } = require('playwright-core');
const FAKE = `(() => {
  class F { constructor(){this._r=false;window.__i=this;} start(){if(this._r){const e=new Error('x');e.name='InvalidStateError';throw e;}this._r=true;setTimeout(()=>this.onstart&&this.onstart(),0);} stop(){if(!this._r)return;this._r=false;setTimeout(()=>this.onend&&this.onend(),0);} abort(){this.stop();} }
  window.webkitSpeechRecognition=F; window.SpeechRecognition=F;
  window.__emit=(t,f)=>{const r=[{0:{transcript:t,confidence:.9},isFinal:f,length:1}];r.length=1;window.__i.onresult({resultIndex:0,results:r});};
})();`;
const out=[]; const check=(n,ok,x='')=>{out.push(ok);console.log(`${ok?'PASS':'FAIL'}  ${n}${x?'  — '+x:''}`);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// rejects: daftar field yang ditolak "model" tiruan ini
async function run(browser, label, rejects) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(FAKE);
  const seen = [];
  await ctx.route('**://generativelanguage.googleapis.com/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/models?')) return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ models:[{ name:'models/gemini-2.5-flash-lite', supportedGenerationMethods:['generateContent'] }] }) });
    const b = JSON.parse(route.request().postData()||'{}');
    const has = { thinkingConfig: !!(b.generationConfig&&b.generationConfig.thinkingConfig), systemInstruction: !!b.systemInstruction };
    seen.push(has);
    const bad = rejects.find(f => has[f]);
    if (bad) return route.fulfill({ status:400, contentType:'application/json',
      body: JSON.stringify({ error:{ code:400, status:'INVALID_ARGUMENT', message:'Request contains an invalid argument.' } }) });
    return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ candidates:[{ content:{ parts:[{ text:'OK-TERJEMAHAN' }] }, finishReason:'STOP' }] }) });
  });
  const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(String(e)));
  await p.goto((process.env.BASE || 'http://localhost:8000'),{waitUntil:'networkidle'});
  await p.fill('#inpKey','K'); await p.dispatchEvent('#inpKey','change');
  await p.waitForFunction(()=>document.getElementById('meta').textContent.includes('model:'),null,{timeout:5000});
  await p.click('#btnToggle'); await sleep(200);
  await p.evaluate(()=>window.__emit('おはようございます、今日もよろしくお願いします。',true));
  await p.waitForFunction(()=>((document.querySelector('#rows .row .cell-dst')||{}).textContent||'').includes('OK-TERJEMAHAN'),null,{timeout:12000})
    .catch(()=>{});
  const cell=(await p.textContent('#rows .row .cell-dst')).replace(/ /g,'').trim();
  check(`${label}: terjemahan berhasil`, cell==='OK-TERJEMAHAN', cell);
  check(`${label}: tanpa JS error`, errs.length===0, errs.join(' | '));

  // kalimat kedua tidak boleh mengulang tebakan payload
  const before = seen.length;
  await p.evaluate(()=>window.__emit('次の文章もお願いします、よろしくどうぞ。',true));
  await sleep(2500);
  check(`${label}: mode kompatibel diingat (1 request untuk kalimat kedua)`, seen.length-before===1, `${seen.length-before} request`);
  const mode = await p.evaluate(()=>localStorage.getItem('lt.payloadMode'));
  check(`${label}: mode tersimpan`, mode!==null, `mode=${mode}`);
  await ctx.close();
}

(async()=>{
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args:['--no-sandbox'] });
  await run(b,'model menerima semuanya',[]);
  await run(b,'model menolak thinkingConfig',['thinkingConfig']);
  await run(b,'model menolak thinkingConfig + systemInstruction',['thinkingConfig','systemInstruction']);
  await b.close();
  const f=out.filter(x=>!x).length;
  console.log(`\n${out.length-f}/${out.length} lulus`);
  process.exit(f?1:0);
})().catch(e=>{console.error('HARNESS ERROR',e);process.exit(2);});
