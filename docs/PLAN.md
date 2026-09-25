# PLAN.md — Live Translation

Rencana kerja dan keputusan teknis. Konteks lengkap ada di `CLAUDE.md` di root.

## Tujuan

Satu halaman statis yang menangkap mikrofon, menampilkan transkrip bahasa Jepang
secara live di kolom kiri, dan terjemahan Indonesia/Inggris di kolom kanan.
Tanpa backend, tanpa build step, tanpa framework. Deploy ke GitHub Pages.

## Fase

| Fase | Isi | Definition of Done |
|---|---|---|
| 1 | Layout, Start/Stop, transkrip Jepang live, auto-restart STT, deteksi browser | Bicara Jepang → teks muncul <1 detik; diam 3 menit → masih mendengarkan |
| 2 | Field API key, `translator.js`, panel kanan, glossary, antrean + backoff | Terjemahan muncul <2 detik setelah kalimat selesai; internet putus → pesan jelas, bukan crash |
| 3 | Export `.txt`/`.srt`, persistensi, Clear, auto-scroll pintar, pembatasan DOM | Refresh → transkrip pulih; sesi panjang tidak bikin tab berat |

## Bagian yang paling rawan gagal

1. **`SpeechRecognition` mati sendiri.** Chrome menghentikan sesi saat hening,
   dan kadang mati tanpa memicu `onend`. Penanganan: satu instance dipakai ulang
   (handler dipasang sekali, tidak bocor), `onend` me-restart selama `isListening`
   masih true, ditambah **watchdog** 10 detik yang memaksa restart kalau tidak ada
   aktivitas apa pun selama 25 detik. Restart beruntun yang gagal kena backoff
   supaya tidak jadi loop kencang.
2. **`rec.start()` melempar `InvalidStateError`** kalau engine sebenarnya masih
   jalan. Ditangkap dan diabaikan — bukan alasan membuat instance baru.
3. **Rate limit free tier.** Semua panggilan lewat satu antrean serial dengan
   exponential backoff (1s → 32s) plus jitter, dan menghormati `retryDelay` dari
   body error Gemini kalau ada.
4. **Model ID Gemini berubah-ubah.** Tidak di-hardcode dari ingatan: aplikasi
   memanggil `ListModels` dengan API key user lalu memilih kandidat Flash pertama
   yang benar-benar ada di akun itu. `js/config.js` hanya menyimpan urutan
   preferensi + fallback. Kalau model 404, cache dihapus dan resolve diulang.
5. **Payload ditolak model tertentu.** `thinkingConfig` tidak dikenal model lama,
   dan sebagian model tidak menerima `systemInstruction`. Google membalas keduanya
   dengan 400 `Request contains an invalid argument.` yang generik — tidak menyebut
   field apa pun — jadi pencocokan pesan error tidak bisa dipakai. Payload
   diturunkan bertahap (penuh → tanpa `thinkingConfig` → tanpa `systemInstruction`,
   system prompt digabung ke isi pesan) sampai diterima, lalu tingkat yang berhasil
   disimpan di `localStorage` supaya tidak menebak ulang tiap kalimat.
6. **Teks hilang saat gagal.** Tidak boleh terjadi: baris gagal sementara diantre
   ulang di depan (urutan kalimat terjaga); gagal permanen tetap tampil dengan
   tombol "coba lagi".

## Prompt ke Gemini

System instruction (ringkas):

```
Anda adalah mesin penerjemah profesional dari bahasa Jepang ke {TARGET}.
Aturan keluaran:
- Keluarkan HANYA hasil terjemahan. Tanpa penjelasan, romaji, furigana, tanda kutip, atau label.
- Jangan menambah/mengurangi informasi, jangan merapikan isi pembicaraan.
- Pertahankan nada bicara (formal/kasual) sedekat mungkin dengan sumbernya.
- Istilah teknis, nama produk/perusahaan, dan singkatan Inggris dibiarkan apa adanya.
- Angka, satuan, tanggal, dan nama diri disalin persis.
- Kalau masukan bukan kalimat bermakna, kembalikan string kosong. Jangan mengarang.
[Glossary wajib: ...]
```

User content:

```
Konteks percakapan sebelumnya (JANGAN diterjemahkan ulang, hanya untuk menyambung makna):
1. {kalimat-2}
2. {kalimat-1}

Terjemahkan HANYA kalimat di antara penanda berikut:
<<<
{kalimat sekarang}
>>>
```

`generationConfig`: `temperature 0.2`, `topP 0.9`, `maxOutputTokens 1024`,
`thinkingConfig.thinkingBudget = 0` (dimatikan otomatis kalau model menolak
parameter itu — latensi lebih penting daripada reasoning untuk terjemahan kalimat pendek).

## Struktur modul

| File | Tanggung jawab tunggal |
|---|---|
| `js/config.js` | Semua konstanta: model kandidat, bahasa, ambang debounce, batas DOM |
| `js/storage.js` | Satu-satunya modul yang menyentuh `localStorage` |
| `js/mic-stt.js` | Pembungkus `SpeechRecognition` + auto-restart + watchdog |
| `js/mic-level.js` | Meter level mic lewat `getUserMedia` terpisah, murni untuk diagnosa |
| `js/translator.js` | Client Gemini, resolve model, antrean serial, backoff |
| `js/glossary.js` | Istilah custom + potongan prompt glossary |
| `js/meeting.js` | Profil rapat: briefing konteks, disimpan dan dipakai ulang |
| `js/summary.js` | Ringkasan rapat + action item dari transkrip yang sudah ada |
| `js/ui.js` | Render baris, status bar, banner, export `.txt`/`.srt` |
| `js/app.js` | Orkestrasi. Tidak ada logika render atau HTTP di sini |

## Segmentasi kalimat untuk rapat

Hasil `final` dari Web Speech API dipotong di tempat yang sembarangan — sering di tengah
kalimat saat pembicara menarik napas. Menerjemahkan potongan itu satu per satu menghasilkan
terjemahan yang janggal dan boros kuota. Karena itu potongan dikumpulkan dulu, dan sebuah
segmen dikirim kalau salah satu terpenuhi:

| Pemicu | Alasan |
|---|---|
| Berakhir `。！？` | Kalimat sudah utuh, tidak ada gunanya menunggu |
| Panjang ≥ `SEGMENT_MAX_CHARS` | Monolog tanpa titik tidak boleh ditahan tanpa batas |
| Hening ≥ ambang pilihan user | Pembicara berhenti; kirim apa adanya |
| User menekan Berhenti | Jangan ada teks tertinggal di buffer |

Segmen di bawah `SEGMENT_MIN_CHARS` dibuang: itu gumaman (`えー`, `はい`) yang tidak berguna
diterjemahkan dan tetap memakan kuota.

Ambang hening bisa diatur dari UI karena sumber audionya berbeda-beda: headset satu pembicara
butuh 0,8 detik, mic ruangan dengan beberapa pembicara butuh 2,5 detik agar kalimat tidak
terpotong di tengah jeda alami.

## Meter level mikrofon

Web Speech API tidak memberi akses ke audionya sama sekali, jadi tidak ada cara menaikkan gain
atau mematikan noise gate dari dalam aplikasi. Yang bisa dilakukan hanyalah **menunjukkan
keadaannya**, supaya user berhenti menebak apakah masalahnya di mic atau di terjemahan.

`mic-level.js` membuka stream `getUserMedia` kedua — hanya untuk diukur, tidak untuk
transkripsi — lalu menghitung RMS lewat `AnalyserNode`. `echoCancellation`,
`noiseSuppression`, dan `autoGainControl` sengaja dimatikan: AGC akan mengangkat suara yang
sebenarnya lemah dan justru menyembunyikan gejala yang ingin ditunjukkan.

| Ambang RMS | Label | Peringatan |
|---|---|---|
| < `MIC_SILENT_RMS` | `mic senyap` | setelah 8 detik tanpa sinyal |
| < `MIC_WEAK_RMS` | `suara lemah` | setelah 15 detik tanpa level layak |
| ≥ `MIC_WEAK_RMS` | `mic OK` | — |

Urutan perebutan mic penting: stream pengukur dibuka **sebelum** `SpeechRecognition` menyala,
karena Chrome bisa menolak permintaan kedua saat engine baru merebut perangkat. Kalau tetap
ditolak, ada satu kali coba ulang setelah 1,5 detik.

Kegagalan tidak pernah disembunyikan: meter tetap tampil dengan label `level tidak tersedia`
dan alasannya (`NotReadableError`, `NotFoundError`, dan sebagainya) di atribut `title`, plus
`console.warn`. Menyembunyikannya diam-diam adalah kesalahan versi pertama — fitur yang gunanya
memberi tahu keadaan mic tidak boleh justru lenyap tanpa penjelasan.

Satu hal lagi yang harus dijaga: peringatan level tidak boleh menimpa banner yang lebih penting — banner punya "pemilik" supaya izin ditolak dan API key
salah selalu menang.

## Antrean paralel dengan rem global

Antrean serial membuat terjemahan tertinggal jauh di belakang pembicaraan pada rapat panjang.
Sekarang `MAX_CONCURRENT` request boleh jalan bersamaan, tapi remnya **global**: kena 429 sekali
menyetel `pausedUntil` untuk semua jalur, bukan hanya jalur yang kena. Paralelisme yang tetap
menembak saat kuota ketat justru memperburuk keadaan.

Konsekuensinya konteks tidak bisa lagi dihitung saat diantre — terjemahan baris sebelumnya mungkin
belum selesai. Karena itu job membawa `getContext()` yang dipanggil saat payload disusun, bukan
array konteks yang sudah beku.

Baris yang gagal tetap kembali ke **depan** antrean, jadi urutan kalimat terjaga.

Paralelisme menambah tiga jebakan yang tidak ada pada antrean serial, semuanya ditutup:

| Jebakan | Penjagaan |
|---|---|
| Hasil dari teks lama mendarat setelah baris dikoreksi | tiap pengiriman membawa **generasi baris**; generasi basi dibuang |
| `clear()` tidak bisa membatalkan job yang sudah terbang | **epoch** dinaikkan; job epoch lama tidak mengantre ulang dan tidak menyalakan rem |
| Dua 400 bersamaan menaikkan tingkat kompatibilitas dua kali | tingkat dibandingkan dengan yang dipakai request itu sebelum dinaikkan |

`oneShot` untuk ringkasan berbagi rem yang sama dua arah: ikut menunggu saat antrean live
kena rate limit, dan 429-nya sendiri ikut mengerem antrean.

## Koreksi transkrip

Pengenalan suara paling sering salah pada nama diri, dan terjemahan tidak bisa memperbaiki transkrip
yang sudah salah. Klik dua kali sel sumber mengubahnya jadi `textarea`; Enter menyimpan dan
mengantrekan ulang terjemahan baris itu, Escape membatalkan, blur menyimpan. Baris yang diubah
ditandai `diperbaiki` pada timestamp-nya.

## Ringkasan rapat

Satu panggilan `translator.oneShot` di luar antrean live — ringkasan tidak boleh tersangkut di
belakang kalimat yang sedang berjalan, dan sebaliknya. Jalur ini tetap memakai resolusi model dan
tangga kompatibilitas payload yang sama.

Promptnya menyatakan terus terang bahwa transkrip berasal dari pengenalan suara dan pasti
mengandung salah dengar, melarang mengarang, dan meminta bagian **Perlu dikonfirmasi** untuk
bagian yang tidak jelas — lebih berguna daripada ringkasan yang terdengar yakin atas transkrip
yang rusak. Transkrip lebih panjang dari `SUMMARY_MAX_CHARS` dipotong dari awal, dan pemotongan itu
diberitahukan ke model.

## Bahasa sumber

Bahasa sumber dipilih user dan disimpan di settings; menggantinya menulis `rec.lang` lalu
menghentikan sesi yang sedang jalan supaya handler `onend` yang sudah ada menyalakannya kembali
dengan bahasa baru — tidak ada instance kedua, jadi tidak ada handler yang bocor.

Pilihan bahasa target selalu mengecualikan bahasa sumber; kalau keduanya bentrok setelah user
mengganti sumber, target dipindahkan otomatis.

Deteksi bahasa dilakukan lewat **aksara**, bukan API: sumber Jepang tanpa kana/kanji, atau sumber
latin yang justru memunculkan kana, dihitung sebagai ketidakcocokan. Tiga baris beruntun memicu
peringatan. Yang tidak bisa dilakukan cara ini: membedakan Indonesia dari Inggris, karena aksaranya
sama. Itu didokumentasikan di README daripada dipalsukan dengan heuristik kata yang rapuh.

Menjalankan dua `SpeechRecognition` dengan bahasa berbeda sekaligus sengaja tidak dicoba: belum
teruji, menggandakan pemakaian mic, dan kemungkinan besar ditolak Chrome.

## Ketahanan terhadap kegagalan penyimpanan dan pembatalan

Tiga kelas bug yang muncul dari review modul lama, semuanya soal "gagal diam-diam":

| Kelas | Penjagaan |
|---|---|
| `start()` yang masih menggantung tidak bisa dibatalkan flag boolean | `MicLevel` memakai token generasi; start yang dibatalkan melepaskan stream-nya sendiri dan tidak menyentuh state milik start yang lebih baru |
| Transkrip dipulihkan dengan state yang hanya bermakna saat sesi berjalan | `queued`/`translating`/`retrying` dinormalkan jadi `error` saat dibaca, jadi tombol "coba lagi" muncul; dengan API key, baris itu langsung diantre ulang |
| `localStorage` penuh berarti penyimpanan berhenti tanpa tanda | `setTranscript` menghapus entri lama dulu (menimpa tetap butuh ruang dua salinan), mencoba potongan makin kecil, lalu mengembalikan `false` dan user diberi tahu sekali per sesi |

Pola yang sama berlaku untuk `saveProfile`: melaporkan sukses dengan membaca ulang `localStorage`
membuat kegagalan quota tidak terlihat, jadi fungsinya mengembalikan profilnya sendiri atau `null`.

## Batasan yang tidak bisa dikode

Web Speech API hanya menerima **mikrofon**. `getDisplayMedia`/audio tab tidak bisa disuapkan
ke `SpeechRecognition`, jadi menangkap audio Zoom/Meet/Teams tidak mungkin dilakukan di dalam
aplikasi ini tanpa mengganti mesin STT-nya. Jalan keluarnya di level OS (virtual audio cable)
dan didokumentasikan di `README.md`, bukan di kode.

## Catatan layout

Dua kolom dibuat sebagai **satu grid dua kolom di dalam satu kontainer scroll**,
bukan dua panel terpisah. Konsekuensinya baris kiri dan kanan otomatis sejajar
per kalimat dan scroll-nya pasti sinkron tanpa kode sinkronisasi. Di bawah 720px
grid jatuh jadi satu kolom.

## Yang sengaja TIDAK dikerjakan

- Label pembicara / diarization — sudah diputuskan di `CLAUDE.md`.
- Backend proxy untuk API key. BYOK, key hanya di `localStorage` browser user.
- Dukungan Firefox/Safari. Dideteksi dan diberi peringatan eksplisit.
