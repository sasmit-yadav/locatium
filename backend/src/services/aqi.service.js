const { getPool } = require('../db/pool');

/**
 * Live CPCB rows (source 'cpcb_datagovin', from scripts/trust/refresh-aqi.js) are shown only
 * once someone has checked a run against airquality.cpcb.gov.in and set AQI_LIVE_ENABLED=true.
 */
const liveEnabled = () => process.env.AQI_LIVE_ENABLED === 'true';

async function nearestStationAqi(location) {
  const pool = getPool();
  if (!pool) return null;

  try {
    const sql = `
      SELECT aqi, category, name, district, observed_at, source,
             ST_Distance(geom::geography, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) / 1000.0 AS distance_km
      FROM aqi_stations
      WHERE geom IS NOT NULL AND source <> 'cpcb_seed'
        AND (source <> 'cpcb_datagovin' OR $3::boolean)
        AND observed_at BETWEEN now() - interval '24 hours' AND now()
        AND ST_DWithin(geom::geography, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, 25000)
      ORDER BY geom <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)
      LIMIT 1
    `;
    const { rows } = await pool.query(sql, [location.lng, location.lat, liveEnabled()]);
    if (!rows.length) return null;
    return {
      aqi: rows[0].aqi,
      observedAt: rows[0].observed_at,
      source: rows[0].source,
      category: rows[0].category,
      stationName: rows[0].name,
      district: rows[0].district,
      distanceKm: Number(rows[0].distance_km),
    };
  } catch {
    return null;
  }
}

module.exports = { nearestStationAqi };
