// Generates the favicon, app icons and the social preview image.
// Usage: node tools/make-assets.mjs   (needs Chrome or Edge installed for the PNGs)
import { writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');
const tmp = join(tmpdir(), 'asciigraph-assets');
mkdirSync(join(pub, 'icons'), { recursive: true });
mkdirSync(tmp, { recursive: true });

const PRINT = '#0f0c0a';
const INK = '#ece6dc';
const AMBER = '#f39a3c';

// Lambert shading of a sphere lit from the upper left, sampled on a grid.
function shade(nx, ny) {
  const d = nx * nx + ny * ny;
  if (d > 1) return -1;
  const nz = Math.sqrt(1 - d);
  const l = [-0.5, -0.6, 0.62];
  const len = Math.hypot(...l);
  return Math.max(0, (nx * l[0] + ny * l[1] + nz * l[2]) / len);
}

// The mark: a lit sphere on a 5x5 grid of whole-pixel blocks, drawn in a 32-unit box so it stays sharp at 16 and 32px.
function blocks() {
  const grid = 5, cell = 6, off = 1;
  const tones = [[0.9, AMBER, 4], [0.55, INK, 4], [0.3, '#bdb5aa', 4], [0.05, '#bdb5aa', 2], [-0.5, '#6f665d', 2]];
  let rects = '';
  for (let gy = 0; gy < grid; gy++) {
    for (let gx = 0; gx < grid; gx++) {
      const v = shade(((gx + 0.5) / grid * 2 - 1) * 0.98, ((gy + 0.5) / grid * 2 - 1) * 0.98);
      if (v < 0) continue;
      const [, fill, s] = tones.find(([min]) => v >= min);
      const x = off + gx * cell + (cell - s) / 2;
      const y = off + gy * cell + (cell - s) / 2;
      rects += `<rect x="${x}" y="${y}" width="${s}" height="${s}" fill="${fill}"/>`;
    }
  }
  return rects;
}

function faviconSVG() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" shape-rendering="crispEdges"><rect width="32" height="32" fill="${PRINT}"/>${blocks()}</svg>\n`;
}

// Home screen and install icons: the same mark, scaled to leave room for the platform's mask.
// scale is the share of the icon the 30-unit block area fills (maskable icons keep to the 80% safe circle).
function iconSVG({ size, scale = 0.78 }) {
  const k = (scale * 32) / 30;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="${size}" height="${size}"><rect width="32" height="32" fill="${PRINT}"/><g transform="translate(16 16) scale(${k.toFixed(4)}) translate(-16 -16)">${blocks()}</g></svg>`;
}

writeFileSync(join(pub, 'favicon.svg'), faviconSVG());
if (process.argv.includes('--favicon-only')) process.exit(0);

function asciiSphere(cols, rows) {
  const ramp = ' .:-=+*#%@';
  const lines = [];
  for (let y = 0; y < rows; y++) {
    let line = '';
    for (let x = 0; x < cols; x++) {
      const nx = ((x + 0.5) / cols) * 2 - 1;
      const ny = ((y + 0.5) / rows) * 2 - 1;
      const v = shade(nx * 1.08, ny * 1.08);
      line += v < 0 ? ' ' : ramp[Math.min(ramp.length - 1, Math.round(v * (ramp.length - 1)))];
    }
    lines.push(line.replace(/\s+$/, ''));
  }
  return lines.join('\n');
}

const fonts = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow:wght@400&family=JetBrains+Mono&family=Sofia+Sans+Extra+Condensed:wght@200&display=block">';
const og = `<!doctype html><html><head><meta charset="utf-8">${fonts}<style>
html,body{margin:0;width:1200px;height:630px;background:#1b1714;color:${INK};overflow:hidden}
.wrap{display:grid;grid-template-columns:1fr 520px;height:100%;align-items:center;padding:0 72px;gap:40px;box-sizing:border-box}
h1{margin:0;font:200 150px/0.92 "Sofia Sans Extra Condensed";text-transform:uppercase;letter-spacing:-0.005em}
p{margin:28px 0 0;font:400 30px/1.3 Barlow;color:#c9c2b7}
pre{margin:0;padding:28px;background:${PRINT};font:400 13.4px/1 "JetBrains Mono";font-variant-ligatures:none;color:${INK}}
</style></head><body><div class="wrap"><div><h1>Ascii<br>graph</h1><p>Photographs, printed in type.</p></div><pre>${asciiSphere(56, 34)}</pre></div></body></html>`;

const browsers = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
const chrome = browsers.find((p) => existsSync(p));
if (!chrome) { console.log('favicon.svg written; no Chrome found for PNGs'); process.exit(0); }

function shoot(html, w, h, out) {
  const file = join(tmp, `${w}x${h}.html`);
  writeFileSync(file, html);
  const profile = join(tmp, 'profile');
  execFileSync(chrome, ['--headless=new', '--disable-gpu', '--disable-lcd-text', '--hide-scrollbars', `--user-data-dir=${profile}`, '--virtual-time-budget=4000', `--window-size=${w},${h}`, `--screenshot=${out}`, pathToFileURL(file).href], { stdio: 'ignore' });
  console.log('wrote', out);
}

const iconPage = (svg) => `<!doctype html><html><body style="margin:0">${svg}</body></html>`;
shoot(iconPage(iconSVG({ size: 192 })), 192, 192, join(pub, 'icons', 'icon-192.png'));
shoot(iconPage(iconSVG({ size: 512 })), 512, 512, join(pub, 'icons', 'icon-512.png'));
shoot(iconPage(iconSVG({ size: 512, scale: 0.56 })), 512, 512, join(pub, 'icons', 'maskable-512.png'));
shoot(iconPage(iconSVG({ size: 180 })), 180, 180, join(pub, 'icons', 'apple-touch-icon.png'));
shoot(og, 1200, 630, join(pub, 'og.png'));
rmSync(tmp, { recursive: true, force: true });
