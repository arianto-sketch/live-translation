# Live Translation

**Versi saat ini: `2026.09.28`** — tampil juga di pojok kanan bawah aplikasi. Kalau angkanya
berbeda, browser Anda masih memuat versi lama: tunggu deployment selesai, lalu hard refresh
(Ctrl+Shift+R).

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

3. Pilih **Bahasa sumber** (Jepang / Indonesia / English) dan bahasa targetnya, tekan **Mulai**,
   izinkan akses mikrofon, lalu bicara.

Tanpa API key aplikasi tetap berguna: transkripsi Jepang jalan, kolom terjemahan
dibiarkan kosong sampai key diisi (baris lama otomatis diterjemahkan setelah key masuk).

## Fitur

- Transkripsi live: hasil sementara abu-abu, hasil final dikunci jadi baris bertimestamp
- Auto-restart `SpeechRecognition` + watchdog, supaya tidak mati sendiri saat hening
- Terjemahan Gemini lewat satu antrean serial dengan exponential backoff untuk 429
- Bahasa sumber bisa dipilih (Jepang / Indonesia / English) dan diganti di tengah sesi
- Potongan kalimat digabung sampai utuh sebelum diterjemahkan — kualitas rapat jauh lebih baik daripada menerjemahkan per potongan
- Ambang jeda kalimat bisa diatur: 0,8 dtk (headset), 1,5 dtk (rapat), 2,5 dtk (mic ruangan)
- Konteks 1–2 kalimat sebelumnya **beserta terjemahannya** ikut dikirim, supaya istilah konsisten sepanjang rapat
- Briefing rapat dan glossary bisa disimpan sebagai **profil rapat** yang dipakai ulang tiap minggu
- **Ringkasan rapat + action item** dalam satu klik, bisa di-export `.md`
- **Koreksi transkrip**: klik dua kali baris sumber, perbaiki salah dengar, terjemahannya dihitung ulang
- Export `.txt` dan `.srt`, tombol Salin, transkrip pulih setelah refresh
- Auto-scroll yang berhenti sendiri saat Anda scroll ke atas
- Meter level mikrofon di status bar, dengan peringatan otomatis kalau mic senyap atau suaranya terlalu lemah
- Dark mode, ukuran font bisa diatur, semua teks antarmuka Bahasa Indonesia

## Rapat campur bahasa

**Web Speech API hanya mengenali satu bahasa per sesi.** Tidak ada mode multibahasa dan tidak ada
deteksi otomatis — kalau rapat Anda berisi peserta Jepang dan tim Indonesia yang bergantian bicara,
Anda harus mengganti **Bahasa sumber** di bar atas saat pembicaranya berganti. Kalau tidak, ucapan
bahasa Indonesia akan ditranskrip sebagai bunyi Jepang yang tidak berarti, lalu tetap diterjemahkan.

Sebagai jaring pengaman, aplikasi memeriksa aksara: setelah tiga baris beruntun yang tidak cocok
dengan bahasa sumber, muncul peringatan agar Anda menggantinya. Batasnya jujur — **Indonesia dan
Inggris sama-sama aksara latin**, jadi salah pilih di antara keduanya tidak bisa dideteksi.

Untuk rapat yang bolak-balik sangat cepat, cara paling praktis adalah menetapkan satu bahasa yang
paling banyak dipakai dan menerima bahwa giliran bahasa lain akan kacau.

## Diagnosa

Tombol **Diagnosa** memeriksa sembilan hal di browser Anda sendiri dalam satu klik: versi
aplikasi, browser, konteks aman, izin mikrofon, level suara mikrofon (bicaralah selama 3 detik
pengukuran), engine pengenalan suara, penyimpanan browser, koneksi Gemini, dan pelanggaran
Content Security Policy.

Ini yang tidak bisa dilakukan harness di `tests/` — di sana mikrofon dan engine pengenalan
suaranya tiruan. Kalau ada yang bermasalah, tekan **Salin hasil** dan kirimkan teksnya;
laporannya tidak memuat API key.

## Setelah rapat selesai

Tekan **Ringkas**. Seluruh transkrip dikirim sekali ke Gemini dan kembali sebagai Markdown berisi
Ringkasan, Keputusan, Action item (dengan PIC dan tenggat bila disebut), serta **Perlu dikonfirmasi**
untuk bagian yang transkripnya tidak jelas. Bisa disalin atau di-export `.md`.

Promptnya memberi tahu model bahwa transkrip berasal dari pengenalan suara dan melarangnya mengarang
keputusan, angka, atau nama yang tidak disebut — tapi ringkasan tetap hanya sebaik transkripnya.
**Baca ulang sebelum dikirim ke klien.**

Kalau ada nama yang salah dengar, perbaiki dulu: **klik dua kali** baris sumbernya, betulkan, tekan
Enter. Baris itu diterjemahkan ulang dan ditandai `diperbaiki`. Escape membatalkan.

## Dipakai untuk rapat

Kualitas terjemahan rapat ditentukan tiga hal, berurut dari yang paling berpengaruh:

1. **Isi briefing rapat.** Buka panel **Rapat**, tulis topik, nama peserta, nama produk, dan
   singkatan internal. Ini yang membuat Gemini berhenti menebak nama diri dan istilah khusus.
   Simpan sebagai profil supaya tidak perlu diketik ulang tiap minggu.
2. **Kualitas audio.** Satu suara jelas mengalahkan segala tuning prompt. Mic ruangan yang
   menangkap empat orang sekaligus akan menghasilkan transkrip berantakan, dan terjemahan
   tidak bisa memperbaiki transkrip yang sudah salah. Lihat meter level di status bar:
   selama masih tertulis `suara lemah` atau `mic senyap`, tidak ada gunanya menyalahkan terjemahan.
3. **Ambang jeda kalimat.** Pilih sesuai sumber suara: headset 0,8 dtk, rapat normal 1,5 dtk,
   mic ruangan 2,5 dtk. Makin longgar, makin utuh kalimatnya, makin lambat munculnya.

### Kalau mic terlalu jauh

Aplikasi ini tidak bisa membuat mic lebih peka: Web Speech API tidak memberi akses ke aliran
audionya, jadi tidak ada tuas gain, noise gate, atau AGC yang bisa dinaikkan dari kode.
Meter level di status bar hanya memberi tahu Anda keadaannya — perbaikannya di luar aplikasi:

| Cara | Catatan |
|---|---|
| Mic conference USB / speakerphone | Mic array omnidirectional yang memang dirancang untuk ruang rapat. Paling berpengaruh |
| Naikkan Microphone Boost | Windows: Settings → Sound → Recording → Properties → Levels, ada slider +10/+20 dB |
| Pastikan Chrome memakai mic yang benar | Ikon gembok di address bar → Microphone. Chrome sering memilih mic internal meski ada mic eksternal |

Arti label pada meter:

| Label | Artinya |
|---|---|
| `mic OK` | Level layak, transkripsi punya peluang bagus |
| `suara lemah` | Ada suara tapi terlalu kecil — mic kemungkinan terlalu jauh; transkripsi akan meleset |
| `mic senyap` | Tidak ada sinyal sama sekali — salah pilih perangkat, ter-mute, atau gain nol |
| `level tidak tersedia` | Pengukur level tidak bisa membuka mic. Arahkan kursor ke meter untuk melihat alasannya. Transkripsi sendiri **tidak** terpengaruh |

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

API key dikirim ke Google lewat header `x-goog-api-key`, bukan query string — query
string ikut tercatat di log proxy dan appliance TLS-inspection perusahaan.

Halaman memasang CSP ketat: `default-src 'none'`, script hanya dari origin sendiri, dan
`connect-src` hanya ke `generativelanguage.googleapis.com`. Artinya tidak ada script
pihak ketiga yang bisa dimuat untuk membaca API key Anda dari `localStorage`, dan tidak
ada data yang bisa dikirim ke host lain.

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
  mic-level.js   meter level mic untuk diagnosa audio
  translator.js  client Gemini + antrean serial + backoff
  glossary.js    istilah custom
  meeting.js     profil rapat: briefing + glossary tersimpan
  summary.js     ringkasan rapat + action item
  ui.js          render, status bar, export
  app.js         orkestrasi
docs/PLAN.md     rencana, keputusan teknis, dan isi prompt ke Gemini
CLAUDE.md        konteks project
```

## Test

```bash
npm install --no-save playwright-core
node tests/make-fixtures.mjs
tests/run.sh
```

Harness terpisah di `tests/` — aplikasinya sendiri tetap tanpa dependensi dan tanpa
build step. Detail dan aturan menambah test ada di `tests/README.md`.

## Deploy

GitHub Pages dari branch `main`, folder `/ (root)`. Tidak ada langkah build.
