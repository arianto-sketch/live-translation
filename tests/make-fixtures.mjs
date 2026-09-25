// Membuat berkas WAV untuk menguji meter level mic.
// Tanpa dependensi — header WAV ditulis manual.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const RATE = 48000;
const SECONDS = 40;
const FREQ = 300;

function wav(amplitude) {
  const frames = SECONDS * RATE;
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i += 1) {
    data.writeInt16LE(Math.round(amplitude * 32767 * Math.sin((2 * Math.PI * FREQ * i) / RATE)), i * 2);
  }

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);      // ukuran blok fmt
  header.writeUInt16LE(1, 20);       // PCM
  header.writeUInt16LE(1, 22);       // mono
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28); // byte per detik
  header.writeUInt16LE(2, 32);       // block align
  header.writeUInt16LE(16, 34);      // bit per sample
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

mkdirSync(DIR, { recursive: true });
for (const [name, amp] of [['silent', 0], ['weak', 0.015], ['loud', 0.3]]) {
  writeFileSync(join(DIR, `${name}.wav`), wav(amp));
  console.log(`fixtures/${name}.wav`);
}
