/**
 * Official-register facts for one point: colony licence (DTCP), regularised colonies in the
 * village (DTCP), developer insolvency notices (IBBI), groundwater status (CGWB), earthquake
 * zone (BMTPC/IS 1893) and the RERA link. Each fact carries its source so the UI can show
 * "source + last updated". Every query is independent and fails soft: a missing table or a
 * slow feed becomes "unknown", never a guess.
 */
const { licenceKeys } = require('../utils/licence-keys');
const { districtKey } = require('../utils/district-names');
const { normCompany, normName } = require('../utils/names');

const PT = 'ST_SetSRID(ST_MakePoint($1, $2), 4326)';
const SOURCES_TTL_MS = 5 * 60 * 1000;
let sourcesCache = { at: 0, rows: null };

/** Rows, or null when the query failed (e.g. the table is not migrated on this database). */
async function safe(pool, sql, params) {
  try {
    const { rows } = await pool.query(sql, params);
    return rows;
  } catch {
    return null;
  }
}

/** A register counts as loaded only after one successful import with rows in it. */
const loaded = (sources, key) => {
  const s = sources && sources[key];
  return Boolean(s && s.lastFetchedAt && s.lastStatus === 'ok');
};

/** data_sources rows keyed by source_key (cached a few minutes). */
async function loadSources(pool) {
  if (sourcesCache.rows && Date.now() - sourcesCache.at < SOURCES_TTL_MS) return sourcesCache.rows;
  const rows = (await safe(
    pool,
    `SELECT source_key, name, agency, url, licence, attribution, storage_basis, refresh_cadence,
            last_fetched_at, source_published_at, last_status, row_count
     FROM data_sources`
  )) || [];
  const map = Object.fromEntries(
    rows.map((r) => [
      r.source_key,
      {
        key: r.source_key,
        name: r.name,
        agency: r.agency,
        url: r.url,
        licence: r.licence,
        attribution: r.attribution,
        storageBasis: r.storage_basis,
        cadence: r.refresh_cadence,
        lastFetchedAt: r.last_fetched_at ? new Date(r.last_fetched_at).toISOString() : null,
        publishedAt: r.source_published_at ? new Date(r.source_published_at).toISOString().slice(0, 10) : null,
        lastStatus: r.last_status,
      },
    ])
  );
  // An empty answer (tables not migrated yet) is not cached, so a fresh import shows up at once.
  if (rows.length) sourcesCache = { at: Date.now(), rows: map };
  return map;
}

const CADENCE_DAYS = { hourly: 1 / 24, daily: 1, weekly: 7, monthly: 31, yearly: 366 };

/** official | official_stale | unknown, from the feed's last successful fetch and cadence. */
function freshness(source, now = Date.now()) {
  if (!source || !source.lastFetchedAt) return 'unknown';
  const days = CADENCE_DAYS[source.cadence];
  if (!days) return 'official';
  const ageDays = (now - Date.parse(source.lastFetchedAt)) / 86_400_000;
  return ageDays > days * 3 ? 'official_stale' : 'official';
}

const today = () => new Date().toISOString().slice(0, 10);
// DATE columns are read as 'YYYY-MM-DD' text: turning them into JS Dates shifts the day in IST.
const iso = (d) => (d ? String(d).slice(0, 10) : null);

async function licenceFacts(pool, location, sources) {
  const colonies = (await safe(
    pool,
    `SELECT id, license_no, developer, purpose, sector_no, town
     FROM licensed_colony WHERE geom IS NOT NULL AND ST_Contains(geom, ${PT}) LIMIT 3`,
    [location.lng, location.lat]
  )) || [];
  if (!colonies.length) return null;
  const c = colonies[0];
  const keys = [...new Set(colonies.flatMap((x) => licenceKeys(x.license_no)))];
  const registerLoaded = loaded(sources, 'dtcp_licences');
  const registerRows = keys.length && registerLoaded
    ? await safe(
        pool,
        `SELECT file_case_id, licence_no, colony_name, issue_date::text AS issue_date, purpose, valid_upto::text AS valid_upto, developer, developer_norm,
                has_oc, has_cc, oc_url, cc_url, map_view_url, fetched_at
         FROM dtcp_licences WHERE licence_keys && $1::text[]
         ORDER BY has_cc DESC, valid_upto DESC NULLS LAST LIMIT 5`,
        [keys]
      )
    : [];
  // Never say "not on the register" unless the register was actually loaded and searched.
  const registerChecked = registerLoaded && registerRows !== null && keys.length > 0;
  const register = registerRows || [];
  const best = register[0] || null;
  let status = registerChecked ? 'not_on_register' : 'unchecked';
  if (best) {
    if (register.some((r) => r.has_cc)) status = 'completed';
    else if (best.valid_upto && iso(best.valid_upto) >= today()) status = 'valid';
    else if (best.valid_upto) status = 'validity_passed';
    else status = 'no_validity_date';
  }
  const developers = [...new Set([c.developer, ...register.map((r) => r.developer)].filter(Boolean))];
  const devNorms = [...new Set(developers.map(normCompany).filter((x) => x && x.length >= 4))];
  const ibbiLoaded = loaded(sources, 'ibbi_announcements');
  const insolvencyRows = devNorms.length && ibbiLoaded
    ? await safe(
        pool,
        `SELECT corporate_debtor, announcement_type, announced_on::text AS announced_on
         FROM ibbi_announcements WHERE debtor_norm = ANY($1::text[])
         ORDER BY announced_on DESC NULLS LAST LIMIT 3`,
        [devNorms]
      )
    : [];
  const insolvency = insolvencyRows || [];
  return {
    status,
    insolvencyChecked: ibbiLoaded && insolvencyRows !== null,
    licenceNo: String(c.license_no || '').trim() || null,
    developer: (best && best.developer) || c.developer || null,
    purpose: (best && best.purpose) || c.purpose || null,
    colonyName: best ? best.colony_name : null,
    validUpto: best ? iso(best.valid_upto) : null,
    hasOc: register.some((r) => r.has_oc),
    hasCc: register.some((r) => r.has_cc),
    ocUrl: (register.find((r) => r.oc_url) || {}).oc_url || null,
    ccUrl: (register.find((r) => r.cc_url) || {}).cc_url || null,
    mapViewUrl: best ? best.map_view_url : null,
    insolvency: insolvency.map((i) => ({
      company: i.corporate_debtor,
      type: /liquidation/i.test(i.announcement_type) ? 'liquidation' : 'insolvency',
      announcedOn: iso(i.announced_on),
    })),
  };
}

async function placeFacts(pool, location) {
  const [village] = (await safe(
    pool,
    `SELECT id, n_v_name, b_name, n_d_name FROM village_boundary
     WHERE geom IS NOT NULL AND ST_Contains(geom, ${PT}) LIMIT 1`,
    [location.lng, location.lat]
  )) || [];
  const [district] = (await safe(
    pool,
    `SELECT n_d_name FROM district_boundary WHERE geom IS NOT NULL AND ST_Covers(geom, ${PT}) LIMIT 1`,
    [location.lng, location.lat]
  )) || [];
  const [municipal] = (await safe(
    pool,
    `SELECT mc_name, mc_type FROM municipal_boundary WHERE geom IS NOT NULL AND ST_Contains(geom, ${PT}) LIMIT 1`,
    [location.lng, location.lat]
  )) || [];
  return { village: village || null, district: (district && district.n_d_name) || (village && village.n_d_name) || null, municipal: municipal || null };
}

async function regularisedFacts(pool, village, municipal, sources) {
  if (!village || !loaded(sources, 'dtcp_regularised')) return null;
  const rows = await safe(
    pool,
    `SELECT colony_name, town, khasra_numbers, layout_url, area_acres, village_match
     FROM regularised_colonies WHERE village_id = $1 ORDER BY colony_name LIMIT 25`,
    [village.id]
  );
  if (rows === null) return null;
  return {
    village: village.n_v_name,
    insideMunicipalLimits: Boolean(municipal),
    count: rows.length,
    approximateMatch: rows.some((r) => r.village_match === 'approximate'),
    colonies: rows.slice(0, 6).map((r) => ({
      name: r.colony_name,
      town: r.town,
      khasra: r.khasra_numbers,
      areaAcres: r.area_acres != null ? Number(r.area_acres) : null,
      layoutUrl: r.layout_url,
    })),
  };
}

async function groundwaterFacts(pool, village, municipal, sources) {
  if (!loaded(sources, 'cgwb_gwra')) return null;
  const urban = municipal && /gurugram|gurgaon|faridabad/i.test(municipal.mc_name || '')
    ? `${/farid/i.test(municipal.mc_name) ? 'faridabad' : 'gurgaon'} urban`
    : null;
  const candidates = [urban, village && village.b_name ? normName(village.b_name) : null].filter(Boolean);
  if (!candidates.length) return null;
  const rows = (await safe(
    pool,
    `SELECT unit_norm, assessment_unit, category, assessment_year, source_url
     FROM groundwater_blocks WHERE unit_norm = ANY($1::text[]) ORDER BY assessment_year DESC`,
    [candidates]
  )) || [];
  const row = candidates.map((k) => rows.find((r) => r.unit_norm === k)).find(Boolean);
  if (!row) return { block: village ? village.b_name : null, category: null };
  return { block: row.assessment_unit, category: row.category, year: row.assessment_year, sourceUrl: row.source_url };
}

async function seismicFacts(pool, district) {
  if (!district) return null;
  const [row] = (await safe(
    pool,
    'SELECT zone_label, max_zone, is_split, note, source_url, verified FROM seismic_zones WHERE district = $1',
    [districtKey(district)]
  )) || [];
  if (!row) return null;
  return { zone: row.zone_label, maxZone: row.max_zone, split: row.is_split, note: row.note, sourceUrl: row.source_url, verified: row.verified };
}

/**
 * Everything above for one point. `pool` may be null (tests / no DB) → empty facts.
 */
async function gatherTrustFacts(pool, location) {
  if (!pool) return { available: false };
  const sources = await loadSources(pool);
  const [licence, place] = await Promise.all([licenceFacts(pool, location, sources), placeFacts(pool, location)]);
  const [regularised, groundwater, seismic] = await Promise.all([
    regularisedFacts(pool, place.village, place.municipal, sources),
    groundwaterFacts(pool, place.village, place.municipal, sources),
    seismicFacts(pool, place.district),
  ]);
  return {
    available: true,
    district: place.district,
    village: place.village ? place.village.n_v_name : null,
    block: place.village ? place.village.b_name : null,
    municipality: place.municipal ? place.municipal.mc_name : null,
    licence,
    regularised,
    groundwater,
    seismic,
    sources,
  };
}

module.exports = { gatherTrustFacts, freshness, loadSources };
