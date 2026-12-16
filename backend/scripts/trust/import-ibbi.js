/**
 * IBBI public announcements (insolvency + liquidation) → ibbi_announcements.
 *
 *   node scripts/trust/import-ibbi.js                       # two export requests
 *   node scripts/trust/import-ibbi.js --cirp a.tsv --liq b.tsv [--dry]
 *
 * Source: https://ibbi.gov.in/public-announcement — the page's own "Export" button returns a
 * tab-separated file. robots.txt allows these pages. Only the company name, CIN, type and
 * dates are kept; applicant and insolvency-professional names/addresses are dropped.
 */
const fs = require('fs');
const { fetchText, parseDmy, normCompany, runImporter } = require('./lib');

const PAGE = 'https://ibbi.gov.in/public-announcement';
const EXPORTS = {
  cirp: `${PAGE}?ann=Public+Announcement+of+Corporate+Insolvency+Resolution+Process&title=&date=&export_excel=export_excel`,
  liq: `${PAGE}?ann=Public+Announcement+of+Liquidation+Process&title=&date=&export_excel=export_excel`,
};

function parseTsv(text) {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim());
  const header = lines.shift().split('\t').map((h) => h.trim().toLowerCase());
  const col = (name) => header.findIndex((h) => h.includes(name));
  const iType = col('announcement type');
  const iDate = col('date of announcement');
  const iLast = col('last date');
  const iDebtor = col('corporate debtor');
  const iCin = col('cin');
  if ([iType, iDate, iDebtor].some((i) => i < 0)) throw new Error('IBBI export columns changed');
  const out = [];
  for (const line of lines) {
    const c = line.split('\t').map((x) => x.trim());
    const debtor = c[iDebtor];
    if (!debtor) continue;
    out.push({
      announcement_type: c[iType] || 'Public Announcement',
      announced_on: parseDmy(c[iDate]),
      last_submission_on: iLast >= 0 ? parseDmy(c[iLast]) : null,
      corporate_debtor: debtor,
      debtor_norm: normCompany(debtor),
      cin: iCin >= 0 && /^[A-Z0-9]{21}$/i.test(c[iCin]) ? c[iCin].toUpperCase() : null,
    });
  }
  return out;
}

async function main(pool, opts) {
  const texts = [
    opts.cirp ? fs.readFileSync(opts.cirp, 'utf8') : await fetchText(EXPORTS.cirp, { timeoutMs: 280_000 }),
    opts.liq ? fs.readFileSync(opts.liq, 'utf8') : await fetchText(EXPORTS.liq, { timeoutMs: 280_000 }),
  ];
  const rows = texts.flatMap(parseTsv).filter((r) => r.debtor_norm);
  if (rows.length < 1000) throw new Error(`only ${rows.length} announcements parsed`);
  if (opts.dry) return { rowCount: rows.length, sample: rows[0] };

  const fetchedAt = new Date().toISOString();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const x of rows) {
      await client.query(
        `INSERT INTO ibbi_announcements (announcement_type, announced_on, last_submission_on, corporate_debtor, debtor_norm, cin, source_url, fetched_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (announcement_type, debtor_norm, announced_on) DO UPDATE SET last_submission_on = EXCLUDED.last_submission_on,
           corporate_debtor = EXCLUDED.corporate_debtor, cin = COALESCE(EXCLUDED.cin, ibbi_announcements.cin), fetched_at = EXCLUDED.fetched_at`,
        [x.announcement_type, x.announced_on, x.last_submission_on, x.corporate_debtor, x.debtor_norm, x.cin, PAGE, fetchedAt]
      );
    }
    await client.query('COMMIT');
    return { rowCount: rows.length };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) runImporter('ibbi_announcements', main);
module.exports = { parseTsv };
