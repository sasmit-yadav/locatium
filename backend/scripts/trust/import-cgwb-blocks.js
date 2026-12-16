/**
 * CGWB Dynamic Ground Water Resource Assessment (block categories) → groundwater_blocks.
 *
 *   node scripts/trust/import-cgwb-blocks.js                     # load the checked-in CSV
 *   node scripts/trust/import-cgwb-blocks.js --text blocks.txt   # re-derive from `pdftotext -layout` output
 *
 * Source PDF (national, block-wise, GWRA-2025):
 *   https://cgwb.gov.in/cgwbpnm/public/uploads/documents/1767356717630008751file.pdf
 * The PDF's district column is misaligned in text form, so only the state, the assessment
 * unit and its category are read; the district comes from our own village/block polygons.
 */
const fs = require('fs');
const path = require('path');
const { normName, runImporter } = require('./lib');

const SOURCE_URL = 'https://cgwb.gov.in/cgwbpnm/public/uploads/documents/1767356717630008751file.pdf';
const YEAR = 2025;
const CSV = path.join(__dirname, '..', '..', '..', 'data', 'imports', 'trust', 'cgwb_gwra2025_haryana.csv');
const CATEGORIES = new Set(['safe', 'semi_critical', 'critical', 'over_exploited', 'saline']);

/** Haryana rows from `pdftotext -layout` text: "1959 HARYANA  <district>  AMBALA-I  over_exploited". */
function parsePdfText(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!/^\s*\d+\s+HARYANA\b/.test(line)) continue;
    const parts = line.trim().split(/\s{2,}/);
    const category = parts.at(-1);
    if (!CATEGORIES.has(category)) throw new Error(`unexpected category in: ${line}`);
    out.push({ unit: parts.at(-2).trim(), category });
  }
  return out;
}

function readCsv(file) {
  const [header, ...lines] = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  if (header.trim() !== 'assessment_unit,category') throw new Error('unexpected CSV header');
  return lines.map((l) => {
    const i = l.lastIndexOf(',');
    return { unit: l.slice(0, i).replace(/^"|"$/g, ''), category: l.slice(i + 1).trim() };
  });
}

/** Block names → the key used to join village_boundary.b_name ("HANSI" is "HANSI-I" there). */
function unitKey(name) {
  const k = normName(String(name).replace(/_URBAN$/i, ' urban'));
  return { hansi: 'hansi i' }[k] || k;
}

async function main(pool, opts) {
  const rows = opts.text ? parsePdfText(fs.readFileSync(opts.text, 'utf8')) : readCsv(CSV);
  if (rows.length < 120) throw new Error(`only ${rows.length} Haryana units`);
  for (const r of rows) if (!CATEGORIES.has(r.category)) throw new Error(`bad category ${r.category}`);
  if (opts['write-csv']) {
    fs.mkdirSync(path.dirname(CSV), { recursive: true });
    fs.writeFileSync(CSV, ['assessment_unit,category', ...rows.map((r) => `${r.unit.includes(',') ? `"${r.unit}"` : r.unit},${r.category}`)].join('\n') + '\n');
  }
  if (opts.dry) return { rowCount: rows.length };
  const fetchedAt = new Date().toISOString();
  for (const r of rows) {
    await pool.query(
      `INSERT INTO groundwater_blocks (unit_norm, assessment_year, assessment_unit, category, source_url, fetched_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (unit_norm, assessment_year) DO UPDATE SET assessment_unit = EXCLUDED.assessment_unit,
         category = EXCLUDED.category, source_url = EXCLUDED.source_url, fetched_at = EXCLUDED.fetched_at`,
      [unitKey(r.unit), YEAR, r.unit, r.category, SOURCE_URL, fetchedAt]
    );
  }
  return { rowCount: rows.length };
}

if (require.main === module) runImporter('cgwb_gwra', main);
module.exports = { parsePdfText, unitKey };
