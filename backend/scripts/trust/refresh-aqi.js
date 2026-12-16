/**
 * Live AQI for Haryana CPCB stations from the official data.gov.in API → aqi_stations.
 *
 *   DATA_GOV_IN_API_KEY=... node scripts/trust/refresh-aqi.js [--dry] [--file sample.json]
 *
 * Resource: "Real time Air Quality Index from various locations" (CPCB), GODL-India licence.
 * data.gov.in's robots.txt disallows crawling, so only the API is used. Get a free key by
 * registering at https://www.data.gov.in (My Account → API key). Run hourly.
 *
 * The feed gives one row per station × pollutant (min/max/avg). AQI_FEED_VALUES says how to read
 * avg: "concentration" (µg/m³, mg/m³ for CO → CPCB sub-index computed here) or "subindex".
 * Rows are stored as source 'cpcb_datagovin'; the app shows them only when AQI_LIVE_ENABLED=true,
 * which should be set after one run has been compared with https://airquality.cpcb.gov.in.
 */
const { normName, runImporter } = require('./lib');

const RESOURCE = '3b01bcb8-0b14-4abf-b6f2-c1bfd384ba69';
const API = `https://api.data.gov.in/resource/${RESOURCE}`;

// CPCB National AQI breakpoints: [concLow, concHigh, indexLow, indexHigh].
const BREAKPOINTS = {
  'PM2.5': [[0, 30, 0, 50], [31, 60, 51, 100], [61, 90, 101, 200], [91, 120, 201, 300], [121, 250, 301, 400], [251, 500, 401, 500]],
  PM10: [[0, 50, 0, 50], [51, 100, 51, 100], [101, 250, 101, 200], [251, 350, 201, 300], [351, 430, 301, 400], [431, 600, 401, 500]],
  NO2: [[0, 40, 0, 50], [41, 80, 51, 100], [81, 180, 101, 200], [181, 280, 201, 300], [281, 400, 301, 400], [401, 800, 401, 500]],
  SO2: [[0, 40, 0, 50], [41, 80, 51, 100], [81, 380, 101, 200], [381, 800, 201, 300], [801, 1600, 301, 400], [1601, 2400, 401, 500]],
  CO: [[0, 1, 0, 50], [1.1, 2, 51, 100], [2.1, 10, 101, 200], [10.1, 17, 201, 300], [17.1, 34, 301, 400], [34.1, 50, 401, 500]],
  OZONE: [[0, 50, 0, 50], [51, 100, 51, 100], [101, 168, 101, 200], [169, 208, 201, 300], [209, 748, 301, 400], [749, 1000, 401, 500]],
  NH3: [[0, 200, 0, 50], [201, 400, 51, 100], [401, 800, 101, 200], [801, 1200, 201, 300], [1201, 1800, 301, 400], [1801, 2400, 401, 500]],
};

function subIndex(pollutant, value) {
  const table = BREAKPOINTS[String(pollutant).toUpperCase().replace('O3', 'OZONE')] || BREAKPOINTS[pollutant];
  if (!table || !Number.isFinite(value) || value < 0) return null;
  for (const [cl, ch, il, ih] of table) {
    if (value <= ch) return Math.round(((ih - il) / (ch - cl)) * (Math.max(value, cl) - cl) + il);
  }
  return 500;
}

function category(aqi) {
  if (aqi <= 50) return 'Good';
  if (aqi <= 100) return 'Satisfactory';
  if (aqi <= 200) return 'Moderate';
  if (aqi <= 300) return 'Poor';
  if (aqi <= 400) return 'Very Poor';
  return 'Severe';
}

/** "15-12-2026 18:00:00" (IST) → ISO timestamp. */
function parseUpdate(s) {
  const m = String(s || '').match(/(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6] || '00'}+05:30`;
}

const num = (v) => (v == null || v === '' || v === 'NA' ? NaN : Number(v));

/** Group station × pollutant records into one AQI row per station. */
function toStations(records, mode = 'concentration') {
  const byStation = new Map();
  for (const r of records) {
    if (!/haryana/i.test(r.state || '')) continue;
    const key = `${r.station}`;
    if (!byStation.has(key)) {
      byStation.set(key, { station: r.station, city: r.city, lat: num(r.latitude), lng: num(r.longitude), observed: parseUpdate(r.last_update), subs: [] });
    }
    const avg = num(r.avg_value ?? r.pollutant_avg);
    const pollutant = r.pollutant_id;
    const idx = mode === 'subindex' ? (Number.isFinite(avg) ? Math.round(avg) : null) : subIndex(pollutant, avg);
    const s = byStation.get(key);
    if (idx != null) s.subs.push({ pollutant, idx, avg });
  }
  const out = [];
  for (const s of byStation.values()) {
    // CPCB needs at least 3 pollutants, one of them PM2.5 or PM10, for a valid AQI.
    const hasPm = s.subs.some((x) => /PM(2\.5|10)/i.test(x.pollutant));
    if (s.subs.length < 3 || !hasPm || !Number.isFinite(s.lat) || !Number.isFinite(s.lng) || !s.observed) continue;
    const top = s.subs.reduce((a, b) => (b.idx > a.idx ? b : a));
    const pm25 = s.subs.find((x) => /PM2\.5/i.test(x.pollutant));
    out.push({
      station_code: `DGI-${normName(s.station).replace(/ /g, '-').slice(0, 60)}`,
      name: s.station,
      district: s.city || 'Haryana',
      lat: s.lat,
      lng: s.lng,
      aqi: Math.min(500, top.idx),
      pm25: pm25 && mode === 'concentration' ? pm25.avg : null,
      category: category(top.idx),
      pollutant: top.pollutant,
      observed_at: s.observed,
    });
  }
  return out;
}

async function fetchAll(key) {
  const records = [];
  for (let offset = 0; offset < 5000; offset += 500) {
    const url = `${API}?api-key=${encodeURIComponent(key)}&format=json&limit=500&offset=${offset}&filters%5Bstate%5D=Haryana`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`data.gov.in HTTP ${res.status}`);
    const body = await res.json();
    const page = body.records || [];
    records.push(...page);
    if (page.length < 500) break;
  }
  return records;
}

async function main(pool, opts) {
  const mode = process.env.AQI_FEED_VALUES === 'subindex' ? 'subindex' : 'concentration';
  let records;
  if (opts.file) records = JSON.parse(require('fs').readFileSync(opts.file, 'utf8')).records;
  else {
    const key = process.env.DATA_GOV_IN_API_KEY;
    if (!key) throw new Error('DATA_GOV_IN_API_KEY is not set (free key from data.gov.in)');
    records = await fetchAll(key);
  }
  const stations = toStations(records, mode);
  if (opts.dry) return { rowCount: stations.length, mode, sample: stations.slice(0, 3) };
  for (const s of stations) {
    await pool.query(
      `INSERT INTO aqi_stations (station_code, name, district, lat, lng, aqi, pm25, category, source, observed_at, pollutant, geom)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'cpcb_datagovin',$9,$10, ST_SetSRID(ST_MakePoint($5,$4),4326))
       ON CONFLICT (station_code) DO UPDATE SET aqi = EXCLUDED.aqi, pm25 = EXCLUDED.pm25, category = EXCLUDED.category,
         observed_at = EXCLUDED.observed_at, pollutant = EXCLUDED.pollutant, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
         geom = EXCLUDED.geom, source = EXCLUDED.source
       WHERE aqi_stations.observed_at IS NULL OR EXCLUDED.observed_at >= aqi_stations.observed_at`,
      [s.station_code, s.name, s.district, s.lat, s.lng, s.aqi, s.pm25, s.category, s.observed_at, s.pollutant]
    );
  }
  return { rowCount: stations.length, mode };
}

if (require.main === module) runImporter('cpcb_aqi', main);
module.exports = { toStations, subIndex, parseUpdate };
