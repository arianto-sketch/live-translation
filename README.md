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
- Potongan kalimat digabung sampai utuh sebelum diterjemahkan — kualitas rapat jauh lebih baik daripada menerjemahkan per potongan
- Ambang jeda kalimat bisa diatur: 0,8 dtk (headset), 1,5 dtk (rapat), 2,5 dtk (mic ruangan)
- Konteks 1–2 kalimat sebelumnya **beserta terjemahannya** ikut dikirim, supaya istilah konsisten sepanjang rapat
- Briefing rapat dan glossary bisa disimpan sebagai **profil rapat** yang dipakai ulang tiap minggu
- Export `.txt` dan `.srt`, tombol Salin, transkrip pulih setelah refresh
- Auto-scroll yang berhenti sendiri saat Anda scroll ke atas
- Dark mode, ukuran font bisa diatur, semua teks antarmuka Bahasa Indonesia

## Dipakai untuk rapat

Kualitas terjemahan rapat ditentukan tiga hal, berurut dari yang paling berpengaruh:

1. **Isi briefing rapat.** Buka panel **Rapat**, tulis topik, nama peserta, nama produk, dan
   singkatan internal. Ini yang membuat Gemini berhenti menebak nama diri dan istilah khusus.
   Simpan sebagai profil supaya tidak perlu diketik ulang tiap minggu.
2. **Kualitas audio.** Satu suara jelas mengalahkan segala tuning prompt. Mic ruangan yang
   menangkap empat orang sekaligus akan menghasilkan transkrip berantakan, dan terjemahan
   tidak bisa memperbaiki transkrip yang sudah salah.
3. **Ambang jeda kalimat.** Pilih sesuai sumber suara: headset 0,8 dtk, rapat normal 1,5 dtk,
   mic ruangan 2,5 dtk. Makin longgar, makin utuh kalimatnya, makin lambat munculnya.

### Menangkap audio Zoom / Meet / Teams

**Tidak bisa langsung.** Web Speech API hanya menerima mikrofon dan tidak bisa disuapi
audio tab atau audio sistem — ini batasan browser, bukan sesuatu yang bisa diakali di kode
aplikasi ini. Dua jalan keluar, keduanya di level sistem operasi:

- **Virtual audio cable.** Pasang VB-CABLE atau VoiceMeeter (Windows) / BlackHole (macOS),
  arahkan output Zoom ke perangkat virtual itu, lalu pilih perangkat yang sama sebagai
  mikrofon default di pengaturan suara OS. Chrome akan "mendengar" audio rapat sebagai mic.
- **Speaker + mic ruangan.** Bunyikan rapat lewat speaker dan biarkan mic laptop menangkapnya.
  Paling gampang, paling jelek kualitasnya — pakai ambang jeda 2,5 dtk kalau memilih cara ini.

Kalau kebutuhan utamanya memang audio rapat online, pendekatan yang benar adalah mengganti
Web Speech API dengan STT berbasis API yang menerima `MediaStream` dari `getDisplayMedia`.
Itu perubahan arsitektur, bukan tuning — dan membatalkan keputusan "Jalur A" di `CLAUDE.md`.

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
  meeting.js     profil rapat: briefing + glossary tersimpan
  ui.js          render, status bar, export
  app.js         orkestrasi
docs/PLAN.md     rencana, keputusan teknis, dan isi prompt ke Gemini
CLAUDE.md        konteks project
```

## Deploy

GitHub Pages dari branch `main`, folder `/ (root)`. Tidak ada langkah build.
