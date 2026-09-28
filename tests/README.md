# tests

Harness verifikasi untuk `live-translation`. **Bukan bagian dari aplikasi** —
aplikasinya tetap tanpa build step dan tanpa dependensi, sesuai keputusan di
`CLAUDE.md`. Harness ini hidup terpisah dan hanya dipakai saat mengubah kode.

## Menjalankan

```bash
npm install --no-save playwright-core     # sekali saja
node tests/make-fixtures.mjs              # membuat berkas WAV untuk uji meter
tests/run.sh
```

`run.sh` menyalakan `python3 -m http.server` sendiri kalau port 8000 belum hidup.

| Variabel | Guna |
|---|---|
| `CHROMIUM` | Path binary Chromium kalau Playwright tidak menemukannya sendiri |
| `BASE` | Alamat yang diuji, default `http://localhost:8000` |
| `PORT` | Port untuk server yang dinyalakan otomatis |

`BASE` itu yang membuat harness ini berguna untuk **validasi**: arahkan ke
salinan kode lama untuk memastikan sebuah test benar-benar gagal di sana.
Test regresi yang lulus di kode sebelum perbaikan tidak membuktikan apa pun.

Jebakan yang sudah dua kali terjadi di sini: **pastikan yang memblokir memang kode
Anda, bukan lingkungan ujinya.** Versi pertama suite `csp` "lulus" di kode tanpa CSP
sama sekali, karena host probe-nya diblokir proxy jaringan, bukan oleh CSP. Perbaikannya
membuat host itu bisa dijangkau lewat `page.route` lebih dulu.

## Isi

| Suite | Yang diuji |
|---|---|
| `app-flow` | Alur utama: mulai/berhenti, interim→final, rate limit, export, persistensi, izin mic ditolak, browser tanpa Web Speech API |
| `language` | Bahasa sumber bisa diganti, restart engine, opsi target, peringatan ketidakcocokan aksara |
| `mic-level` | Meter level dengan perangkat audio palsu: senyap / lemah / normal / izin ditolak |
| `gemini-payload` | Tangga kompatibilitas payload saat model menolak `thinkingConfig` atau `systemInstruction` |
| `prompt-content` | Isi prompt yang benar-benar terkirim: briefing, glossary, konteks kalimat sebelumnya |
| `summary` | Ringkasan rapat: prompt, panel, export `.md`, transkrip pendek, API menolak |
| `edit-queue` | Koreksi transkrip dan antrean paralel dengan rem rate limit global |
| `review-fixes` | Regresi untuk temuan review: pemisah kata latin, hasil basi, pembatalan antrean |
| `robustness` | Kebocoran stream mic, state basi setelah engine mati, kegagalan `localStorage` |
| `csp` | CSP benar-benar menolak script inline, script CDN, dan koneksi ke host selain Gemini |
| `diagnostics` | Tombol Diagnosa: status tiap pemeriksaan sesuai keadaan, laporan tersalin tanpa API key, satu kegagalan tidak menghentikan sisanya |

## Cara kerjanya

Tidak ada mikrofon dan tidak ada panggilan API sungguhan:

- `SpeechRecognition` diganti implementasi tiruan lewat `addInitScript`, sehingga
  hasil interim dan final bisa dipicu tepat waktu dari test.
- Permintaan ke `generativelanguage.googleapis.com` dicegat `page.route`, jadi
  isi prompt bisa diperiksa dan respons 429/400/403 bisa dipalsukan.
- Uji meter level memakai perangkat audio palsu Chromium
  (`--use-file-for-fake-audio-capture`) dengan berkas WAV yang dibuat
  `make-fixtures.mjs`.

Konsekuensinya jelas dan harus diingat: **perilaku `SpeechRecognition` asli di
Chrome tidak pernah teruji di sini**. Checklist manual di `CLAUDE.md` tetap wajib.
