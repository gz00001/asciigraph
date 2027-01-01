'use strict';

/* Asciigraph: photo to ASCII art, entirely client-side. */

const RAMPS = {
  standard: ' .:-=+*#%@',
  detailed: " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
  blocks: ' ░▒▓█',
};
const MODES = ['ink', 'colour', 'paper'];
const DEFAULTS = {
  cols: 120, ramp: 'standard', custom: ' .oO@', mode: 'ink',
  brightness: 0, contrast: 0, levels: true, dither: false, invert: false,
};
const LIMITS = { cols: [32, 260], brightness: [-100, 100], contrast: [-100, 100] };
const MAX_SOURCE = 1600; // longest side kept in memory after decoding

const $ = (sel) => document.querySelector(sel);
const stage = $('#stage');
const printEl = $('#print');
const form = $('#settings');
const fileInput = $('#file');
const toastEl = $('#toast');

let source = null;   // { image: canvas, width, height, name }
let result = null;   // { cols, rows, lines, colors }
let sampleCache = null; // { key, data }
let charRatio = 0.6; // advance width of one mono glyph, in em
let frame = 0;

/* ── settings and URL state ───────────────────────────── */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function readSettings() {
  const f = form.elements;
  return {
    cols: +f.cols.value,
    ramp: f.ramp.value,
    custom: f.custom.value,
    mode: f.mode.value,
    brightness: +f.brightness.value,
    contrast: +f.contrast.value,
    levels: f.levels.checked,
    dither: f.dither.checked,
    invert: f.invert.checked,
  };
}

function writeSettings(s) {
  const f = form.elements;
  f.cols.value = s.cols;
  f.ramp.value = s.ramp;
  f.custom.value = s.custom;
  f.mode.value = s.mode;
  f.brightness.value = s.brightness;
  f.contrast.value = s.contrast;
  f.levels.checked = s.levels;
  f.dither.checked = s.dither;
  f.invert.checked = s.invert;
}

function settingsFromHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const s = { ...DEFAULTS };
  if (!p.has('cols') && window.matchMedia('(max-width: 40rem)').matches) s.cols = 80;
  for (const key of Object.keys(DEFAULTS)) {
    if (!p.has(key)) continue;
    const raw = p.get(key);
    const def = DEFAULTS[key];
    if (typeof def === 'boolean') s[key] = raw === '1';
    else if (typeof def === 'number') {
      const n = Number(raw);
      if (Number.isFinite(n)) s[key] = clamp(Math.round(n), ...LIMITS[key]);
    } else s[key] = raw;
  }
  if (!(s.ramp in RAMPS) && s.ramp !== 'custom') s.ramp = DEFAULTS.ramp;
  if (!MODES.includes(s.mode)) s.mode = DEFAULTS.mode;
  s.custom = s.custom.slice(0, 96);
  return s;
}

function settingsToHash(s) {
  const p = new URLSearchParams();
  for (const [key, def] of Object.entries(DEFAULTS)) {
    if (s[key] === def) continue;
    if (key === 'custom' && s.ramp !== 'custom') continue;
    p.set(key, typeof def === 'boolean' ? (s[key] ? '1' : '0') : String(s[key]));
  }
  const hash = p.toString();
  history.replaceState(null, '', hash ? `#${hash}` : location.pathname + location.search);
}

function rampOf(s) {
  if (s.ramp === 'custom') {
    const chars = Array.from(s.custom.replace(/[\r\n\t]/g, ''));
    return chars.length >= 2 ? chars : [' ', ...(chars.length ? chars : ['@'])];
  }
  return Array.from(RAMPS[s.ramp]);
}

function syncControls(s) {
  $('#cols-out').value = `${s.cols} columns`;
  $('#brightness-out').value = signed(s.brightness);
  $('#contrast-out').value = signed(s.contrast);
  $('#custom-wrap').hidden = s.ramp !== 'custom';
  $('#ramp-preview').textContent = rampOf(s).join(' ');
}

const signed = (n) => (n > 0 ? `+${n}` : String(n));

/* ── image loading ────────────────────────────────────── */

function setState(state) {
  stage.dataset.state = state;
  const ready = state === 'full';
  for (const b of document.querySelectorAll('[data-action="copy"], [data-action="image"], [data-action="txt"], [data-action="html"], [data-action="png"]')) b.disabled = !ready;
}

function showError(message) {
  $('#error-text').textContent = message;
  setState('error');
}

function decodeWithImg(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}

// Downscale by halving steps so a large photo averages cleanly instead of aliasing.
function downscale(image, srcW, srcH, targetW, targetH) {
  let cur = image, w = srcW, h = srcH;
  while (w / 2 >= targetW && h / 2 >= targetH) {
    const nw = Math.max(targetW, Math.floor(w / 2));
    const nh = Math.max(targetH, Math.floor(h / 2));
    const c = document.createElement('canvas');
    c.width = nw; c.height = nh;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cur, 0, 0, w, h, 0, 0, nw, nh);
    cur = c; w = nw; h = nh;
  }
  const out = document.createElement('canvas');
  out.width = targetW; out.height = targetH;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, 0, 0, w, h, 0, 0, targetW, targetH);
  return out;
}

function prepareSource(image, width, height, name) {
  const scale = Math.min(1, MAX_SOURCE / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  return { image: downscale(image, width, height, w, h), width, height, name };
}

async function loadBlob(blob, name) {
  if (!blob) return;
  if (blob.type && !blob.type.startsWith('image/')) {
    showError(`“${name}” is not an image. Choose a JPEG, PNG, WebP or GIF.`);
    return;
  }
  let shownAt = 0;
  const timer = setTimeout(() => { shownAt = performance.now(); setState('loading'); }, 150);
  try {
    let image, width, height;
    try {
      image = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      width = image.width; height = image.height;
    } catch {
      image = await decodeWithImg(blob);
      width = image.naturalWidth; height = image.naturalHeight;
    }
    if (!width || !height) throw new Error('empty');
    source = prepareSource(image, width, height, name);
    if (image.close) image.close();
    sampleCache = null;
  } catch {
    clearTimeout(timer);
    showError('It could not be read as an image. Try a JPEG, PNG, WebP or GIF. HEIC photos open only in Safari.');
    return;
  }
  clearTimeout(timer);
  if (shownAt) {
    const wait = 300 - (performance.now() - shownAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  render();
  setState('full');
  fitPrint();
}

function makeTestImage() {
  const W = 1200, H = 900;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');

  const sky = g.createLinearGradient(0, 0, 0, H * 0.62);
  sky.addColorStop(0, '#07080a');
  sky.addColorStop(1, '#2c3138');
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H * 0.62);

  const floor = g.createLinearGradient(0, H * 0.62, 0, H);
  floor.addColorStop(0, '#3d3632');
  floor.addColorStop(1, '#070605');
  g.fillStyle = floor;
  g.fillRect(0, H * 0.62, W, H * 0.38);

  const shadow = (x, y, rx, ry, a) => {
    g.save();
    g.filter = 'blur(18px)';
    g.fillStyle = `rgba(0,0,0,${a})`;
    g.beginPath();
    g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    g.fill();
    g.restore();
  };
  const sphere = (x, y, r, stops) => {
    const grad = g.createRadialGradient(x - r * 0.38, y - r * 0.42, r * 0.04, x, y, r);
    stops.forEach(([o, col]) => grad.addColorStop(o, col));
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  };

  shadow(950, 640, 120, 22, 0.55);
  sphere(930, 560, 92, [[0, '#e6fbf7'], [0.3, '#5fb3aa'], [0.75, '#1d4f4a'], [1, '#081a18']]);
  shadow(620, 700, 300, 48, 0.7);
  sphere(560, 430, 260, [[0, '#fff6e6'], [0.22, '#f2a75a'], [0.68, '#8c3f16'], [1, '#160803']]);
  return c;
}

/* ── conversion ───────────────────────────────────────── */

function sample(cols, rows) {
  const key = `${cols}x${rows}`;
  if (sampleCache && sampleCache.key === key) return sampleCache.data;
  const canvas = downscale(source.image, source.image.width, source.image.height, cols, rows);
  const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, cols, rows).data;
  sampleCache = { key, data };
  return data;
}

function convert(s) {
  const ramp = rampOf(s);
  const levels = ramp.length - 1;
  const cols = s.cols;
  const rows = Math.max(1, Math.round(cols * (source.height / source.width) * charRatio));
  const data = sample(cols, rows);
  const n = cols * rows;

  const lum = new Float32Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const a = data[o + 3] / 255;
    const l = ((0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]) / 255) * a;
    lum[i] = l;
    hist[Math.min(255, (l * 255) | 0)]++;
  }

  // Auto levels: stretch the 1st to 99th percentile across the full range.
  let lo = 0, hi = 1;
  if (s.levels) {
    let acc = 0, loBin = 0, hiBin = 255;
    const cutLo = n * 0.01, cutHi = n * 0.99;
    for (let b = 0; b < 256; b++) { acc += hist[b]; if (acc > cutLo) { loBin = b; break; } }
    acc = 0;
    for (let b = 0; b < 256; b++) { acc += hist[b]; if (acc >= cutHi) { hiBin = b; break; } }
    if (hiBin - loBin > 12) { lo = loBin / 255; hi = (hiBin + 1) / 255; }
  }

  const k = s.contrast / 100;
  const gain = k >= 0 ? 1 / (1 - k * 0.92) : 1 + k * 0.9;
  const lift = (s.brightness / 100) * 0.6;
  // On a dark ground, bright pixels take dense glyphs; on paper, dark ones do.
  const flip = (s.mode === 'paper') !== s.invert;

  const v = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let x = (lum[i] - lo) / (hi - lo);
    x = (x - 0.5) * gain + 0.5 + lift;
    x = clamp(x, 0, 1);
    v[i] = flip ? 1 - x : x;
  }

  const idx = new Uint16Array(n);
  if (s.dither && levels > 0) {
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const old = clamp(v[i], 0, 1);
        const q = Math.round(old * levels);
        idx[i] = q;
        const err = old - q / levels;
        if (x + 1 < cols) v[i + 1] += err * 7 / 16;
        if (y + 1 < rows) {
          if (x > 0) v[i + cols - 1] += err * 3 / 16;
          v[i + cols] += err * 5 / 16;
          if (x + 1 < cols) v[i + cols + 1] += err * 1 / 16;
        }
      }
    }
  } else {
    for (let i = 0; i < n; i++) idx[i] = Math.round(v[i] * levels);
  }

  const lines = new Array(rows);
  for (let y = 0; y < rows; y++) {
    let line = '';
    for (let x = 0; x < cols; x++) line += ramp[idx[y * cols + x]];
    lines[y] = line;
  }

  let colors = null;
  if (s.mode === 'colour') {
    colors = new Uint8ClampedArray(n * 3);
    for (let i = 0; i < n; i++) {
      // Lift each colour toward the adjusted brightness so dim regions stay legible.
      const o = i * 4;
      const target = clamp((((lum[i] - lo) / (hi - lo)) - 0.5) * gain + 0.5 + lift, 0, 1);
      const scale = clamp(lum[i] > 0.004 ? target / lum[i] : 1, 0.6, 2.4);
      colors[i * 3] = data[o] * scale;
      colors[i * 3 + 1] = data[o + 1] * scale;
      colors[i * 3 + 2] = data[o + 2] * scale;
    }
  }

  return { cols, rows, lines, colors };
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeChar = (ch) => ESC[ch] || ch;
const hex = (n) => (n >> 3 << 3).toString(16).padStart(2, '0');

function colourHTML(r) {
  const out = [];
  for (let y = 0; y < r.rows; y++) {
    const chars = Array.from(r.lines[y]);
    let run = '', runColour = '';
    for (let x = 0; x < r.cols; x++) {
      const i = (y * r.cols + x) * 3;
      const ch = chars[x];
      const colour = ch === ' ' ? runColour : `#${hex(r.colors[i])}${hex(r.colors[i + 1])}${hex(r.colors[i + 2])}`;
      if (colour !== runColour && run) {
        out.push(runColour ? `<span style="color:${runColour}">${run}</span>` : run);
        run = '';
      }
      runColour = colour;
      run += escapeChar(ch);
    }
    if (run) out.push(runColour ? `<span style="color:${runColour}">${run}</span>` : run);
    if (y < r.rows - 1) out.push('\n');
  }
  return out.join('');
}

/* ── rendering ────────────────────────────────────────── */

function render() {
  if (!source) return;
  const s = readSettings();
  result = convert(s);
  if (s.mode === 'colour') printEl.innerHTML = colourHTML(result);
  else printEl.textContent = result.lines.join('\n');
  stage.dataset.mode = s.mode;
  printEl.setAttribute('aria-label', `ASCII art of ${source.name}, ${result.cols} by ${result.rows} characters`);
  $('#s-cols').textContent = result.cols.toLocaleString();
  $('#s-rows').textContent = result.rows.toLocaleString();
  $('#s-chars').textContent = (result.cols * result.rows).toLocaleString();
  $('#s-src').textContent = `${source.width} × ${source.height}`;
  fitPrint();
}

function scheduleRender() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(render);
}

function fitPrint() {
  if (!result || stage.dataset.state !== 'full') return;
  const frameEl = $('#print-frame');
  const pad = parseFloat(getComputedStyle(frameEl).paddingLeft) * 2;
  const stagePad = parseFloat(getComputedStyle(stage).paddingLeft) * 2;
  const availW = stage.clientWidth - stagePad - pad;
  const stacked = window.matchMedia('(max-width: 60rem)').matches;
  const sheetH = $('.sheet').offsetHeight + 24;
  const barH = $('.bar').offsetHeight;
  const availH = stacked ? Infinity : window.innerHeight - barH - stagePad - pad - sheetH;
  const byW = availW / (result.cols * charRatio);
  const byH = availH / result.rows;
  const size = clamp(Math.min(byW, byH), 2, 24);
  stage.style.setProperty('--print-size', `${size.toFixed(3)}px`);
}

async function measureCharRatio() {
  try { await document.fonts.load('100px "JetBrains Mono"'); } catch { /* fall back to the stack */ }
  const probe = document.createElement('span');
  probe.className = 'print-text';
  probe.style.position = 'absolute';
  probe.style.visibility = 'hidden';
  probe.style.fontSize = '100px';
  probe.textContent = 'M'.repeat(40);
  document.body.append(probe);
  const w = probe.getBoundingClientRect().width / 40 / 100;
  probe.remove();
  if (w > 0.3 && w < 1) charRatio = w;
}

/* ── export ───────────────────────────────────────────── */

function baseName() {
  const stem = (source?.name || 'photo').replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${stem || 'photo'}-ascii`;
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

let toastTimer = 0;
function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.toggle('is-error', isError);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.textContent = ''; }, 4000);
}

const plainText = () => result.lines.join('\n');

async function copyText() {
  try {
    await navigator.clipboard.writeText(plainText());
    toast(`Copied ${result.rows} lines of ${result.cols} characters.`);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(printEl);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    toast('Your browser blocked the clipboard. The text is selected: press Ctrl C.', true);
  }
}

function saveText() {
  download(new Blob([plainText() + '\n'], { type: 'text/plain;charset=utf-8' }), `${baseName()}.txt`);
  toast('Saved as a text file.');
}

// A self-contained page, so colour art keeps its colours outside the app.
function saveHTML() {
  const s = readSettings();
  const css = getComputedStyle(document.documentElement);
  const token = (name) => css.getPropertyValue(name).trim();
  const paper = s.mode === 'paper';
  const ground = token(paper ? '--color-fibre' : '--color-print');
  const ink = token(paper ? '--color-fibre-ink' : '--color-ink');
  const art = result.colors ? colourHTML(result) : result.lines.map((line) => Array.from(line, escapeChar).join('')).join('\n');
  const title = baseName();
  const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body { margin: 0; padding: 2rem; background: ${ground}; color: ${ink}; }
pre { width: max-content; margin: 0 auto; font: 400 min(16px, calc((100vw - 4rem) / ${(result.cols * charRatio).toFixed(2)}))/1 "JetBrains Mono", ui-monospace, Consolas, monospace; font-variant-ligatures: none; }
</style>
<pre role="img" aria-label="ASCII art, ${result.cols} by ${result.rows} characters">
${art}</pre>
</html>
`;
  download(new Blob([page], { type: 'text/html;charset=utf-8' }), `${title}.html`);
  toast('Saved as a web page.');
}

async function renderPNG() {
  await document.fonts.load('16px "JetBrains Mono"');
  const s = readSettings();
  const css = getComputedStyle(document.documentElement);
  const token = (name) => css.getPropertyValue(name).trim();
  const fs = 16, cw = fs * charRatio, pad = 40;
  const W = Math.ceil(result.cols * cw + pad * 2);
  const H = Math.ceil(result.rows * fs + pad * 2);
  const scale = clamp(Math.floor(12000 / Math.max(W, H)), 1, 2);
  const canvas = document.createElement('canvas');
  canvas.width = W * scale; canvas.height = H * scale;
  const g = canvas.getContext('2d');
  g.scale(scale, scale);
  g.fillStyle = s.mode === 'paper' ? token('--color-fibre') : token('--color-print');
  g.fillRect(0, 0, W, H);
  g.font = `400 ${fs}px "JetBrains Mono", ui-monospace, monospace`;
  g.textBaseline = 'middle';
  if (result.colors) {
    for (let y = 0; y < result.rows; y++) {
      const chars = Array.from(result.lines[y]);
      for (let x = 0; x < result.cols; x++) {
        if (chars[x] === ' ') continue;
        const i = (y * result.cols + x) * 3;
        g.fillStyle = `rgb(${result.colors[i]} ${result.colors[i + 1]} ${result.colors[i + 2]})`;
        g.fillText(chars[x], pad + x * cw, pad + y * fs + fs / 2);
      }
    }
  } else {
    g.fillStyle = s.mode === 'paper' ? token('--color-fibre-ink') : token('--color-ink');
    for (let y = 0; y < result.rows; y++) {
      const chars = Array.from(result.lines[y]);
      for (let x = 0; x < result.cols; x++) {
        if (chars[x] !== ' ') g.fillText(chars[x], pad + x * cw, pad + y * fs + fs / 2);
      }
    }
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('encode');
  return { blob, width: canvas.width, height: canvas.height };
}

const PNG_FAILED = 'The PNG could not be made at this size. Try fewer columns.';

async function savePNG(button) {
  button.setAttribute('aria-busy', 'true');
  try {
    const png = await renderPNG();
    download(png.blob, `${baseName()}.png`);
    toast(`Saved a ${png.width} × ${png.height} PNG.`);
  } catch {
    toast(PNG_FAILED, true);
  } finally {
    button.removeAttribute('aria-busy');
  }
}

// Text art loses its alignment and colours in most chat apps; a picture keeps both.
async function copyImage(button) {
  button.setAttribute('aria-busy', 'true');
  const rendering = renderPNG();
  const name = `${baseName()}.png`;
  try {
    // Safari only allows the write if it starts during the click, so hand it the blob as a promise.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': rendering.then((png) => png.blob) })]);
    toast('Copied as an image.');
  } catch {
    try {
      download((await rendering).blob, name);
      toast('Your browser would not copy the image, so it was saved as a PNG instead.', true);
    } catch {
      toast(PNG_FAILED, true);
    }
  } finally {
    button.removeAttribute('aria-busy');
  }
}

/* ── wiring ───────────────────────────────────────────── */

function onSettingsChange() {
  const s = readSettings();
  syncControls(s);
  settingsToHash(s);
  scheduleRender();
}

form.addEventListener('input', onSettingsChange);
form.addEventListener('change', onSettingsChange);
form.addEventListener('submit', (e) => e.preventDefault());
form.addEventListener('reset', (e) => {
  e.preventDefault();
  writeSettings({ ...DEFAULTS, cols: window.matchMedia('(max-width: 40rem)').matches ? 80 : DEFAULTS.cols });
  onSettingsChange();
});

document.addEventListener('click', (e) => {
  const button = e.target.closest('[data-action]');
  if (!button || button.disabled) return;
  const action = button.dataset.action;
  if (action === 'choose') fileInput.click();
  else if (action === 'sample') {
    const c = makeTestImage();
    source = prepareSource(c, c.width, c.height, 'test image');
    sampleCache = null;
    render();
    setState('full');
    fitPrint();
  } else if (!result) return;
  else if (action === 'copy') copyText();
  else if (action === 'txt') saveText();
  else if (action === 'html') saveHTML();
  else if (action === 'image') copyImage(button);
  else if (action === 'png') savePNG(button);
});

fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  if (file) loadBlob(file, file.name);
  fileInput.value = '';
});

let dragDepth = 0;
const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  document.body.classList.add('is-dragging');
});
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove('is-dragging');
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('is-dragging');
  const file = e.dataTransfer.files[0];
  if (file) loadBlob(file, file.name);
});

window.addEventListener('paste', (e) => {
  if (e.target.closest && e.target.closest('input[type="text"]')) return;
  const item = Array.from(e.clipboardData?.items || []).find((it) => it.kind === 'file' && it.type.startsWith('image/'));
  if (!item) return;
  e.preventDefault();
  loadBlob(item.getAsFile(), 'pasted image');
});

new ResizeObserver(() => fitPrint()).observe(stage);
window.addEventListener('resize', fitPrint);

/* ── start ────────────────────────────────────────────── */

(async function start() {
  const s = settingsFromHash();
  writeSettings(s);
  syncControls(s);
  setState('empty');
  await measureCharRatio();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  // A photo shared to the installed app arrives through the service worker.
  if (new URLSearchParams(location.search).has('shared') && 'caches' in window) {
    history.replaceState(null, '', '/' + location.hash);
    try {
      const cache = await caches.open('asciigraph-share');
      const response = await cache.match('/shared-photo');
      if (response) {
        await cache.delete('/shared-photo');
        const name = decodeURIComponent(response.headers.get('x-name') || 'shared photo');
        loadBlob(await response.blob(), name);
      }
    } catch { /* nothing shared */ }
  }
})();
