# CLAUDE.md

Konteks project untuk Claude Code. Baca file ini sebelum menulis kode apa pun.

## Apa yang dibangun

Web app **single-page, vanilla HTML/CSS/JS** untuk transkripsi + terjemahan real-time.
Mikrofon → transkrip Jepang → terjemahan Indonesia/Inggris, tampil berdampingan.
Deploy ke GitHub Pages (static, tanpa backend).

Repo: `arianto-sketch/live-translation`

## Keputusan arsitektur yang SUDAH FINAL — jangan diubah tanpa ditanya

1. **Jalur A: mic langsung.** STT pakai `webkitSpeechRecognition` (Web Speech API), bukan chunk audio ke API. Alasan: latensi 1–2 detik, hemat kuota, tidak memotong kalimat.
2. **Tidak ada label pembicara.** Sudah disadari dan diterima. Jangan tambahkan diarization.
3. **Tidak ada build step.** Tanpa npm, bundler, framework, TypeScript, atau Tailwind. `<script>` tag biasa dan ES modules native saja.
4. **Tidak ada backend.** Semua di browser.
5. **BYOK.** User menempel Gemini API key sendiri di UI, disimpan di `localStorage`. **Jangan pernah menulis API key ke file mana pun di repo.** Tambahkan `.env*` ke `.gitignore` sebagai pengaman. Key dikirim lewat header `x-goog-api-key`, **bukan** query string `?key=` — query string ikut tercatat di log proxy dan appliance TLS-inspection, header tidak.
6. **CSP ketat di `index.html`.** `default-src 'none'`, `script-src 'self'`, `connect-src` hanya ke Gemini. Aplikasi ini memegang API key orang lain dan tidak memuat satu pun script pihak ketiga; CSP mengunci keadaan itu, jadi penambahan CDN atau script inline akan ditolak halaman alih-alih diam-diam mendapat akses ke key tersebut. Menambah host tujuan berarti mengubah `connect-src` secara sadar.
7. **Satu bahasa sumber per sesi.** Bahasa sumber bisa diganti dari UI dan sesi STT di-restart, tapi tidak ada deteksi otomatis atau dua engine sekaligus — Web Speech API hanya mengenali satu bahasa per sesi. Ketidakcocokan aksara dipakai untuk memberi tahu user, bukan untuk berpindah sendiri.
8. **Chrome/Edge desktop only.** Deteksi dan tampilkan peringatan di browser lain, jangan diam-diam gagal.

## Stack

- STT: Web Speech API, `continuous = true`, `interimResults = true`. Bahasa sumber bisa dipilih user (`ja-JP` / `id-ID` / `en-US`), default Jepang — **satu bahasa per sesi**, Web Speech API tidak punya mode multibahasa.
- Terjemahan: Gemini API (Google AI Studio key), `fetch` langsung dari browser
- Hosting: GitHub Pages dari branch `main`, root

> **Model ID Gemini**: jangan hardcode dari ingatan. Panggil endpoint `ListModels` atau cek dokumentasi resmi untuk model kelas Flash/Flash-Lite yang masih ada di free tier, lalu simpan ID-nya di satu konstanta di `js/config.js` supaya gampang diganti. Limit free tier sering berubah — buat kodenya toleran terhadap 429.

## Struktur file

```
index.html
css/style.css
js/
  config.js       # konstanta: model ID, bahasa, panjang debounce
  storage.js      # API key + settings di localStorage
  mic-stt.js      # wrapper SpeechRecognition + auto-restart
  mic-level.js    # meter level mic (getUserMedia terpisah, hanya untuk diagnosa)
  translator.js   # client Gemini + antrean + backoff
  glossary.js     # istilah custom yang tidak boleh diterjemahkan
  meeting.js      # profil rapat: briefing konteks + glossary tersimpan
  summary.js      # ringkasan rapat + action item dari transkrip
  diagnostics.js  # pemeriksaan sistem di browser user sendiri
  ui.js           # render transkrip, status, export
  app.js          # orchestration
docs/PLAN.md
README.md
```

## Perilaku yang harus benar

**Transkripsi**
- Hasil `interim` tampil abu-abu dan terus diperbarui di baris yang sama; hasil `final` dikunci jadi baris permanen dengan timestamp.
- `SpeechRecognition` sering berhenti sendiri saat hening. Pasang handler `onend` yang me-restart otomatis selama flag `isListening` masih true. Ini wajib, bukan opsional — tanpa ini app mati sendiri setelah ~1 menit. `onend` juga **wajib** mengosongkan waktu mulai kalimat dan teks interim: kalimat yang terputus tidak boleh menyumbangkan timestamp-nya ke kalimat berikutnya, dan teks abu-abunya tidak boleh menetap di layar.
- Tangani `onerror`: `not-allowed` (izin ditolak), `no-speech`, `network`, `aborted` — masing-masing pesan berbeda, jangan digabung.
- **Ketidakcocokan aksara.** Setelah `SCRIPT_MISMATCH_LIMIT` baris beruntun yang aksaranya tidak cocok bahasa sumber (Jepang tanpa kana/kanji, atau sumber latin yang justru memunculkan kana), tampilkan peringatan agar user mengganti bahasa sumber. Batasnya jujur: Indonesia vs Inggris sama-sama latin dan **tidak** bisa dibedakan dengan cara ini.
- **Meter level mic.** Web Speech API tidak memberi akses ke audionya, jadi `mic-level.js` membuka stream `getUserMedia` terpisah hanya untuk mengukur level — bukan untuk transkripsi. AGC/noise suppression sengaja dimatikan supaya level yang ditampilkan jujur; AGC akan menyembunyikan gejala "mic terlalu jauh". Kalau `getUserMedia` gagal, meter **tetap tampil** dengan label `level tidak tersedia` dan alasannya di atribut `title` — jangan pernah menghilang tanpa penjelasan, karena seluruh guna modul ini adalah memberi tahu keadaan mic. Stream pengukur dibuka **sebelum** `SpeechRecognition` menyala, dengan satu kali coba ulang kalau ditolak. `start()` yang masih menggantung harus bisa dibatalkan lewat token generasi — flag boolean saja membuat Mulai→Berhenti→Mulai cepat meninggalkan stream dan interval yang tidak pernah dibersihkan.
- Prioritas banner: error penting (izin mic ditolak, API key salah) > peringatan level mic > peringatan bahasa sumber. Yang ringan tidak boleh menimpa yang berat.

**Terjemahan**
- Hanya kirim hasil `final` ke Gemini, jangan `interim` (buang-buang kuota).
- **Segmentasi kalimat (untuk rapat).** Hasil `final` dari Web Speech API sering terpotong di tengah kalimat. Potongan dikumpulkan dulu dan baru dikirim kalau: berakhir dengan tanda akhir kalimat (`。！？` dan titik ASCII, yang wajib sejak bahasa sumber bisa latin), panjangnya melewati `SEGMENT_MAX_CHARS`, hening melewati ambang yang dipilih user, atau user menekan Berhenti. Ambang hening bisa diatur dari UI (0,8 / 1,5 / 2,5 detik) karena mic ruangan butuh lebih longgar daripada headset. Potongan lebih pendek dari `SEGMENT_MIN_CHARS` dibuang — itu gumaman. **Pemisah antarpotongan ikut bahasa sumber**: Jepang disambung tanpa spasi, bahasa latin dengan spasi.
- Kirim 1–2 kalimat sebelumnya **beserta terjemahannya** sebagai konteks, supaya istilah dan nama diri konsisten sepanjang rapat.
- **Briefing rapat** (topik, nama peserta, nama produk, singkatan internal) ikut di system prompt dan bisa disimpan sebagai profil rapat yang dipakai ulang.
- Panggilan API lewat satu antrean dengan `MAX_CONCURRENT` request berjalan bersamaan (bukan serial lagi — antrean serial tertinggal jauh di rapat panjang). Exponential backoff pada 429/5xx, dan **remnya global**: kena 429 sekali berarti semua jalur menunggu, bukan hanya jalur yang kena. Jangan pernah membuang teks yang gagal — antrekan ulang di depan dan tandai barisnya `⏳`.
- Konteks kalimat sebelumnya dihitung **saat dikirim**, bukan saat diantre, supaya terjemahan sebelumnya sudah tersedia meski antreannya paralel.
- Dengan request paralel ada dua jebakan yang harus dijaga: setiap pengiriman membawa **generasi baris**, supaya hasil dari teks lama tidak menimpa baris yang sudah dikoreksi; dan `clear()` menaikkan **epoch**, supaya job yang terlanjur terbang tidak mengantre ulang ke antrean yang sudah dikosongkan maupun menyalakan lagi rem rate limit.
- Tangga kompatibilitas payload hanya boleh naik satu tingkat per kegagalan: dua 400 yang datang bersamaan tidak boleh melompati tingkat di antaranya.
- `oneShot` (ringkasan) menghormati rem global dua arah — ikut menunggu saat antrean live kena rate limit, dan 429-nya sendiri ikut mengerem antrean.
- Terjemahan gagal permanen → baris tetap tampil dengan tombol "coba lagi", jangan hilang.
- **Koreksi transkrip.** Klik dua kali teks sumber untuk memperbaikinya; Enter menyimpan, Escape membatalkan. Menyimpan berarti baris itu diterjemahkan ulang dan ditandai `diperbaiki`. Pengenalan suara sering salah pada nama diri, dan terjemahan tidak bisa memperbaiki transkrip yang sudah salah.
- **Ringkasan rapat.** Tombol Ringkas mengirim seluruh transkrip dalam satu panggilan di luar antrean live (`translator.oneShot`), menghasilkan Markdown: Ringkasan, Keputusan, Action item, Perlu dikonfirmasi. Promptnya wajib memberi tahu model bahwa transkrip berasal dari pengenalan suara dan melarangnya mengarang.

**Prompt ke Gemini** (garis besar, silakan rapikan)
- System: penerjemah JA→ID (atau EN). Keluarkan **hanya** hasil terjemahan, tanpa penjelasan, tanpa romaji, tanpa tanda kutip.
- Biarkan istilah teknis/nama produk dalam bahasa Inggris apa adanya.
- Sertakan glossary dari `glossary.js` bila tidak kosong.
- Kalau input tidak bermakna, kembalikan string kosong — jangan mengarang.

## UI

Dua panel berdampingan: kiri transkrip Jepang, kanan terjemahan. Baris kiri dan kanan sejajar per kalimat dan scroll bersamaan.

- Dark mode sebagai default.
- Bar kontrol atas: tombol Start/Stop besar, pilihan bahasa sumber dan bahasa target (pilihan target selalu mengecualikan bahasa sumber), ukuran font, ambang jeda kalimat, field API key (tipe password, dengan tombol show).
- Panel **Rapat**: pilih/simpan/hapus profil rapat, briefing bebas, dan glossary.
- Status bar bawah menampilkan meter level mic saat mendengarkan, dan wajib eksplisit: `● Mendengarkan` / `⏳ Menerjemahkan` / `⚠ Rate limit — coba lagi 4s` / `✕ Mic ditolak` / `⚠ Browser tidak didukung`.
- Auto-scroll ke bawah, tapi berhenti otomatis kalau user scroll ke atas (biar bisa baca ke belakang).
- Tombol Ringkas (panel ringkasan + Salin + export `.md`), Copy, dan Export `.txt` serta `.srt`.
- Tombol **Diagnosa**: sembilan pemeriksaan di browser user sendiri, hasilnya bisa disalin. Laporan yang disalin **tidak boleh** memuat API key. Satu pemeriksaan yang gagal tidak boleh menghentikan sisanya, dan pengukuran mic dilewati saat sedang mendengarkan supaya tidak bentrok dengan sesi aktif.
- `CONFIG.APP_VERSION` tampil di status bar dan di Diagnosa. **Naikkan setiap merge ke `main`**, dan samakan dengan angka di bagian atas `README.md` — itu satu-satunya cara user bisa memastikan deploy terbaru sudah live tanpa menebak dari cache browser.
- Simpan transkrip sesi terakhir di `localStorage`, pulihkan saat refresh, sediakan tombol Clear. State yang hanya bermakna selama sesi (`queued`/`translating`/`retrying`) **wajib dinormalkan jadi `error`** saat dipulihkan, kalau tidak barisnya tersangkut di `⏳` selamanya tanpa tombol "coba lagi"; kalau API key ada, baris itu langsung diantre ulang.
- Penyimpanan yang penuh tidak boleh gagal diam-diam. `setTranscript` mengembalikan `false`, dan user diberi tahu sekali per sesi bahwa refresh akan kehilangan transkrip.
- `saveProfile` mengembalikan profilnya atau `null`; jangan melaporkan sukses dengan membaca ulang `localStorage` — kegagalan quota jadi tak terlihat.
- Sesi panjang: batasi DOM, buang baris di atas 500 dari tampilan (tetap simpan di memori untuk export).

## Aturan koding

- Vanilla JS modern (ES2020+), `const`/`let`, async/await. Tanpa jQuery.
- Tiap file punya satu tanggung jawab; jangan tumpuk semuanya di `app.js`.
- Jangan `alert()`. Semua feedback lewat status bar atau banner inline. Banner memakai `innerHTML`, jadi teks yang berasal dari respons API **wajib** lewat `escapeHtml` dulu.
- Semua string UI dalam Bahasa Indonesia.
- Tidak ada dependency dari CDN. Bukan lagi soal selera: CSP akan menolaknya, dan itu disengaja.
- Commit kecil dan deskriptif, format `feat:` / `fix:` / `docs:`.

## Urutan pengerjaan

Kerjakan bertahap dan berhenti minta review di tiap akhir fase. **Jangan lompat ke fase berikutnya tanpa konfirmasi.**

1. **Fase 1** — `index.html` + layout + Start/Stop + transkrip Jepang tampil live. Belum ada terjemahan. DoD: bicara Jepang, teks muncul <1 detik, tidak mati sendiri setelah 3 menit hening.
2. **Fase 2** — field API key + `translator.js` + panel kanan + glossary + antrean/backoff. DoD: terjemahan muncul <2 detik setelah kalimat selesai; cabut internet → error jelas, bukan crash.
3. **Fase 3** — export, persistensi, dark mode, semua edge case di atas.

## Testing

Ada harness otomatis di `tests/` — **bukan bagian dari aplikasi**. Aplikasinya
tetap tanpa build step dan tanpa dependensi; harness-nya hidup terpisah dan hanya
dipakai saat mengubah kode. Lihat `tests/README.md`.

```bash
npm install --no-save playwright-core     # sekali saja
node tests/make-fixtures.mjs
tests/run.sh
```

`SpeechRecognition` diganti implementasi tiruan dan panggilan Gemini dicegat, jadi
tidak ada mikrofon maupun kuota yang terpakai. Konsekuensinya: **perilaku
`SpeechRecognition` asli di Chrome tidak pernah teruji di sana**.

Dua aturan saat menambah test:

1. Test regresi wajib dibuktikan **gagal di kode sebelum perbaikan** —
   `BASE=<url-kode-lama> node tests/<suite>.test.cjs`. Yang lulus di kedua versi
   tidak membuktikan apa pun. Contoh nyata: versi pertama uji kebocoran stream mic
   lulus juga di kode lama, karena perangkat audio palsu menjawab terlalu cepat
   untuk memicu balapannya; baru setelah diberi penundaan buatan bug-nya muncul.
2. Harness tidak menggantikan checklist manual di bawah — jalankan tetap setiap
   selesai mengubah alur mikrofon.

Harness tidak bisa menguji mic dan engine pengenalan suara sungguhan — itu tugas tombol
**Diagnosa** di aplikasi, yang dijalankan di browser user sendiri.

Checklist manual:

- [ ] `python3 -m http.server 8000` lalu buka `http://localhost:8000` (Web Speech butuh secure context — `file://` tidak jalan)
- [ ] Tolak izin mic → pesan jelas
- [ ] Diam 3 menit → masih mendengarkan
- [ ] API key salah → banner error, app tidak crash
- [ ] Refresh → transkrip pulih
- [ ] Firefox → peringatan browser tidak didukung
