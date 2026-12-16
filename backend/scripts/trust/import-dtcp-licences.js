/**
 * DTCP Haryana licence register → dtcp_licences.
 *
 *   node scripts/trust/import-dtcp-licences.js            # fetch the live page (one request)
 *   node scripts/trust/import-dtcp-licences.js --file x   # parse a saved copy
 *   add --dry to parse and print counts without writing
 *
 * Source: https://tcpharyana.gov.in/WebAdmin/License/LicenseDetails (one public page, no
 * login, no CAPTCHA, no robots.txt). The page is large (~7 MB) and slow; we fetch it once.
 */
const { fetchText, parseTable, parseDmy, allDates, normCompany, runImporter } = require('./lib');
const { licenceKeys } = require('../../src/utils/licence-keys');

const URL_ = 'https://tcpharyana.gov.in/WebAdmin/License/LicenseDetails';

function parseLicences(html) {
  const { rows } = parseTable(html, 'Valid/Renewal Upto', URL_);
  const out = [];
  for (const r of rows) {
    if (r.length < 14) continue; // group/heading rows
    const [caseCell, colony, br3, oc, cc, fileId, licNo, issue, purpose, area, devPlan, valid, sectors, developer] = r;
    const licence = licNo.text.trim();
    const fileCaseId = fileId.text.trim();
    if (!licence || !fileCaseId) continue;
    const validDates = allDates(valid.text);
    out.push({
      file_case_id: fileCaseId,
      case_no: caseCell.text.replace(/\|?\s*Map View.*$/i, '').replace(/\|/g, ' ').trim() || null,
      licence_no: licence,
      licence_keys: licenceKeys(licence),
      colony_name: colony.text.split('|')[0].replace(/\s*\((?:Earlier|In-principle|Revised|PH-).*$/i, '').trim().slice(0, 200) || null,
      issue_date: parseDmy(issue.text),
      purpose: purpose.text || null,
      area_acres: Number.isFinite(Number(area.text)) && area.text !== '' ? Number(area.text) : null,
      dev_plan: devPlan.text || null,
      valid_upto: validDates.length ? validDates.sort().at(-1) : null,
      valid_upto_raw: valid.text.replace(/\s*\|\s*/g, ' ').trim() || null,
      sectors: sectors.text || null,
      developer: developer.text || null,
      developer_norm: normCompany(developer.text) || null,
      has_bp_sanction: br3.links.some((l) => /\.pdf/i.test(l)),
      has_oc: oc.links.some((l) => /\.pdf/i.test(l)),
      has_cc: cc.links.some((l) => /\.pdf/i.test(l)),
      oc_url: oc.links.find((l) => /\.pdf/i.test(l)) || null,
      cc_url: cc.links.find((l) => /\.pdf/i.test(l)) || null,
      map_view_url: caseCell.links.find((l) => /LicenceGIS/i.test(l)) || null,
    });
  }
  return out;
}

async function main(pool, opts) {
  const html = await fetchText(URL_, { file: opts.file || null });
  const rows = parseLicences(html);
  const footer = html.match(/Records\s*:\s*(\d+)/i);
  if (rows.length < 1000) throw new Error(`only ${rows.length} licences parsed — page layout changed?`);
  if (opts.dry) return { rowCount: rows.length, footerCount: footer ? Number(footer[1]) : null, sample: rows[0] };

  const fetchedAt = new Date().toISOString();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let n = 0;
    for (const x of rows) {
      await client.query(
        `INSERT INTO dtcp_licences (file_case_id, case_no, licence_no, licence_keys, colony_name, issue_date, purpose,
           area_acres, dev_plan, valid_upto, valid_upto_raw, sectors, developer, developer_norm, has_bp_sanction, has_oc,
           has_cc, oc_url, cc_url, map_view_url, source_url, fetched_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
         ON CONFLICT (file_case_id, licence_no) DO UPDATE SET case_no = EXCLUDED.case_no, licence_keys = EXCLUDED.licence_keys,
           colony_name = EXCLUDED.colony_name, issue_date = EXCLUDED.issue_date, purpose = EXCLUDED.purpose,
           area_acres = EXCLUDED.area_acres, dev_plan = EXCLUDED.dev_plan, valid_upto = EXCLUDED.valid_upto,
           valid_upto_raw = EXCLUDED.valid_upto_raw, sectors = EXCLUDED.sectors, developer = EXCLUDED.developer,
           developer_norm = EXCLUDED.developer_norm, has_bp_sanction = EXCLUDED.has_bp_sanction, has_oc = EXCLUDED.has_oc,
           has_cc = EXCLUDED.has_cc, oc_url = EXCLUDED.oc_url, cc_url = EXCLUDED.cc_url, map_view_url = EXCLUDED.map_view_url,
           fetched_at = EXCLUDED.fetched_at`,
        [x.file_case_id, x.case_no, x.licence_no, x.licence_keys, x.colony_name, x.issue_date, x.purpose, x.area_acres,
          x.dev_plan, x.valid_upto, x.valid_upto_raw, x.sectors, x.developer, x.developer_norm, x.has_bp_sanction, x.has_oc,
          x.has_cc, x.oc_url, x.cc_url, x.map_view_url, URL_, fetchedAt]
      );
      n += 1;
    }
    // Licences no longer on the register are dropped (the page is the full list).
    const gone = await client.query('DELETE FROM dtcp_licences WHERE fetched_at < $1', [fetchedAt]);
    await client.query('COMMIT');
    return { rowCount: n, removed: gone.rowCount, footerCount: footer ? Number(footer[1]) : null };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) runImporter('dtcp_licences', main);
module.exports = { parseLicences };
