// Draws every card into profile/cards/ and writes README.md.
// Everything personal lives in config.json; numbers come from data/github.json.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';
import opentype from 'opentype.js';

const dir = new URL('./', import.meta.url);
const config = JSON.parse(await readFile(new URL('config.json', dir), 'utf8'));
const c = config.colors;
const FULL = 1280;
const HALF = 640;
const PAD = 40;

// ---------- helpers ----------

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const n = (v) => String(+v.toFixed(2));
const sum = (list) => list.reduce((a, b) => a + b, 0);
const fmt = (v) => v.toLocaleString('en-US');
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const hash = (s) => createHash('sha1').update(s).digest('hex');

// Seeded random, so an unchanged profile renders byte-identical cards.
function random(seed) {
  let a = parseInt(hash(seed).slice(0, 8), 16);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Picks from a list of colours by position, t in 0..1.
const pick = (colors, t) => colors[Math.min(colors.length - 1, Math.floor(t * colors.length))];

// Swaps any brand colour for the GitHub colour closest in hue; greys and blacks become text.
const HUES = [c.green, c.blue, c.purple, c.pink, c.red, c.orange, c.yellow];
function hue(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (max < 0.25 || d / max < 0.25) return null;
  const h = max === r ? (g - b) / d : max === g ? 2 + (b - r) / d : 4 + (r - g) / d;
  return (h * 60 + 360) % 360;
}
function githubColor(hex) {
  const h = hue(hex);
  if (h === null) return c.text;
  const gap = (other) => Math.abs(((hue(other) - h + 540) % 360) - 180);
  return HUES.reduce((best, color) => (gap(color) < gap(best) ? color : best));
}

const fontFiles = {};
for (const weight of [400, 700]) {
  const path = `@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${weight}-normal.woff2`;
  fontFiles[weight] = await readFile(fileURLToPath(import.meta.resolve(path)));
}

// ---------- card: one SVG with its own font, keyframes and border ----------

// How a piece looks in the moment before it lands.
const HIDDEN = {
  pop: 'opacity:.08;transform:scale(.3)',
  fade: 'opacity:.15',
  drop: 'opacity:.08;transform:translateY(-34px)',
  flip: 'opacity:.15;transform:scaleX(.1)',
};
const LEAD = 1800; // Every loop starts with the finished card on show.

class Card {
  constructor(width, height, title, seconds = 12) {
    Object.assign(this, { width, height, title, seconds });
    this.body = [];
    this.defs = [];
    this.css = [];
    this.used = new Map();
    this.chars = { 400: new Set(), 700: new Set() };
  }

  // Class for something that is rebuilt `start` ms into the wave that crosses the card.
  // Only the pieces under the wave are away (for `gap` ms), so the card never goes blank,
  // and the first frame is always the finished card.
  at(start, kind = 'pop', gap = 700) {
    const ms = Math.round(start / 40) * 40;
    const away = Math.round(gap / 40) * 40;
    const name = `${kind[0]}${kind[1]}${ms / 40}${away === 720 ? '' : `g${away / 40}`}`;
    this.used.set(name, { kind, ms, away });
    return name;
  }

  add(...parts) {
    this.body.push(...parts);
  }

  square(x, y, size, fill, cls = '') {
    this.add(`<rect x="${n(x)}" y="${n(y)}" width="${n(size)}" height="${n(size)}" fill="${fill}"${cls && ` class="${cls}"`}/>`);
  }

  // Draws text, shrinking it if it would run past `max` pixels. Returns the drawn width.
  text(x, y, value, { size = 22, fill = c.text, bold = false, anchor = 'start', cls = '', max = Infinity } = {}) {
    const str = String(value);
    for (const ch of str) this.chars[bold ? 700 : 400].add(ch);
    const fitted = Math.min(size, max / (str.length * 0.6));
    const attrs = [
      `x="${n(x)}" y="${n(y)}" font-size="${n(fitted)}" fill="${fill}"`,
      bold && 'font-weight="700"',
      anchor !== 'start' && `text-anchor="${anchor}"`,
      cls && `class="${cls}"`,
    ].filter(Boolean);
    this.add(`<text ${attrs.join(' ')}>${esc(str)}</text>`);
    return str.length * 0.6 * fitted;
  }

  heading(value, sample = false) {
    this.text(PAD, 54, value, { size: 24, bold: true });
    if (!sample) return;
    this.add(`<rect x="${this.width - PAD - 138}" y="30" width="138" height="32" fill="none" stroke="${c.muted}"/>`);
    this.text(this.width - PAD - 69, 52, 'Sample data', { size: 18, fill: c.muted, anchor: 'middle' });
  }

  keyframes() {
    const total = this.seconds * 1000;
    const pct = (ms) => `${n((ms / total) * 100)}%`;
    return [...this.used].map(([name, { kind, ms, away }]) => {
      const on = LEAD + ms;
      const shown = 'opacity:1;transform:none';
      const bounce = kind === 'pop' ? `${pct(on + 220)}{opacity:1;transform:scale(1.18)}` : '';
      return `@keyframes ${name}{0%,${pct(on - away)}{${shown}}${pct(on - away + 200)},${pct(on)}{${HIDDEN[kind]}}${bounce}${pct(on + 400)},to{${shown}}}.${name}{animation-name:${name}}`;
    }).join('');
  }

  async svg() {
    const { width: w, height: h } = this;
    const fonts = [];
    for (const weight of [400, 700]) {
      if (!this.chars[weight].size) continue;
      const font = await subsetFont(fontFiles[weight], [...this.chars[weight]].sort().join(''), { targetFormat: 'woff2' });
      fonts.push(`@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${font.toString('base64')}) format("woff2")}`);
    }
    const css = [
      ...fonts,
      'text{font-family:JBM,ui-monospace,monospace;white-space:pre;font-variant-ligatures:none}',
      `[class]{animation:${this.seconds}s ease-out infinite both;transform-box:fill-box;transform-origin:center}`,
      this.keyframes(),
      ...this.css,
      '@media(prefers-reduced-motion:reduce){*{animation:none!important}}',
    ].join('');
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(this.title)}">`,
      `<title>${esc(this.title)}</title><style>${css}</style>`,
      this.defs.length ? `<defs>${this.defs.join('')}</defs>` : '',
      `<rect width="${w}" height="${h}" fill="${c.card}" stroke="${c.border}" stroke-width="2"/>`,
      ...this.body,
      '</svg>\n',
    ].join('');
  }
}

// ---------- icons ----------

const LINE_ICONS = {
  linkedin: '<rect x="3" y="3" width="18" height="18"/><path d="M8 11v6M8 7.5v.01M12 17v-6M12 13.5c0-3.5 5-3.5 5 0V17"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c5 5.500 5 12.500 0 18M12 3c-5 5.500-5 12.500 0 18"/>',
  mail: '<rect x="3" y="5" width="18" height="14"/><path d="M3.500 7l8.500 6 8.500-6"/>',
  fallback: '<rect x="3" y="3" width="18" height="18"/><path d="M8 9l-3 3 3 3M16 9l3 3-3 3M13 8l-2 8"/>',
};

function icon(key, x, y, size, color) {
  const si = simpleIcons[`si${key[0].toUpperCase()}${key.slice(1)}`];
  const fill = githubColor(color ?? (si ? `#${si.hex}` : c.text));
  const place = `transform="translate(${n(x)} ${n(y)}) scale(${n(size / 24)})"`;
  return si
    ? `<path ${place} fill="${fill}" d="${si.path}"/>`
    : `<g ${place} fill="none" stroke="${fill}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${LINE_ICONS[key] ?? LINE_ICONS.fallback}</g>`;
}

// ---------- data ----------

function sampleData() {
  const rand = random('sample');
  const start = Date.UTC(2025, 0, 5);
  const weeks = Array.from({ length: 53 }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => {
      const level = rand() < 0.45 ? 0 : 1 + Math.floor(rand() * 4);
      return { date: new Date(start + (w * 7 + d) * 864e5).toISOString().slice(0, 10), weekday: d, count: level * 2, level };
    }));
  return {
    sample: true,
    commits: 420, prs: 24, issues: 12, stars: 36, repos: 18, followers: 10,
    projectLanguages: { sample: { TypeScript: 46, Python: 28, JavaScript: 14, CSS: 8, Shell: 4 } },
    calendar: { total: sum(weeks.flat().map((d) => d.count)), weeks },
  };
}

const data = await readFile(new URL('data/github.json', dir), 'utf8').then(JSON.parse, (err) => {
  if (err.code !== 'ENOENT') throw err;
  console.log('No fetched data: using sample data.');
  return sampleData();
});

const days = data.calendar.weeks.flat();

function streaks() {
  const runs = [];
  let run = [];
  for (const day of days) {
    if (day.count > 0) run.push(day);
    else if (run.length) runs.push(run), (run = []);
  }
  if (run.length) runs.push(run);
  const longest = runs.reduce((best, r) => (r.length > best.length ? r : best), []);
  // Today may simply not have a contribution yet, so a run ending yesterday is still current.
  const lastRun = runs.at(-1) ?? [];
  const alive = lastRun.length && [days.at(-1)?.date, days.at(-2)?.date].includes(lastRun.at(-1).date);
  return { longest, current: alive ? lastRun : [] };
}

// Whole-number percentages that always add up to 100 (largest remainder).
function languageShares() {
  const sizes = {};
  for (const languages of Object.values(data.projectLanguages)) {
    for (const [name, size] of Object.entries(languages)) sizes[name] = (sizes[name] ?? 0) + size;
  }
  const total = sum(Object.values(sizes));
  if (!total) return [];
  const sorted = Object.entries(sizes).sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, 6).filter(([, size]) => size / total >= 0.01);
  const rest = total - sum(top.map(([, size]) => size));
  if (rest > 0) top.push(['Other', rest]);
  const shares = top.map(([name, size]) => ({ name, exact: (size / total) * 100, value: Math.floor((size / total) * 100) }));
  const missing = 100 - sum(shares.map((s) => s.value));
  [...shares].sort((a, b) => (b.exact % 1) - (a.exact % 1)).slice(0, missing).forEach((s) => s.value++);
  return shares.filter((s) => s.value > 0);
}

const shares = languageShares();
const languageOrder = [...new Set([...shares.map((s) => s.name), ...config.projects.map((p) => p.language)])];
const languageColor = (name) =>
  shares.some((s) => s.name === name) || languageOrder.includes(name)
    ? name === 'Other' ? c.muted : [c.blue, c.green, c.yellow, c.purple, c.orange, c.pink, c.red][languageOrder.indexOf(name) % 7]
    : c.muted;

const shortDate = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const range = (run) => (run.length > 1 ? `${shortDate(run[0].date)} – ${shortDate(run.at(-1).date)}` : run.length ? shortDate(run[0].date) : 'No active streak');

// ---------- photo ----------

// Returns a grid of tones from 0 (dark) to 1 (light). The photo's alpha channel marks
// who is in front: 255 is the person, 128 is the background, which gets dimmed.
async function readPhoto() {
  const { file, crop, squares: N, background } = config.photo;
  const source = fileURLToPath(new URL(file, dir));
  const area = { left: crop.left, top: crop.top, width: crop.size, height: crop.size };
  const crisp = await sharp(source).removeAlpha().extract(area).greyscale().sharpen({ sigma: 1 }).png().toBuffer();
  const grey = await sharp(crisp).resize(N, N).greyscale().raw().toBuffer();
  const mask = await sharp(source).ensureAlpha().extractChannel(3).extract(area).resize(N, N).raw().toBuffer();
  const front = [...mask].map((a) => Math.min(Math.max((a - 128) / 127, 0), 1));
  // Stretch the contrast to the person, not the background.
  const person = [...grey].filter((_, i) => front[i] > 0.5).sort((a, b) => a - b);
  const [low, high] = [0.02, 0.985].map((q) => person[Math.floor(person.length * q)]);
  return [...grey].map((v, i) => {
    const tone = Math.min(Math.max((v - low) / (high - low), 0), 1) ** 0.85;
    return tone * (background + (1 - background) * front[i]);
  });
}
const photo = await readPhoto();

// ---------- name, redrawn in squares from real typefaces ----------

const NAME = { cols: 80, rows: 24 };

// Returns the lit squares as [x, y] pairs, centred in the grid.
async function nameSquares({ font, weight, text, rows = 22 }) {
  const path = `@fontsource/${font}/files/${font}-latin-${weight}-normal.woff2`;
  const woff = await readFile(fileURLToPath(import.meta.resolve(path)));
  const ttf = await subsetFont(woff, text, { targetFormat: 'truetype' });
  const outline = opentype.parse(ttf.buffer.slice(ttf.byteOffset, ttf.byteOffset + ttf.length)).getPath(text, 0, 0, 200);
  const { x1, y1, x2, y2 } = outline.getBoundingBox();
  const scale = Math.min((NAME.cols - 2) / (x2 - x1), rows / (y2 - y1));
  const [w, h] = [Math.round((x2 - x1) * scale), Math.round((y2 - y1) * scale)];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w * 8}" height="${h * 8}" viewBox="${x1} ${y1} ${x2 - x1} ${y2 - y1}" preserveAspectRatio="none"><path d="${outline.toPathData(2)}"/></svg>`;
  const px = await sharp(Buffer.from(svg)).resize(w, h).ensureAlpha().raw().toBuffer();
  const [left, top] = [Math.floor((NAME.cols - w) / 2), Math.floor((NAME.rows - h) / 2)];
  const lit = [];
  for (let i = 0; i < w * h; i++) if (px[i * 4 + 3] > 118) lit.push([left + (i % w), top + Math.floor(i / w)]);
  return lit;
}
const names = await Promise.all(config.nameFonts.map(nameSquares));

// ---------- cards ----------

// Many tiny squares as one path.
const tiny = (x, y, size) => `M${n(x)} ${n(y)}h${n(size)}v${n(size)}h-${n(size)}z`;
const tinyPath = (d, color, extra = '') => `<path d="${d}" fill="${color}"${extra}/>`;

function header() {
  const slot = 6000; // Each typeface gets six seconds.
  const total = slot * names.length;
  const card = new Card(FULL, 520, `${config.fullName}. ${config.role}. ${config.location}.`, total / 1000);

  // Photo: always on show. Each time the name changes, a ripple runs through its squares.
  const N = config.photo.squares;
  const photoSize = 440;
  const rand = random('photo');
  const groups = new Map();
  photo.forEach((tone, i) => {
    const [x, y] = [i % N, Math.floor(i / N)];
    const ring = Math.floor((x + y) / 4 + rand() * 5);
    if (!groups.has(ring)) groups.set(ring, Array(c.photo.length).fill(''));
    groups.get(ring)[Math.min(c.photo.length - 1, Math.floor(tone * c.photo.length))] += `M${x} ${y}h.86v.86h-.86z`;
  });
  card.css.push(`@keyframes ripple{0%{opacity:1}4%{opacity:.25}12%,to{opacity:1}}.ripple{animation-name:ripple;animation-duration:${slot / 1000}s}`);
  card.add(`<g transform="translate(${PAD} ${PAD}) scale(${n(photoSize / N)})">`);
  for (const [ring, levels] of [...groups].sort((a, b) => a[0] - b[0])) {
    const paths = levels.map((d, l) => d && `<path d="${d}" fill="${c.photo[l]}"/>`).join('');
    card.add(`<g class="ripple" style="animation-delay:${n(ring * 0.028 - 3)}s">${paths}</g>`);
  }
  card.add('</g>');

  // Name: a random contribution graph flashes past, then the next typeface lights up from the left.
  const left = PAD + photoSize + 50;
  const top = 104;
  const width = FULL - PAD - left;
  const step = width / NAME.cols;
  const size = step * 0.82;
  const at = (x, y) => tiny(left + x * step, top + y * step, size);
  const noise = random(`noise-${config.username}`);
  let grid = '';
  const flash = [];
  for (let x = 0; x < NAME.cols; x++) {
    const band = Math.floor(x / 2);
    flash[band] ??= ['', '', '', ''];
    for (let y = 0; y < NAME.rows; y++) {
      grid += at(x, y);
      const r = noise();
      if (r < 0.45) flash[band][Math.floor((r / 0.45) * 4)] += at(x, y);
    }
  }
  card.add(tinyPath(grid, c.squares[0]));
  const pct = (ms, of) => `${n((ms / of) * 100)}%`;
  // Start three seconds in, when the first typeface is complete.
  const delay = (ms) => ` style="animation-delay:${n((ms - 3000) / 1000)}s"`;
  card.css.push(
    `@keyframes flash{0%{opacity:0}${pct(200, slot)},${pct(700, slot)}{opacity:1}${pct(1000, slot)},to{opacity:0}}.flash{animation-name:flash;animation-duration:${slot / 1000}s}`,
    `@keyframes lit{0%{opacity:0}${pct(250, total)},${pct(slot - 900, total)}{opacity:1}${pct(slot - 700, total)},to{opacity:0}}.lit{animation-name:lit}`,
    `@keyframes sweep{0%{transform:none}${pct(1700, total)},to{transform:translateX(${n(width + 260)}px)}}.sweep{animation-name:sweep;animation-timing-function:linear}`,
  );
  flash.forEach((levels, band) => {
    const paths = levels.map((d, l) => d && tinyPath(d, c.squares[l + 1])).join('');
    card.add(`<g class="flash" opacity="0"${delay(band * 20)}>${paths}</g>`);
  });
  card.defs.push('<linearGradient id="light"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".7"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>');
  names.forEach((lit, k) => {
    const bands = new Map();
    for (const [x, y] of lit) bands.set(x >> 1, (bands.get(x >> 1) ?? '') + at(x, y));
    // With animation off, only the first typeface shows.
    const rest = k ? ' opacity="0"' : '';
    for (const [band, d] of [...bands].sort((a, b) => a[0] - b[0])) {
      card.add(tinyPath(d, pick(c.name, (band * 2) / NAME.cols), ` class="lit"${rest}${delay(k * slot + 750 + band * 20)}`));
    }
    card.defs.push(`<clipPath id="name${k}"><path d="${lit.map(([x, y]) => at(x, y)).join('')}"/></clipPath>`);
    card.add(`<g clip-path="url(#name${k})"><rect class="sweep"${delay(k * slot + 2400)} x="${n(left - 240)}" y="${top}" width="220" height="${n(NAME.rows * step)}" fill="url(#light)"/></g>`);
  });

  card.text(left, 372, config.role, { size: 28, bold: true, max: width });
  card.square(left, 399, 16, c.green);
  card.text(left + 28, 414, config.location, { size: 22, fill: c.muted });
  return card;
}

function stack() {
  const tools = config.stack.slice(0, 16);
  const gap = 14;
  const w = (FULL - PAD * 2 - gap * 7) / 8;
  const rows = Math.ceil(tools.length / 8);
  const card = new Card(FULL, 82 + rows * (w + gap) - gap + PAD, `Stack: ${tools.map((t) => t.name).join(', ')}`, 12);
  card.heading('Stack');
  tools.forEach((tool, i) => {
    const [x, y] = [PAD + (i % 8) * (w + gap), 82 + Math.floor(i / 8) * (w + gap)];
    card.add(`<g class="${card.at(200 + i * 130, 'flip')}">`);
    card.square(x, y, w, c.tile);
    card.add(icon(tool.icon, x + w / 2 - 27, y + 24, 54, tool.color));
    card.text(x + w / 2, y + w - 20, tool.name, { size: 18, anchor: 'middle', max: w - 14 });
    card.add('</g>');
  });
  return card;
}

function stats() {
  const items = [['Commits', data.commits], ['PRs', data.prs], ['Issues', data.issues], ['Stars', data.stars], ['Repos', data.repos]];
  const card = new Card(HALF, 400, `${data.sample ? 'Sample data. ' : ''}Stats: ${items.map(([l, v]) => `${fmt(v)} ${l}`).join(', ')}`, 11);
  card.heading('Stats', data.sample);
  const top = Math.max(1, ...items.map(([, v]) => v));
  const [block, base] = [20, 336];
  const col = (HALF - PAD * 2) / items.length;
  items.forEach(([label, value], i) => {
    const mid = PAD + col * (i + 0.5);
    const color = [c.green, c.purple, c.orange, c.yellow, c.blue][i];
    // Log scale: each tower compares orders of magnitude, so small numbers still show.
    const height = value ? Math.max(1, Math.round((Math.log10(value + 1) / Math.log10(top + 1)) * 9)) : 0;
    for (let k = 0; k < 3; k++) card.square(mid - 31.5 + k * 21.5, base, block, c.squares[0]);
    for (let r = 0; r < height; r++) {
      for (let k = 0; k < 3; k++) {
        card.square(mid - 31.5 + k * 21.5, base - r * 21.5, block, color, card.at(200 + i * 160 + r * 150 + k * 40, 'drop'));
      }
    }
    card.text(mid, base - Math.max(height - 1, 0) * 21.5 - 14, fmt(value), { size: 26, bold: true, anchor: 'middle', cls: card.at(500 + i * 160 + height * 150, 'fade') });
    card.text(mid, 382, label, { size: 20, fill: c.muted, anchor: 'middle' });
  });
  return card;
}

function languages() {
  const card = new Card(HALF, 400, `${data.sample ? 'Sample data. ' : ''}Languages used in my projects: ${shares.map((s) => `${s.name} ${s.value}%`).join(', ') || 'none yet'}`, 11);
  card.heading(data.sample ? 'Project languages' : 'Languages used in projects', data.sample);
  const step = 28;
  const order = shares.flatMap((s) => Array(s.value).fill(s.name));
  for (let i = 0; i < 100; i++) {
    const [x, y] = [PAD + (i % 10) * step, 86 + Math.floor(i / 10) * step];
    card.square(x, y, 24, c.squares[0]);
    if (order[i]) card.square(x, y, 24, languageColor(order[i]), card.at(200 + i * 24));
  }
  let before = 0;
  shares.forEach((s, i) => {
    const y = 108 + i * 39;
    const cls = card.at(200 + before * 24, 'fade');
    before += s.value;
    card.square(352, y - 15, 18, languageColor(s.name), cls);
    card.text(382, y, s.name.replace('Jupyter Notebook', 'Jupyter'), { size: 20, max: 140, cls });
    card.text(HALF - PAD, y, `${s.value}%`, { size: 20, bold: true, anchor: 'end', cls });
  });
  return card;
}

function streak() {
  const { longest, current } = streaks();
  const card = new Card(FULL, 340, `${data.sample ? 'Sample data. ' : ''}${fmt(data.calendar.total)} contributions in the last year. Current streak ${current.length} days. Longest streak ${longest.length} days.`, 14);
  card.heading('Last year on GitHub', data.sample);
  const step = 17;
  const top = 118;
  const inStreak = new Map(longest.map((d, i) => [d.date, i]));
  const perDay = Math.min(260, 3200 / Math.max(1, longest.length));
  let month = '';
  let lastLabel = -9;
  data.calendar.weeks.forEach((week, w) => {
    const x = PAD + w * step;
    const label = new Date(week[0].date).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
    if (label !== month) {
      if (w - lastLabel >= 3 && w < data.calendar.weeks.length - 2) {
        card.text(x, top - 14, label, { size: 17, fill: c.muted });
        lastLabel = w;
      }
      month = label;
    }
    for (const day of week) {
      const y = top + day.weekday * step;
      card.square(x, y, 14, c.squares[0]);
      if (day.level) card.square(x, y, 14, c.squares[day.level], card.at(200 + w * 32 + day.weekday * 40));
    }
  });
  // Drawn last, so the glow ring sits above neighbouring squares.
  data.calendar.weeks.forEach((week, w) => week.forEach((day) => {
    if (!inStreak.has(day.date)) return;
    const [x, y] = [PAD + w * step, top + day.weekday * step];
    card.add(`<rect x="${x - 1}" y="${y - 1}" width="16" height="16" fill="${c.blue}" stroke="${c.text}" stroke-width="2" class="${card.at(2700 + inStreak.get(day.date) * perDay, 'pop', 700 + inStreak.get(day.date) * perDay)}"/>`);
  }));

  const ly = 286;
  let x = PAD + card.text(PAD, ly, 'Less', { size: 18, fill: c.muted }) + 12;
  for (const color of c.squares) card.square(x, ly - 13, 14, color), (x += step);
  x += 9;
  x += card.text(x, ly, 'More', { size: 18, fill: c.muted }) + 40;
  card.add(`<rect x="${n(x)}" y="${ly - 14}" width="16" height="16" fill="${c.blue}" stroke="${c.text}" stroke-width="2"/>`);
  card.text(x + 28, ly, 'Longest streak', { size: 18, fill: c.muted });

  const sx = 992;
  const plural = (v) => `${fmt(v)} ${v === 1 ? 'day' : 'days'}`;
  [
    ['Total contributions', fmt(data.calendar.total), `${shortDate(days[0].date)}, ${days[0].date.slice(0, 4)} – today`, c.green, 900],
    ['Current streak', plural(current.length), range(current), c.yellow, 1300],
    ['Longest streak', plural(longest.length), range(longest), c.blue, 2700],
  ].forEach(([label, value, when, color, start], i) => {
    const y = 52 + i * 94;
    const cls = card.at(start, 'fade');
    card.add(`<rect x="${sx - 22}" y="${y - 16}" width="6" height="76" fill="${color}"/>`);
    card.text(sx, y, label, { size: 18, fill: c.muted });
    card.text(sx, y + 33, value, { size: 30, bold: true, cls });
    card.text(sx, y + 59, when, { size: 18, fill: c.muted, cls, max: FULL - PAD - sx });
  });
  return card;
}

function projectsHeading() {
  const card = new Card(FULL, 90, 'Projects', 12);
  card.text(PAD, 54, 'Projects', { size: 26, bold: true });
  for (let i = 0; i < 48; i++) {
    const x = 232 + i * 21;
    card.square(x, 37, 16, c.squares[0]);
    card.square(x, 37, 16, pick(c.squares.slice(1), i / 48), card.at(200 + i * 40));
  }
  return card;
}

function wrap(text, max) {
  const lines = [''];
  for (const word of text.split(' ')) {
    if (lines.at(-1) && `${lines.at(-1)} ${word}`.length > max) lines.push(word);
    else lines[lines.length - 1] = `${lines.at(-1)} ${word}`.trim();
  }
  return lines;
}

function project(item) {
  const sizes = Object.entries(data.projectLanguages[item.url] ?? {});
  const total = sum(sizes.map(([, size]) => size));
  const used = sizes
    .map(([name, size]) => ({ name, share: Math.round((size / total) * 100) }))
    .filter((l) => l.share >= 1)
    .slice(0, 3);
  if (!used.length) used.push({ name: item.language });
  const label = (l) => (l.share ? `${l.name} ${l.share}%` : l.name);
  const card = new Card(HALF, 300, `${item.name}: ${item.description} Languages: ${used.map(label).join(', ')}. Tags: ${item.tags.join(', ')}`, 12);

  // A mirrored 5x5 mark made from the repo name, like GitHub's default avatars.
  const bits = hash(item.name);
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      const [px, py] = [HALF - PAD - 88 + x * 18, 32 + y * 18];
      const v = parseInt(bits[y * 3 + Math.min(x, 4 - x)], 16);
      card.square(px, py, 15, c.squares[0]);
      if (v % 2) card.square(px, py, 15, c.squares[v > 8 ? 4 : 3], card.at(200 + (x + y) * 130));
    }
  }
  card.text(PAD, 62, item.name, { size: 30, bold: true, max: 430 });
  const lines = wrap(item.description, 36);
  if (lines.length > 3) console.warn(`"${item.name}" description is long: ${lines.length} lines, 3 fit.`);
  lines.slice(0, 3).forEach((line, i) => card.text(PAD, 102 + i * 29, line, { size: 20, fill: c.muted, cls: card.at(300 + i * 200, 'fade') }));

  let x = PAD;
  used.forEach((l, i) => {
    if (x + 24 + label(l).length * 10.8 > HALF - PAD) return;
    card.square(x, 197, 15, languageColor(l.name), card.at(900 + i * 160));
    x += 24 + card.text(x + 24, 211, label(l), { size: 18, cls: card.at(900 + i * 160, 'fade') }) + 22;
  });
  x = PAD;
  item.tags.slice(0, 3).forEach((tag, i) => {
    const w = tag.length * 10.8 + 24;
    card.add(`<g class="${card.at(1400 + i * 180)}"><rect x="${n(x)}" y="236" width="${n(w)}" height="32" fill="${c.tile}" stroke="${c.border}"/>`);
    card.text(x + w / 2, 258, tag, { size: 18, anchor: 'middle', fill: c.blue });
    card.add('</g>');
    x += w + 10;
  });
  return card;
}

function link(item, index) {
  const card = new Card(HALF / 2, 80, item.name, 8);
  const color = [c.green, c.blue, c.purple, c.red][index % 4];
  // Letters hop in one by one, then a wave of colour runs through them twice.
  card.css.push(`@keyframes hop{0%{opacity:.2;transform:translateY(16px)}4%{opacity:1;transform:translateY(-6px)}7%,34%{opacity:1;transform:none;fill:${c.text}}38%{transform:translateY(-8px);fill:${color}}43%,66%{transform:none;fill:${c.text}}70%{transform:translateY(-8px);fill:${color}}75%,94%{opacity:1;transform:none;fill:${c.text}}97%,to{opacity:.2;transform:translateY(16px)}}.hop{animation-name:hop}`);
  const advance = 14.4;
  const x = (HALF / 2 - 48 - item.name.length * advance) / 2;
  card.add(icon(item.icon, x, 23, 34, item.icon === 'github' ? c.text : color));
  [...item.name].forEach((ch, i) => {
    card.css.push(`.h${i}{animation-delay:${n(index * 0.15 + i * 0.07 - 2)}s}`);
    card.text(x + 48 + i * advance, 49, ch, { size: 24, bold: true, cls: `hop h${i}` });
  });
  return card;
}

// ---------- write files ----------

const cards = {
  header, stack, stats, languages, streak, projects: projectsHeading,
  ...Object.fromEntries(config.projects.map((p) => [`project-${slug(p.name)}`, () => project(p)])),
  ...Object.fromEntries(config.links.map((l, i) => [`link-${slug(l.name)}`, () => link(l, i)])),
};

const out = new URL('cards/', dir);
await rm(out, { recursive: true, force: true }); // Generated folder: drop cards that left the config.
await mkdir(out, { recursive: true });
const alt = {};
for (const [name, draw] of Object.entries(cards)) {
  const card = draw();
  alt[name] = card.title;
  await writeFile(new URL(`${name}.svg`, out), await card.svg());
}

const picture = (name, width, url) => {
  const img = `<img src="./profile/cards/${name}.svg" width="${width}" align="top" alt="${esc(alt[name])}">`;
  return url ? `<a href="${esc(url)}">${img}</a>` : img;
};
const pairs = [];
for (let i = 0; i < config.projects.length; i += 2) {
  pairs.push(config.projects.slice(i, i + 2).map((p) => picture(`project-${slug(p.name)}`, '50%', p.url)).join(''));
}
// No spaces or line breaks between images: that is what keeps the boxes joined.
const blocks = [
  picture('header', '100%'),
  picture('stack', '100%'),
  [picture('stats', '50%'), picture('languages', '50%')].join(''),
  picture('streak', '100%'),
  picture('projects', '100%'),
  ...pairs,
  config.links.map((l) => picture(`link-${slug(l.name)}`, '25%', l.url)).join(''),
];
await writeFile(
  new URL('../README.md', dir),
  `<!-- Generated by profile/render.mjs. Edit profile/config.json instead. -->\n\n<p align="center">${blocks.join('')}</p>\n`,
);
console.log(`Rendered ${Object.keys(cards).length} cards and README.md${data.sample ? ' with sample data' : ''}.`);
