// summary.js — ringkasan rapat dan action item dari transkrip yang sudah ada.
//
// Satu panggilan Gemini atas seluruh transkrip, di luar antrean terjemahan live,
// supaya tidak menahan kalimat yang sedang berjalan. Transkrip hasil pengenalan
// suara pasti mengandung salah dengar, jadi promptnya memberi tahu model tentang
// itu dan melarangnya mengarang hal yang tidak ada di transkrip.

import { CONFIG } from './config.js';
import { getActiveProfile } from './meeting.js';

/** Potong transkrip dari ujung awal kalau terlalu panjang untuk satu permintaan. */
function buildTranscriptText(rows) {
  const lines = rows.map((r) => {
    const tr = r.state === 'done' && r.translation ? r.translation : '';
    return tr ? `${r.jp}\n  → ${tr}` : r.jp;
  });

  let text = lines.join('\n');
  let truncated = false;
  if (text.length > CONFIG.SUMMARY_MAX_CHARS) {
    text = text.slice(-CONFIG.SUMMARY_MAX_CHARS);
    truncated = true;
  }
  return { text, truncated };
}

function buildPrompts(rows, targetName) {
  const { text, truncated } = buildTranscriptText(rows);
  const profile = getActiveProfile();

  const sys = [
    `Anda adalah notulis rapat profesional. Tulis seluruh keluaran dalam ${targetName}.`,
    'Aturan:',
    '- Transkrip di bawah berasal dari pengenalan suara otomatis dan PASTI mengandung salah dengar, kalimat terpotong, dan bagian yang hilang.',
    '- Tulis hanya apa yang benar-benar ada di transkrip. Jangan mengarang keputusan, angka, tenggat, atau nama yang tidak disebut.',
    '- Kalau sebuah bagian tidak jelas, tulis apa adanya sebagai poin yang perlu dikonfirmasi — jangan ditebak.',
    '- Nama orang, produk, dan istilah teknis dibiarkan seperti di transkrip.',
    '- Ringkas dan padat. Tanpa basa-basi pembuka atau penutup.',
    '',
    'Keluarkan Markdown dengan struktur persis ini, dan lewati bagian yang memang tidak ada isinya:',
    '',
    '## Ringkasan',
    'Tiga sampai enam kalimat tentang apa yang dibahas.',
    '',
    '## Keputusan',
    '- Keputusan yang benar-benar diambil. Kosongkan bagian ini kalau tidak ada.',
    '',
    '## Action item',
    '- [ ] Tindakan — PIC: <nama atau "belum ditentukan"> — Tenggat: <tanggal atau "belum ditentukan">',
    '',
    '## Perlu dikonfirmasi',
    '- Bagian yang transkripnya tidak jelas atau terpotong sehingga maknanya tidak pasti.',
  ].join('\n');

  const parts = [];
  if (profile && profile.briefing) {
    parts.push('Konteks rapat yang sudah diketahui sebelumnya:');
    parts.push(profile.briefing);
    parts.push('');
  }
  if (truncated) {
    parts.push('(Catatan: transkrip terlalu panjang, hanya bagian akhir yang disertakan.)');
    parts.push('');
  }
  parts.push('Transkrip rapat (baris sumber, lalu terjemahannya bila ada):');
  parts.push('---');
  parts.push(text);
  parts.push('---');

  return { sys, user: parts.join('\n') };
}

/** Jalankan ringkasan. Melempar TranslationError kalau gagal. */
export async function summarize(rows, translator) {
  const usable = rows.filter((r) => r.jp && r.jp.trim());
  if (usable.length < CONFIG.SUMMARY_MIN_ROWS) {
    throw new Error(`Transkrip masih terlalu pendek — minimal ${CONFIG.SUMMARY_MIN_ROWS} baris.`);
  }
  const { sys, user } = buildPrompts(usable, translator.targetName);
  const text = await translator.oneShot({ sys, user });
  if (!text) throw new Error('Gemini mengembalikan ringkasan kosong.');
  return text;
}

export { buildPrompts as _buildPrompts };
