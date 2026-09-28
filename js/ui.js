// ui.js — semua sentuhan ke DOM: render baris, status bar, banner, export.
// Tidak ada alert() di sini maupun di mana pun.

import { CONFIG } from './config.js';

export const els = {};

export function bindElements() {
  const ids = [
    'unsupported', 'btnToggle', 'btnToggleLabel', 'selSource', 'selTarget', 'selFont', 'inpKey',
    'btnKeyShow', 'btnMeeting', 'btnSummary', 'btnCopy', 'btnTxt', 'btnSrt', 'btnClear',
    'summaryPanel', 'summaryText', 'summaryStatus', 'btnSummaryCopy', 'btnSummaryMd', 'btnSummaryClose',
    'btnDiag', 'diagPanel', 'diagStatus', 'diagList', 'btnDiagRun', 'btnDiagCopy', 'btnDiagClose',
    'selSilence', 'meetingPanel', 'selProfile', 'inpProfileName', 'btnProfileSave',
    'btnProfileNew', 'btnProfileDelete', 'meetingHint', 'txtBriefing', 'txtGlossary', 'banner',
    'scroller', 'rows', 'interimRow', 'interimText', 'empty', 'btnJump',
    'status', 'meta', 'headTarget', 'headSource', 'levelWrap', 'levelFill', 'levelText',
  ];
  ids.forEach((id) => { els[id] = document.getElementById(id); });
}

/* ---------- Waktu ---------- */

const pad = (n, len = 2) => String(n).padStart(len, '0');

export function clockTime(ts) {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function srtTime(ms) {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3600000);
  const m = Math.floor(clamped / 60000) % 60;
  const s = Math.floor(clamped / 1000) % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(clamped % 1000, 3)}`;
}

/* ---------- Auto-scroll ---------- */

let stickToBottom = true;

export function isStuck() { return stickToBottom; }

export function initAutoScroll() {
  els.scroller.addEventListener('scroll', () => {
    const { scrollTop, scrollHeight, clientHeight } = els.scroller;
    const atBottom = scrollHeight - scrollTop - clientHeight <= CONFIG.AUTOSCROLL_THRESHOLD_PX;
    stickToBottom = atBottom;
    els.btnJump.hidden = atBottom;
  }, { passive: true });

  els.btnJump.addEventListener('click', () => {
    stickToBottom = true;
    els.btnJump.hidden = true;
    scrollToBottom(true);
  });
}

export function scrollToBottom(force = false) {
  if (!force && !stickToBottom) return;
  els.scroller.scrollTop = els.scroller.scrollHeight;
}

/* ---------- Render baris ---------- */

function renderTarget(row) {
  if (row.state === 'done') return { text: row.translation || '—', cls: '' };
  if (row.state === 'error') return { text: `⚠ ${row.error || 'Gagal menerjemahkan'}`, cls: 'dst-error', retry: true };
  if (row.state === 'off') return { text: '', cls: '' };
  if (row.state === 'translating') return { text: '⏳ menerjemahkan…', cls: 'dst-pending' };
  if (row.state === 'retrying') return { text: '⏳ mencoba lagi…', cls: 'dst-pending' };
  return { text: '⏳ antre…', cls: 'dst-pending' };
}

function fillTargetCell(cell, row) {
  const { text, cls, retry } = renderTarget(row);
  cell.className = `cell cell-dst ${cls}`.trim();
  cell.textContent = '';
  // Penyeimbang tinggi timestamp di kolom kiri, supaya baris kiri dan kanan sejajar.
  const ghost = document.createElement('span');
  ghost.className = 'ts ts-ghost';
  ghost.textContent = '\u00a0';
  cell.appendChild(ghost);
  cell.appendChild(document.createTextNode(text));
  if (retry) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-retry';
    btn.textContent = 'coba lagi';
    btn.dataset.retry = row.id;
    cell.appendChild(btn);
  }
}

function fillSourceCell(cell, row) {
  cell.className = 'cell cell-src';
  cell.title = 'Klik dua kali untuk memperbaiki transkrip';
  cell.textContent = '';
  const ts = document.createElement('span');
  ts.className = 'ts';
  ts.textContent = clockTime(row.startedAt) + (row.edited ? ' · diperbaiki' : '');
  cell.appendChild(ts);
  cell.appendChild(document.createTextNode(row.jp));
}

function buildRowNode(row) {
  const node = document.createElement('div');
  node.className = 'row';
  node.dataset.id = row.id;

  const src = document.createElement('div');
  fillSourceCell(src, row);

  const dst = document.createElement('div');
  fillTargetCell(dst, row);

  node.append(src, dst);
  return node;
}

/** Ganti sel sumber jadi editor. Enter menyimpan, Escape membatalkan, blur menyimpan. */
export function beginEdit(node, row, { onSave, onCancel } = {}) {
  const cell = node.firstElementChild;
  if (cell.querySelector('textarea')) return;

  const ts = cell.firstElementChild.cloneNode(true);
  cell.textContent = '';
  cell.appendChild(ts);

  const area = document.createElement('textarea');
  area.className = 'row-editor';
  area.value = row.jp;
  area.rows = Math.max(1, Math.ceil(row.jp.length / 48));
  cell.appendChild(area);

  let settled = false;
  const finish = (fn, value) => {
    if (settled) return;
    settled = true;
    fn(value);
  };

  area.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      finish(onSave, area.value);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(onCancel);
    }
  });
  area.addEventListener('blur', () => finish(onSave, area.value));

  area.focus();
  area.select();
}

/** Kembalikan sel sumber ke tampilan biasa. */
export function updateRowSource(row) {
  const node = els.rows.querySelector(`[data-id="${row.id}"]`);
  if (node) fillSourceCell(node.firstElementChild, row);
}

export function appendRow(row) {
  els.empty.hidden = true;
  els.rows.appendChild(buildRowNode(row));
  trimDom();
  scrollToBottom();
}

export function updateRow(row) {
  const node = els.rows.querySelector(`[data-id="${row.id}"]`);
  if (!node) return; // sudah dibuang dari DOM; datanya tetap aman di memori
  fillTargetCell(node.lastElementChild, row);
}

export function renderAll(rows) {
  els.rows.textContent = '';
  const visible = rows.slice(-CONFIG.MAX_DOM_ROWS);
  const frag = document.createDocumentFragment();
  visible.forEach((r) => frag.appendChild(buildRowNode(r)));
  els.rows.appendChild(frag);
  els.empty.hidden = rows.length > 0;
  scrollToBottom(true);
}

/** Sesi panjang: DOM dibatasi, data lengkap tetap dipegang app.js untuk export. */
function trimDom() {
  while (els.rows.childElementCount > CONFIG.MAX_DOM_ROWS) {
    els.rows.removeChild(els.rows.firstElementChild);
  }
}

export function setInterim(text) {
  const has = Boolean(text && text.trim());
  els.interimRow.hidden = !has;
  els.interimText.textContent = text || '';
  if (has) {
    els.empty.hidden = true;
    scrollToBottom();
  }
}

/* ---------- Diagnosa ---------- */

const DIAG_MARK = { ok: '✓', warn: '⚠', fail: '✕', skip: '–', pending: '…' };

/** Render daftar hasil diagnosa. Semua teks lewat textContent — detail bisa berisi nama perangkat. */
export function renderDiagnostics(results) {
  els.diagList.textContent = '';
  for (const r of results) {
    const li = document.createElement('li');
    li.className = `diag-${r.status}`;
    const mark = document.createElement('span');
    mark.className = 'diag-mark';
    mark.textContent = DIAG_MARK[r.status] || '?';
    const name = document.createElement('span');
    name.className = 'diag-name';
    name.textContent = r.name;
    const detail = document.createElement('span');
    detail.className = 'diag-detail';
    detail.textContent = r.detail;
    li.append(mark, name, detail);
    els.diagList.appendChild(li);
  }
}

/* ---------- Status & banner ---------- */

export function setStatus(text, kind = '') {
  els.status.textContent = text;
  els.status.className = `status${kind ? ` is-${kind}` : ''}`;
}

/** Meter level mic. `grade`: 'ok' | 'weak' | 'silent' | 'na'. */
export function setLevel({ visible, ratio = 0, grade = 'silent', label = '', title = '' } = {}) {
  els.levelWrap.hidden = !visible;
  els.levelWrap.title = title;
  if (!visible) return;
  els.levelFill.style.width = `${Math.round(Math.min(1, Math.max(0, ratio)) * 100)}%`;
  els.levelFill.className = `level-fill${grade === 'ok' ? '' : ` is-${grade}`}`;
  els.levelText.textContent = label;
  els.levelText.className = `level-text${grade === 'ok' ? '' : ' is-weak'}`;
}

export function setMeta(text) {
  els.meta.textContent = text || '';
}

export function showBanner(html, kind = 'info') {
  els.banner.innerHTML = html;
  els.banner.className = `banner banner-${kind}`;
  els.banner.hidden = false;
}

export function hideBanner() {
  els.banner.hidden = true;
  els.banner.textContent = '';
}

/* ---------- Export ---------- */

function download(filename, content, mime) {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const stamp = () => {
  const d = new Date();
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
};

export function buildTxt(rows) {
  return rows
    .map((r) => {
      const head = `[${clockTime(r.startedAt)}] ${r.jp}`;
      const tr = r.state === 'done' && r.translation ? r.translation : '(belum diterjemahkan)';
      return `${head}\n           ${tr}`;
    })
    .join('\n\n');
}

export function buildSrt(rows) {
  if (!rows.length) return '';
  const zero = rows[0].startedAt;
  return rows
    .map((r, i) => {
      const start = r.startedAt - zero;
      const next = rows[i + 1] ? rows[i + 1].startedAt - zero : Infinity;
      const natural = Math.max((r.endedAt || r.startedAt) - zero, start + CONFIG.SRT_MIN_DURATION_MS);
      const end = Math.min(natural, start + CONFIG.SRT_MAX_DURATION_MS, next - 1);
      const tr = r.state === 'done' && r.translation ? r.translation : '';
      const body = tr ? `${r.jp}\n${tr}` : r.jp;
      return `${i + 1}\n${srtTime(start)} --> ${srtTime(Math.max(end, start + 500))}\n${body}\n`;
    })
    .join('\n');
}

export const exportTxt = (rows) => download(`transkrip-${stamp()}.txt`, buildTxt(rows), 'text/plain');
export const exportMd = (text) => download(`ringkasan-rapat-${stamp()}.md`, text, 'text/markdown');
export const exportSrt = (rows) => download(`transkrip-${stamp()}.srt`, buildSrt(rows), 'application/x-subrip');

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export async function copyAll(rows) {
  const text = buildTxt(rows);
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
