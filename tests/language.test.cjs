// Uji bahasa sumber yang bisa diganti + deteksi ketidakcocokan aksara.
const { chromium } = require('playwright-core');
const FAKE = `(() => {
  window.__stt = { starts: 0, inst: null, built: 0 };
  class F { constructor(){this.lang='';this._r=false;window.__stt.inst=this;window.__stt.built+=1;}
    start(){if(this._r){const e=new Error('x');e.name='InvalidStateError';throw e;}this._r=true;window.__stt.starts+=1;setTimeout(()=>this.onstart&&this.onstart(),0);}
    stop(){if(!this._r)return;this._r=false;setTimeout(()=>this.onend&&this.onend(),0);} abort(){this.stop();} }
  window.webkitSpeechRecognition=F; window.SpeechRecognition=F;
  window.__emit=(t,f)=>{const r=[{0:{transcript:t,confidence:.9},isFinal:f,length:1}];r.length=1;window.__stt.inst.onresult({resultIndex:0,results:r});};
})();`;
const out=[]; const check=(n,ok,x='')=>{out.push(ok);console.log(`${ok?'PASS':'FAIL'}  ${n}${x?'  — '+x:''}`);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const opts = (p,sel) => p.$$eval(`${sel} option`, os => os.map(o=>o.value));

(async()=>{
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args:['--no-sandbox'] });
  const ctx = await b.newContext();
  await ctx.addInitScript(FAKE);
  const bodies = [];
  await ctx.route('**://generativelanguage.googleapis.com/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/models?')) return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ models:[{ name:'models/gemini-2.5-flash-lite', supportedGenerationMethods:['generateContent'] }] }) });
    bodies.push(JSON.parse(route.request().postData()||'{}'));
    return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ candidates:[{ content:{ parts:[{ text:'TR' }] }, finishReason:'STOP' }] }) });
  });
  const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(String(e)));
  await p.goto((process.env.BASE || 'http://localhost:8000'),{waitUntil:'networkidle'});
  await p.fill('#inpKey','K'); await p.dispatchEvent('#inpKey','change');
  await p.waitForFunction(()=>document.getElementById('meta').textContent.includes('model:'),null,{timeout:5000});

  // --- Default ---
  check('default bahasa sumber = Jepang', (await p.inputValue('#selSource'))==='ja');
  check('target tidak memuat bahasa sumber', JSON.stringify(await opts(p,'#selTarget'))===JSON.stringify(['id','en']));
  check('judul kolom kiri ikut bahasa sumber', (await p.textContent('#headSource')).includes('日本語'));

  await p.click('#btnToggle'); await sleep(300);
  check('SpeechRecognition dipasang ja-JP', (await p.evaluate(()=>window.__stt.inst.lang))==='ja-JP');

  // --- Ganti bahasa sumber saat sedang mendengarkan ---
  const startsBefore = await p.evaluate(()=>window.__stt.starts);
  await p.selectOption('#selSource','id');
  await p.waitForFunction((n)=>window.__stt.starts>n, startsBefore, { timeout:6000 });
  check('ganti bahasa me-restart engine', true, `starts ${startsBefore} -> ${await p.evaluate(()=>window.__stt.starts)}`);
  check('lang engine jadi id-ID', (await p.evaluate(()=>window.__stt.inst.lang))==='id-ID');
  check('instance tetap satu (handler tidak bocor)', (await p.evaluate(()=>window.__stt.built))===1);
  check('target berpindah karena bentrok dengan sumber', (await p.inputValue('#selTarget'))==='ja');
  check('opsi target kini tanpa Indonesia', JSON.stringify(await opts(p,'#selTarget'))===JSON.stringify(['ja','en']));
  check('judul kolom kiri ikut berubah', (await p.textContent('#headSource')).includes('Indonesia'));

  // --- Prompt memakai pasangan bahasa yang benar ---
  await p.selectOption('#selTarget','en');
  await sleep(200);
  bodies.length = 0;
  // Titik ASCII harus langsung memicu "kalimat utuh", bukan menunggu timer hening 1,5 dtk.
  const t0 = Date.now();
  await p.evaluate(()=>window.__emit('Selamat pagi semuanya, rapat kita mulai sekarang.',true));
  await p.waitForFunction(()=>document.querySelectorAll('#rows .row').length===1,null,{timeout:5000});
  const elapsed = Date.now()-t0;
  check('titik ASCII memicu kalimat utuh, tidak menunggu timer hening', elapsed < 700, `${elapsed} ms`);
  await sleep(1200);
  const sys = bodies[0].systemInstruction.parts[0].text;
  check('prompt menyebut pasangan bahasa yang dipilih', sys.includes('dari Bahasa Indonesia ke English'), sys.split('\n')[0]);

  // --- Ketidakcocokan aksara: sumber latin, transkrip Jepang ---
  await p.evaluate(()=>window.__emit('これは日本語の文章です。',true));
  await sleep(300);
  await p.evaluate(()=>window.__emit('まだ日本語が続いています。',true));
  await sleep(300);
  await p.evaluate(()=>window.__emit('三つ目の日本語の文です。',true));
  await p.waitForSelector('#banner:not([hidden])',{timeout:5000}).catch(()=>{});
  const warn = (await p.locator('#banner').isVisible()) ? (await p.textContent('#banner')).trim() : '';
  check('3 baris tidak cocok -> peringatan bahasa sumber', warn.includes('tidak terlihat seperti Bahasa Indonesia'), warn.slice(0,80));

  // --- Peringatan hilang saat aksara cocok lagi ---
  await p.evaluate(()=>window.__emit('Kembali berbicara bahasa Indonesia lagi sekarang.',true));
  await sleep(600);
  check('peringatan hilang setelah aksara cocok lagi', await p.locator('#banner').isHidden());

  // --- Arah sebaliknya: sumber Jepang, transkrip latin ---
  await p.selectOption('#selSource','ja');
  await sleep(500);
  for (const t of ['This is English text here.','Still English being spoken.','A third English sentence.'])
    { await p.evaluate((x)=>window.__emit(x,true), t); await sleep(300); }
  await p.waitForSelector('#banner:not([hidden])',{timeout:5000}).catch(()=>{});
  const warn2 = (await p.locator('#banner').isVisible()) ? (await p.textContent('#banner')).trim() : '';
  check('sumber Jepang + transkrip latin -> peringatan', warn2.includes('tidak terlihat seperti Jepang'), warn2.slice(0,80));

  // --- Bertahan setelah refresh ---
  await p.click('#btnToggle'); await sleep(300);
  await p.selectOption('#selSource','en'); await sleep(400);
  await p.reload({waitUntil:'networkidle'});
  check('bahasa sumber pulih setelah refresh', (await p.inputValue('#selSource'))==='en', await p.inputValue('#selSource'));
  check('lang engine ikut bahasa tersimpan', (await p.evaluate(()=>window.__stt.inst.lang))==='en-US');
  check('tanpa JS error', errs.length===0, errs.join(' | '));

  await b.close();
  const f=out.filter(x=>!x).length;
  console.log(`\n${out.length-f}/${out.length} lulus`);
  process.exit(f?1:0);
})().catch(e=>{console.error('HARNESS ERROR',e);process.exit(2);});
