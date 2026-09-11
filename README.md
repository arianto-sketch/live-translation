# Live Translation

Transkripsi mikrofon bahasa **Jepang** → terjemahan **Indonesia / Inggris**, tampil
berdampingan dan langsung di browser. Tanpa backend, tanpa build step, tanpa framework.

## Cara pakai

1. Buka halaman yang sudah di-deploy, atau jalankan lokal:

   ```bash
   python3 -m http.server 8000
   # lalu buka http://localhost:8000
   ```

   **Harus lewat `http://localhost` atau HTTPS.** Web Speech API tidak jalan dari `file://`.

2. Ambil Gemini API key gratis di [Google AI Studio](https://aistudio.google.com/apikey),
   lalu tempel di field **Gemini API key** di bar atas. Key disimpan di `localStorage`
   browser Anda saja — tidak pernah dikirim ke mana pun selain Google.

3. Tekan **Mulai**, izinkan akses mikrofon, lalu bicara dalam bahasa Jepang.

Tanpa API key aplikasi tetap berguna: transkripsi Jepang jalan, kolom terjemahan
dibiarkan kosong sampai key diisi (baris lama otomatis diterjemahkan setelah key masuk).

## Fitur

- Transkripsi live: hasil sementara abu-abu, hasil final dikunci jadi baris bertimestamp
- Auto-restart `SpeechRecognition` + watchdog, supaya tidak mati sendiri saat hening
- Terjemahan Gemini lewat satu antrean serial dengan exponential backoff untuk 429
- Kalimat pendek digabung (debounce) supaya hemat kuota free tier
- Konteks 1–2 kalimat sebelumnya ikut dikirim agar terjemahan nyambung
- Glossary istilah yang tidak boleh diterjemahkan (atau punya padanan wajib)
- Export `.txt` dan `.srt`, tombol Salin, transkrip pulih setelah refresh
- Auto-scroll yang berhenti sendiri saat Anda scroll ke atas
- Dark mode, ukuran font bisa diatur, semua teks antarmuka Bahasa Indonesia

## Browser

**Chrome atau Edge versi desktop.** Firefox dan Safari tidak mengimplementasikan
Web Speech API untuk pengenalan suara; keduanya akan mendapat peringatan eksplisit,
bukan halaman yang diam-diam gagal.

## Model Gemini

Model **tidak di-hardcode**. Saat API key dimasukkan, aplikasi memanggil `ListModels`
dan memilih model kelas Flash pertama yang benar-benar tersedia di akun Anda,
mengikuti urutan preferensi di `js/config.js` (`GEMINI_MODEL_CANDIDATES`).
Kalau Google mempensiunkan sebuah model, aplikasi me-resolve ulang otomatis saat
mendapat 404 — cukup ubah daftar preferensi kalau ingin model lain.

## Keamanan

API key **tidak pernah** ditulis ke file mana pun di repo ini. `.env*` sudah ada di
`.gitignore` sebagai pengaman. Karena ini aplikasi statis tanpa backend, key berada di
browser pengguna masing-masing — jangan pakai key berbayar di komputer bersama.

## Struktur

```
index.html
css/style.css
js/
  config.js      konstanta: model kandidat, bahasa, debounce, batas DOM
  storage.js     localStorage: API key, settings, transkrip
  mic-stt.js     SpeechRecognition + auto-restart + watchdog
  translator.js  client Gemini + antrean serial + backoff
  glossary.js    istilah custom
  ui.js          render, status bar, export
  app.js         orkestrasi
docs/PLAN.md     rencana, keputusan teknis, dan isi prompt ke Gemini
CLAUDE.md        konteks project
```

## Deploy

GitHub Pages dari branch `main`, folder `/ (root)`. Tidak ada langkah build.
