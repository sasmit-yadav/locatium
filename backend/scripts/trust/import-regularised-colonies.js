/**
 * DTCP "colonies regularised outside municipal limits" → regularised_colonies.
 *
 *   node scripts/trust/import-regularised-colonies.js [--file saved.html] [--dry]
 *
 * Source: https://tcpharyana.gov.in/WebAdmin/RegularizedColony/Index (one public page).
 * Each colony's revenue estate is matched to a village polygon in the same district, so a
 * plot can say "this village has N regularised colonies — is your khasra in the list?".
 */
const { fetchText, parseTable, normName, placeSkeleton, runImporter } = require('./lib');
const { districtKey } = require('../../src/utils/district-names');

const URL_ = 'https://tcpharyana.gov.in/WebAdmin/RegularizedColony/Index';

function parseColonies(html) {
  const { rows } = parseTable(html, 'Regularized Khasra', URL_);
  const out = [];
  for (const r of rows) {
    if (r.length < 8 || !/^\d+$/.test(r[0].text)) continue; // skip district heading rows
    const [, district, town, estate, drg, colony, area, khasra, view] = r;
    if (!district.text || !estate.text || !colony.text) continue;
    out.push({
      district: district.text,
      town: town.text || null,
      revenue_estate: estate.text,
      revenue_estate_norm: normName(estate.text),
      layout_drg_no: drg.text || '',
      colony_name: colony.text,
      area_acres: Number.isFinite(Number(area.text)) && area.text !== '' ? Number(area.text) : null,
      khasra_numbers: khasra.text || null,
      layout_url: (view && view.links.find((l) => /\.(pdf|jpe?g|png)$/i.test(l))) || null,
    });
  }
  return out;
}

async function main(pool, opts) {
  const html = await fetchText(URL_, { file: opts.file || null });
  const rows = parseColonies(html);
  if (rows.length < 200) throw new Error(`only ${rows.length} colonies parsed — page layout changed?`);

  // village_boundary names per district key → id (first polygon wins for duplicate names).
  const { rows: villages } = await pool.query('SELECT id, n_d_name, n_v_name FROM village_boundary WHERE n_v_name IS NOT NULL');
  const villageIdx = new Map();
  const skeletonIdx = new Map(); // district|skeleton → Set of village ids
  for (const v of villages) {
    const d = districtKey(v.n_d_name);
    const key = `${d}|${normName(v.n_v_name)}`;
    if (!villageIdx.has(key)) villageIdx.set(key, v.id);
    const sk = `${d}|${placeSkeleton(v.n_v_name)}`;
    if (!skeletonIdx.has(sk)) skeletonIdx.set(sk, new Set());
    skeletonIdx.get(sk).add(normName(v.n_v_name)); // same name in several polygons still counts once
  }
  const firstIdForName = (d, name) => villageIdx.get(`${d}|${name}`);
  for (const x of rows) {
    const d = districtKey(x.district);
    // "Janti Kalan & Sersa" / "Kanonda and Khairpur": the first estate locates the colony.
    const first = normName(x.revenue_estate.split(/\s*(?:&|\band\b|,)\s*/i)[0]);
    const exact = villageIdx.get(`${d}|${x.revenue_estate_norm}`) || villageIdx.get(`${d}|${first}`);
    if (exact) {
      x.village_id = exact;
      x.village_match = 'exact';
      continue;
    }
    const names = skeletonIdx.get(`${d}|${placeSkeleton(first)}`);
    if (names && names.size === 1) {
      x.village_id = firstIdForName(d, [...names][0]);
      x.village_match = 'approximate';
    } else {
      x.village_id = null;
      x.village_match = null;
    }
  }
  const matched = rows.filter((x) => x.village_id).length;
  const approximate = rows.filter((x) => x.village_match === 'approximate').length;
  if (opts.dry) return { rowCount: rows.length, matchedVillages: matched, approximate, sample: rows.find((x) => x.village_match === 'approximate') };

  const fetchedAt = new Date().toISOString();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const x of rows) {
      await client.query(
        `INSERT INTO regularised_colonies (district, town, revenue_estate, revenue_estate_norm, layout_drg_no, colony_name,
           area_acres, khasra_numbers, layout_url, village_id, village_match, source_url, fetched_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (district, revenue_estate_norm, colony_name, layout_drg_no) DO UPDATE SET town = EXCLUDED.town,
           revenue_estate = EXCLUDED.revenue_estate, area_acres = EXCLUDED.area_acres, khasra_numbers = EXCLUDED.khasra_numbers,
           layout_url = EXCLUDED.layout_url, village_id = EXCLUDED.village_id, village_match = EXCLUDED.village_match,
           fetched_at = EXCLUDED.fetched_at`,
        [x.district, x.town, x.revenue_estate, x.revenue_estate_norm, x.layout_drg_no, x.colony_name, x.area_acres,
          x.khasra_numbers, x.layout_url, x.village_id, x.village_match, URL_, fetchedAt]
      );
    }
    const gone = await client.query('DELETE FROM regularised_colonies WHERE fetched_at < $1', [fetchedAt]);
    await client.query('COMMIT');
    return { rowCount: rows.length, matchedVillages: matched, approximate, removed: gone.rowCount };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) runImporter('dtcp_regularised', main);
module.exports = { parseColonies };
