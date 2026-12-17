/**
 * Shared helpers for the official-register importers (scripts/trust/*).
 *
 * Rules every importer follows:
 *  - one polite request per page (a clear User-Agent, long timeout, at most 2 retries);
 *  - never past a login or CAPTCHA; only the public pages listed in data_sources;
 *  - every run records last_fetched_at / last_status / last_error / row_count in data_sources,
 *    so the app can show "source + last updated" and say when a feed is failing;
 *  - upserts are idempotent: re-running changes nothing unless the source changed.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
const fs = require('fs');
const { Pool } = require('pg');
const { normCompany, normName } = require('../../src/utils/names');

const USER_AGENT = 'LOCATIUM-data-refresh/1.0 (free public land-check app; contact via repo)';

function makePool() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const url = process.env.DATABASE_URL;
  // Same rule as src/db/pool.js: hosted databases need SSL.
  const ssl = process.env.DATABASE_SSL === 'true' ||
    (process.env.DATABASE_SSL !== 'false' && /render\.com|neon\.tech|supabase\.co|sslmode=require/i.test(url));
  return new Pool({ connectionString: url, max: 2, ssl: ssl ? { rejectUnauthorized: false } : undefined });
}

/** GET a URL as text (or read a local file when `--file <path>` was given). */
async function fetchText(url, { timeoutMs = 180_000, retries = 2, file = null } = {}) {
  if (file) return fs.readFileSync(file, 'utf8');
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,*/*' }, signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
function decode(s) {
  return String(s || '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
      return ENTITIES[e.toLowerCase()] ?? m;
    });
}

/** Plain text of an HTML fragment, `<br>` kept as `|` so multi-value cells can be split. */
function cellText(html) {
  return decode(decode(
    String(html)
      .replace(/<br\s*\/?>/gi, ' | ')
      .replace(/<[^>]+>/g, ' ')
  ))
    .replace(/\s+/g, ' ')
    .trim();
}

function cellLinks(html, base) {
  const out = [];
  const re = /href\s*=\s*["']([^"'#][^"']*)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      out.push(new URL(decode(m[1]), base).toString());
    } catch {
      /* ignore malformed href */
    }
  }
  return out;
}

/**
 * Parse the first <table> whose header contains `mustHaveHeader` into row arrays of
 * {text, links}. Handles rowspan so grouped columns repeat on every row they cover.
 */
function parseTable(html, mustHaveHeader, base) {
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) || [];
  const table = tables.find((t) => t.toLowerCase().includes(mustHaveHeader.toLowerCase()));
  if (!table) throw new Error(`table with header "${mustHaveHeader}" not found — page layout changed?`);
  const headers = [...table.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => cellText(m[1]));
  const rows = [];
  const carry = []; // per column: {cell, left}
  for (const tr of table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const tds = [...tr[1].matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/gi)];
    if (!tds.length) continue;
    const row = [];
    let col = 0;
    let i = 0;
    while (i < tds.length || (carry[col] && carry[col].left > 0)) {
      if (carry[col] && carry[col].left > 0) {
        row.push(carry[col].cell);
        carry[col].left -= 1;
        col += 1;
        continue;
      }
      if (i >= tds.length) break;
      const [, attrs, inner] = tds[i];
      i += 1;
      const cell = { text: cellText(inner), links: cellLinks(inner, base) };
      const span = Number((attrs.match(/rowspan\s*=\s*["']?(\d+)/i) || [])[1] || 1);
      if (span > 1) carry[col] = { cell, left: span - 1 };
      row.push(cell);
      col += 1;
    }
    rows.push(row);
  }
  return { headers, rows };
}

/** dd/mm/yyyy (or d-m-yyyy) → 'yyyy-mm-dd', else null. */
function parseDmy(s) {
  const m = String(s || '').match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (!m) return null;
  const [, d, mo, y] = m.map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1950 || y > 2100) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Every dd/mm/yyyy date in a string, as ISO strings. */
function allDates(s) {
  return [...String(s || '').matchAll(/\d{1,2}[/.-]\d{1,2}[/.-]\d{4}/g)].map((m) => parseDmy(m[0])).filter(Boolean);
}

/**
 * Loose spelling key for Hindi place names written in English: Panjlasa ~ Panjlass,
 * Shahbazpur ~ Shahbajpur, Brahaman ~ Brahmanan. Only ever used when it picks exactly one
 * village in the same district.
 */
function placeSkeleton(s) {
  return normName(s)
    .split(' ')
    .filter(Boolean)
    .map((w) => {
      let x = w.replace(/ee$/, 'i').replace(/a+$/, ''); // a final "a" is often silent: Panjlasa ~ Panjlass
      const tail = /[eiou]$/.test(x) ? x.at(-1).replace('e', 'i') : ''; // Kheri ≠ Khera
      const body = x
        .slice(1)
        .replace(/z/g, 'j')
        .replace(/w/g, 'v')
        .replace(/([bcdgjkpst])h/g, '$1')
        .replace(/[aeiouy]/g, '')
        .replace(/(.)\1+/g, '$1');
      return x[0] + body + tail;
    })
    .join('');
}

async function markSource(pool, key, { status, error = null, rowCount = null, publishedAt = null }) {
  await pool.query(
    `UPDATE data_sources SET last_status = $2, last_error = $3,
       last_fetched_at = CASE WHEN $2 = 'ok' THEN now() ELSE last_fetched_at END,
       row_count = COALESCE($4, row_count),
       source_published_at = COALESCE($5::date, source_published_at),
       updated_at = now()
     WHERE source_key = $1`,
    [key, status, error ? String(error).slice(0, 500) : null, rowCount, publishedAt]
  );
}

/** argv helper: `--file x` → {file: 'x'}, flags → true. */
function args() {
  const out = {};
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].startsWith('--')) {
      const k = a[i].slice(2);
      const v = a[i + 1] && !a[i + 1].startsWith('--') ? a[(i += 1)] : true;
      out[k] = v;
    }
  }
  return out;
}

/** Run an importer with uniform success/failure bookkeeping. */
async function runImporter(sourceKey, fn) {
  const pool = makePool();
  try {
    const opts = args();
    const result = await fn(pool, opts);
    if (!opts.dry) await markSource(pool, sourceKey, { status: 'ok', rowCount: result.rowCount, publishedAt: result.publishedAt || null });
    console.log(`${sourceKey}: ok`, JSON.stringify(result));
  } catch (err) {
    console.error(`${sourceKey}: FAILED`, err.message);
    await markSource(pool, sourceKey, { status: 'error', error: err.message }).catch(() => {});
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

module.exports = {
  USER_AGENT,
  fetchText,
  parseTable,
  parseDmy,
  allDates,
  normCompany,
  normName,
  placeSkeleton,
  cellText,
  markSource,
  runImporter,
  args,
};
