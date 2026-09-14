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
5. **BYOK.** User menempel Gemini API key sendiri di UI, disimpan di `localStorage`. **Jangan pernah menulis API key ke file mana pun di repo.** Tambahkan `.env*` ke `.gitignore` sebagai pengaman.
6. **Chrome/Edge desktop only.** Deteksi dan tampilkan peringatan di browser lain, jangan diam-diam gagal.

## Stack

- STT: Web Speech API, `lang = 'ja-JP'`, `continuous = true`, `interimResults = true`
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
  ui.js           # render transkrip, status, export
  app.js          # orchestration
docs/PLAN.md
README.md
```

## Perilaku yang harus benar

**Transkripsi**
- Hasil `interim` tampil abu-abu dan terus diperbarui di baris yang sama; hasil `final` dikunci jadi baris permanen dengan timestamp.
- `SpeechRecognition` sering berhenti sendiri saat hening. Pasang handler `onend` yang me-restart otomatis selama flag `isListening` masih true. Ini wajib, bukan opsional — tanpa ini app mati sendiri setelah ~1 menit.
- Tangani `onerror`: `not-allowed` (izin ditolak), `no-speech`, `network`, `aborted` — masing-masing pesan berbeda, jangan digabung.
- **Meter level mic.** Web Speech API tidak memberi akses ke audionya, jadi `mic-level.js` membuka stream `getUserMedia` terpisah hanya untuk mengukur level — bukan untuk transkripsi. AGC/noise suppression sengaja dimatikan supaya level yang ditampilkan jujur; AGC akan menyembunyikan gejala "mic terlalu jauh". Kalau `getUserMedia` gagal, meter menyerah diam-diam — jangan memunculkan pesan error kedua.
- Peringatan level (`mic senyap` / `suara lemah`) tidak boleh menimpa banner yang lebih penting seperti izin mic ditolak atau API key salah.

**Terjemahan**
- Hanya kirim hasil `final` ke Gemini, jangan `interim` (buang-buang kuota).
- **Segmentasi kalimat (untuk rapat).** Hasil `final` dari Web Speech API sering terpotong di tengah kalimat. Potongan dikumpulkan dulu dan baru dikirim kalau: berakhir dengan `。！？`, panjangnya melewati `SEGMENT_MAX_CHARS`, hening melewati ambang yang dipilih user, atau user menekan Berhenti. Ambang hening bisa diatur dari UI (0,8 / 1,5 / 2,5 detik) karena mic ruangan butuh lebih longgar daripada headset. Potongan lebih pendek dari `SEGMENT_MIN_CHARS` dibuang — itu gumaman.
- Kirim 1–2 kalimat sebelumnya **beserta terjemahannya** sebagai konteks, supaya istilah dan nama diri konsisten sepanjang rapat.
- **Briefing rapat** (topik, nama peserta, nama produk, singkatan internal) ikut di system prompt dan bisa disimpan sebagai profil rapat yang dipakai ulang.
- Panggilan API harus lewat satu antrean serial dengan exponential backoff pada 429/5xx. Jangan pernah membuang teks yang gagal — antrekan ulang dan tandai barisnya `⏳`.
- Terjemahan gagal permanen → baris tetap tampil dengan tombol "coba lagi", jangan hilang.

**Prompt ke Gemini** (garis besar, silakan rapikan)
- System: penerjemah JA→ID (atau EN). Keluarkan **hanya** hasil terjemahan, tanpa penjelasan, tanpa romaji, tanpa tanda kutip.
- Biarkan istilah teknis/nama produk dalam bahasa Inggris apa adanya.
- Sertakan glossary dari `glossary.js` bila tidak kosong.
- Kalau input tidak bermakna, kembalikan string kosong — jangan mengarang.

## UI

Dua panel berdampingan: kiri transkrip Jepang, kanan terjemahan. Baris kiri dan kanan sejajar per kalimat dan scroll bersamaan.

- Dark mode sebagai default.
- Bar kontrol atas: tombol Start/Stop besar, pilihan bahasa target (ID / EN), ukuran font, ambang jeda kalimat, field API key (tipe password, dengan tombol show).
- Panel **Rapat**: pilih/simpan/hapus profil rapat, briefing bebas, dan glossary.
- Status bar bawah menampilkan meter level mic saat mendengarkan, dan wajib eksplisit: `● Mendengarkan` / `⏳ Menerjemahkan` / `⚠ Rate limit — coba lagi 4s` / `✕ Mic ditolak` / `⚠ Browser tidak didukung`.
- Auto-scroll ke bawah, tapi berhenti otomatis kalau user scroll ke atas (biar bisa baca ke belakang).
- Tombol Copy dan Export `.txt` serta `.srt`.
- Simpan transkrip sesi terakhir di `localStorage`, pulihkan saat refresh, sediakan tombol Clear.
- Sesi panjang: batasi DOM, buang baris di atas 500 dari tampilan (tetap simpan di memori untuk export).

## Aturan koding

- Vanilla JS modern (ES2020+), `const`/`let`, async/await. Tanpa jQuery.
- Tiap file punya satu tanggung jawab; jangan tumpuk semuanya di `app.js`.
- Jangan `alert()`. Semua feedback lewat status bar atau banner inline.
- Semua string UI dalam Bahasa Indonesia.
- Tidak ada dependency dari CDN kecuali benar-benar perlu.
- Commit kecil dan deskriptif, format `feat:` / `fix:` / `docs:`.

## Urutan pengerjaan

Kerjakan bertahap dan berhenti minta review di tiap akhir fase. **Jangan lompat ke fase berikutnya tanpa konfirmasi.**

1. **Fase 1** — `index.html` + layout + Start/Stop + transkrip Jepang tampil live. Belum ada terjemahan. DoD: bicara Jepang, teks muncul <1 detik, tidak mati sendiri setelah 3 menit hening.
2. **Fase 2** — field API key + `translator.js` + panel kanan + glossary + antrean/backoff. DoD: terjemahan muncul <2 detik setelah kalimat selesai; cabut internet → error jelas, bukan crash.
3. **Fase 3** — export, persistensi, dark mode, semua edge case di atas.

## Testing

Tidak ada test runner. Verifikasi manual, dan setelah tiap fase jalankan checklist ini:

- [ ] `python3 -m http.server 8000` lalu buka `http://localhost:8000` (Web Speech butuh secure context — `file://` tidak jalan)
- [ ] Tolak izin mic → pesan jelas
- [ ] Diam 3 menit → masih mendengarkan
- [ ] API key salah → banner error, app tidak crash
- [ ] Refresh → transkrip pulih
- [ ] Firefox → peringatan browser tidak didukung
