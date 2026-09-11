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
| `js/translator.js` | Client Gemini, resolve model, antrean serial, backoff |
| `js/glossary.js` | Istilah custom + potongan prompt glossary |
| `js/ui.js` | Render baris, status bar, banner, export `.txt`/`.srt` |
| `js/app.js` | Orkestrasi. Tidak ada logika render atau HTTP di sini |

## Catatan layout

Dua kolom dibuat sebagai **satu grid dua kolom di dalam satu kontainer scroll**,
bukan dua panel terpisah. Konsekuensinya baris kiri dan kanan otomatis sejajar
per kalimat dan scroll-nya pasti sinkron tanpa kode sinkronisasi. Di bawah 720px
grid jatuh jadi satu kolom.

## Yang sengaja TIDAK dikerjakan

- Label pembicara / diarization — sudah diputuskan di `CLAUDE.md`.
- Backend proxy untuk API key. BYOK, key hanya di `localStorage` browser user.
- Dukungan Firefox/Safari. Dideteksi dan diberi peringatan eksplisit.
