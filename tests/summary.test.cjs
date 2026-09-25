// Uji ringkasan rapat: prompt, panel, export, dan penanganan gagal.
const { chromium } = require('playwright-core');
const FAKE = `(() => {
  class F { constructor(){this.lang='';this._r=false;window.__i=this;}
    start(){if(this._r){const e=new Error('x');e.name='InvalidStateError';throw e;}this._r=true;setTimeout(()=>this.onstart&&this.onstart(),0);}
    stop(){if(!this._r)return;this._r=false;setTimeout(()=>this.onend&&this.onend(),0);} abort(){this.stop();} }
  window.webkitSpeechRecognition=F; window.SpeechRecognition=F;
})();`;
const ROWS = [
  ['来週の火曜日にデータベース移行を実施します。','Migrasi database akan dilaksanakan Selasa minggu depan.'],
  ['山田さんがバックアップの担当をお願いします。','Yamada-san, tolong tangani backup-nya.'],
  ['UATは移行の三日後から開始する予定です。','UAT direncanakan mulai tiga hari setelah migrasi.'],
  ['予算については次回あらためて相談しましょう。','Soal anggaran, mari kita bahas lagi lain kali.'],
];
const out=[]; const check=(n,ok,x='')=>{out.push(ok);console.log(`${ok?'PASS':'FAIL'}  ${n}${x?'  — '+x:''}`);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const SUMMARY = '## Ringkasan\nRapat membahas migrasi database.\n\n## Action item\n- [ ] Backup — PIC: Yamada-san — Tenggat: belum ditentukan';

async function boot(b, { fail = null, rows = ROWS } = {}) {
  const ctx = await b.newContext({ acceptDownloads: true });
  await ctx.addInitScript(FAKE);
  const t0 = Date.now() - 60000;
  await ctx.addInitScript(({ROWS,t0}) => {
    localStorage.setItem('lt.apiKey', JSON.stringify('K'));
    localStorage.setItem('lt.resolvedModel', JSON.stringify('gemini-2.5-flash-lite'));
    localStorage.setItem('lt.meetings', JSON.stringify({profiles:[{id:'m1',name:'Rapat migrasi',
      briefing:'Rapat migrasi database proyek Hando dengan PT Sakura.',glossaryText:'Hando',updatedAt:Date.now()}],activeId:'m1'}));
    localStorage.setItem('lt.transcript', JSON.stringify(ROWS.map((d,i)=>({
      id:'r'+i,startedAt:t0+i*9000,endedAt:t0+i*9000+4000,jp:d[0],translation:d[1],state:'done',error:''}))));
  }, {ROWS: rows, t0});

  const bodies = [];
  await ctx.route('**://generativelanguage.googleapis.com/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/models?')) return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ models:[{ name:'models/gemini-2.5-flash-lite', supportedGenerationMethods:['generateContent'] }] }) });
    bodies.push(JSON.parse(route.request().postData()||'{}'));
    if (fail) return route.fulfill({ status: fail, contentType:'application/json',
      body: JSON.stringify({ error:{ code: fail, message: 'Permission denied on resource.' } }) });
    return route.fulfill({ status:200, contentType:'application/json',
      body: JSON.stringify({ candidates:[{ content:{ parts:[{ text: SUMMARY }] }, finishReason:'STOP' }] }) });
  });
  const p = await ctx.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(String(e)));
  await p.goto((process.env.BASE || 'http://localhost:8000'),{waitUntil:'networkidle'});
  return { ctx, p, bodies, errs };
}

(async()=>{
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args:['--no-sandbox'] });

  // --- Jalur sukses ---
  let { ctx, p, bodies, errs } = await boot(b);
  check('panel ringkasan tersembunyi sebelum diminta', await p.locator('#summaryPanel').isHidden());
  await p.click('#btnSummary');
  await p.waitForFunction(()=>document.getElementById('summaryText').textContent.includes('Ringkasan'),null,{timeout:8000});
  check('ringkasan tampil di panel', (await p.textContent('#summaryText')).includes('Action item'));
  check('status selesai menyebut jumlah baris', (await p.textContent('#summaryStatus')).includes('4 baris'), await p.textContent('#summaryStatus'));

  const sys = bodies[0].systemInstruction.parts[0].text;
  const user = bodies[0].contents[0].parts[0].text;
  check('prompt memakai bahasa target', sys.includes('Bahasa Indonesia'));
  check('prompt memperingatkan transkrip hasil pengenalan suara', /salah dengar/i.test(sys));
  check('prompt melarang mengarang', /Jangan mengarang/i.test(sys));
  check('struktur keluaran diminta eksplisit', sys.includes('## Action item') && sys.includes('## Perlu dikonfirmasi'));
  check('briefing profil ikut dikirim', user.includes('PT Sakura'));
  check('transkrip sumber + terjemahan ikut dikirim', user.includes('来週の火曜日') && user.includes('Migrasi database'));
  check('ringkasan tidak lewat antrean terjemahan', bodies.length===1, `${bodies.length} request`);

  // Export .md
  const [dl] = await Promise.all([p.waitForEvent('download',{timeout:8000}), p.click('#btnSummaryMd')]);
  const fs = require('fs');
  const md = fs.readFileSync(await dl.path(), 'utf8');
  check('export .md berisi ringkasan', md.includes('## Action item'), dl.suggestedFilename());

  // Bertahan setelah refresh, hilang setelah Bersihkan
  await p.reload({waitUntil:'networkidle'});
  check('ringkasan pulih setelah refresh', (await p.textContent('#summaryText')).includes('Ringkasan'));
  await p.click('#btnClear'); await p.click('#btnClear'); await sleep(300);
  check('Bersihkan menghapus ringkasan', await p.locator('#summaryPanel').isHidden());
  check('jalur sukses tanpa JS error', errs.length===0, errs.join(' | '));
  await ctx.close();

  // --- Transkrip terlalu pendek ---
  ({ ctx, p, errs } = await boot(b, { rows: [] }));
  await p.click('#btnSummary');
  await p.waitForSelector('#banner:not([hidden])',{timeout:6000});
  check('transkrip pendek -> pesan jelas, bukan permintaan API', (await p.textContent('#banner')).includes('terlalu pendek'), (await p.textContent('#banner')).slice(0,60));
  await ctx.close();

  // --- API menolak ---
  ({ ctx, p, errs } = await boot(b, { fail: 403 }));
  await p.click('#btnSummary');
  await p.waitForSelector('#banner:not([hidden])',{timeout:10000});
  check('API menolak -> banner error, app tidak crash', (await p.textContent('#banner')).includes('Ringkasan gagal'), (await p.textContent('#banner')).slice(0,60));
  check('tombol Ringkas aktif lagi setelah gagal', !(await p.locator('#btnSummary').isDisabled()));
  check('jalur gagal tanpa JS error', errs.length===0, errs.join(' | '));
  await ctx.close();

  await b.close();
  const f=out.filter(x=>!x).length;
  console.log(`\n${out.length-f}/${out.length} lulus`);
  process.exit(f?1:0);
})().catch(e=>{console.error('HARNESS ERROR',e);process.exit(2);});
