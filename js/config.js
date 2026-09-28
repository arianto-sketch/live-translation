// config.js — satu-satunya tempat konstanta. Ubah di sini, bukan di file lain.

export const CONFIG = {
  // Naikkan setiap kali merge ke main. Ditampilkan di status bar dan di hasil
  // Diagnosa, supaya user bisa memastikan deploy terbaru sudah benar-benar live
  // tanpa menebak dari cache browser.
  APP_VERSION: '2026.09.28',

  // --- Bahasa ---
  // Web Speech API hanya mengenali SATU bahasa per sesi. Tidak ada mode
  // multibahasa: kalau pembicara berganti bahasa, bahasa sumber harus diganti
  // manual. `script` dipakai untuk mendeteksi ketidakcocokan aksara — satu-satunya
  // pemeriksaan bahasa yang bisa diandalkan tanpa memanggil API.
  LANGS: {
    ja: { code: 'ja-JP', label: 'Jepang', name: 'Jepang', native: '日本語', script: 'jp' },
    id: { code: 'id-ID', label: 'Indonesia', name: 'Bahasa Indonesia', native: 'Indonesia', script: 'latin' },
    en: { code: 'en-US', label: 'English', name: 'English', native: 'English', script: 'latin' },
  },
  DEFAULT_SOURCE: 'ja',
  // Aksara Jepang: hiragana, katakana, kanji. Dipakai dua arah — sumber Jepang
  // tanpa aksara ini, atau sumber latin yang justru memunculkannya, sama-sama
  // menandakan bahasa sumbernya salah pilih.
  JP_SCRIPT_RE: /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/,
  SCRIPT_MISMATCH_LIMIT: 3,   // baris tidak cocok berturut-turut sebelum memberi tahu

  // --- Speech-to-text ---
  STT_RESTART_DELAY_MS: 300,      // jeda sebelum restart otomatis setelah onend
  STT_RESTART_MAX_DELAY_MS: 5000, // batas atas saat restart beruntun gagal
  STT_RESTART_BURST_LIMIT: 8,     // restart cepat berturut-turut sebelum backoff

  // --- Gemini ---
  GEMINI_API_BASE: 'https://generativelanguage.googleapis.com/v1beta',

  // JANGAN percaya daftar ini sebagai kebenaran mutlak. Aplikasi memanggil
  // ListModels dengan API key user lalu memilih kandidat pertama yang benar-benar
  // tersedia di akun tersebut. Daftar ini hanya urutan preferensi + fallback
  // kalau ListModels gagal (offline/CORS). Urutan: paling murah & cepat dulu.
  GEMINI_MODEL_CANDIDATES: [
    'gemini-flash-lite-latest',
    'gemini-2.5-flash-lite',
    'gemini-flash-latest',
    'gemini-2.5-flash',
    'gemini-2.0-flash-lite',
    'gemini-2.0-flash',
  ],
  // Dipakai hanya kalau ListModels tidak bisa dihubungi sama sekali.
  GEMINI_MODEL_FALLBACK: 'gemini-2.5-flash-lite',
  // Pola model yang layak dipakai kalau tidak ada kandidat yang cocok.
  GEMINI_MODEL_PREFER_RE: /flash/i,
  GEMINI_MODEL_REJECT_RE: /(embedding|aqa|image|imagen|tts|audio|native-audio|live|vision|exp-\d|thinking)/i,

  // --- Level mikrofon ---
  // Ambang RMS, bukan desibel, supaya gampang dibandingkan langsung dengan
  // hasil pengukuran. Nilainya hasil kompromi: cukup rendah untuk tidak
  // salah menuduh mic mati, cukup tinggi untuk menangkap "terlalu jauh".
  MIC_LEVEL_INTERVAL_MS: 120,
  MIC_LEVEL_RETRY_MS: 1500,   // satu percobaan ulang; SpeechRecognition mungkin masih menguasai mic
  MIC_SILENT_RMS: 0.006,      // di bawah ini praktis tidak ada sinyal
  MIC_WEAK_RMS: 0.025,        // ada suara, tapi terlalu lemah untuk transkripsi andal
  MIC_GOOD_RMS: 0.08,         // level penuh pada bar
  MIC_SILENT_WARN_MS: 8000,   // hening total selama ini -> peringatan
  MIC_WEAK_WARN_MS: 15000,    // lemah terus selama ini -> peringatan

  // --- Segmentasi kalimat ---
  // Hasil final dari Web Speech API sering terpotong di tengah kalimat. Untuk
  // rapat, potongan itu digabung dulu sampai kalimatnya utuh supaya terjemahan
  // nyambung; kalimat utuh jauh lebih penting daripada menghemat satu detik.
  // Titik ASCII wajib ikut sejak bahasa sumber bisa latin; tanpa itu kalimat
  // Indonesia dan Inggris hanya terpicu oleh timer hening, bukan oleh titiknya.
  SENTENCE_END_RE: /[。．.！!？?]\s*$/,
  SEGMENT_SILENCE_OPTIONS: [800, 1500, 2500],
  SEGMENT_SILENCE_DEFAULT: 1500, // hening selambat ini -> kirim apa adanya
  SEGMENT_MAX_CHARS: 120,        // jangan menahan monolog panjang tanpa batas
  SEGMENT_MIN_CHARS: 4,          // lebih pendek dari ini hampir pasti gumaman

  // --- Antrean & retry ---
  MAX_CONCURRENT: 2,         // request terjemahan yang boleh jalan bersamaan
  MAX_ATTEMPTS: 5,           // percobaan per baris sebelum ditandai gagal permanen
  BACKOFF_BASE_MS: 1000,     // 1s, 2s, 4s, 8s, 16s (+ jitter)
  BACKOFF_MAX_MS: 32000,
  REQUEST_TIMEOUT_MS: 20000,
  CONTEXT_LINES: 2,          // jumlah kalimat sebelumnya yang dikirim sebagai konteks

  // --- Diagnosa ---
  DIAG_MIC_SAMPLE_MS: 3000,   // jendela ukur level; user diminta bicara selama itu
  DIAG_STT_TIMEOUT_MS: 4000,  // batas tunggu engine pengenalan suara menyala

  // --- Ringkasan rapat ---
  SUMMARY_MIN_ROWS: 3,
  SUMMARY_MAX_CHARS: 60000,   // potong dari awal kalau transkrip lebih panjang

  // --- UI & penyimpanan ---
  MAX_DOM_ROWS: 500,         // baris di DOM; sisanya tetap ada di memori untuk export
  MAX_STORED_ROWS: 2000,     // baris yang disimpan di localStorage
  AUTOSCROLL_THRESHOLD_PX: 60,
  SAVE_DEBOUNCE_MS: 1500,
  SRT_MIN_DURATION_MS: 1200,
  SRT_MAX_DURATION_MS: 7000,

  DEFAULT_TARGET: 'id',
  FONT_SIZES: [14, 16, 18, 22, 26],
  DEFAULT_FONT_SIZE: 18,
};

export const STORAGE_KEYS = {
  API_KEY: 'lt.apiKey',
  SETTINGS: 'lt.settings',
  TRANSCRIPT: 'lt.transcript',
  GLOSSARY: 'lt.glossary',
  MODEL: 'lt.resolvedModel',
  MODE: 'lt.payloadMode',
  MEETINGS: 'lt.meetings',
  SUMMARY: 'lt.summary',
};
