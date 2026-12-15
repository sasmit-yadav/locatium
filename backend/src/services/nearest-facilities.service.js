/**
 * Nearest-facility search: every point facility within a radius, grouped by type.
 *
 * `POST /api/features/nearest-facility` used to answer with the single closest feature.
 * It still does (`found`, `facility`), and now also lists every facility in range per
 * table ("type": hospitals, govt_school, bus_stops, …), nearest first, so the map can
 * show all of them with buffer rings around the search point.
 *
 * The SQL runs through an injected `pool` so tests can stand in for PostgreSQL.
 */

const DEFAULT_PER_TYPE = 25;
const MAX_PER_TYPE = 50;
/** Keeps the map readable and the payload small when "any facility" is chosen at 20 km. */
const MAX_TOTAL = 150;
const MIN_RADIUS_M = 10;
const MAX_RADIUS_M = 200000;

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function featureId(props) {
  return props.id ?? props.gid ?? props.objectid ?? null;
}

function toFacility(row, { layerId, tableId, formatName }) {
  const props = row.properties || {};
  const geometry = row.geometry || null;
  return {
    id: featureId(props),
    layerId,
    tableId,
    type: layerId,
    name: formatName ? formatName(props, tableId) : props.name || tableId,
    properties: props,
    geometry,
    coordinates: geometry?.type === 'Point' ? geometry.coordinates : geometry?.coordinates || null,
    distanceKm: +(Number(row.distance_m) / 1000).toFixed(3),
  };
}

/**
 * Pure assembly of the response from per-table rows; exported for tests.
 * `tables` is [{ layerId, tableId, kind: 'point' | 'line', rows }].
 */
function buildNearestFacilityResponse({ center, radiusKm, perType, tables, formatName }) {
  let best = null;
  const groups = [];

  for (const table of tables) {
    const facilities = (table.rows || []).map((row) =>
      toFacility(row, { layerId: table.layerId, tableId: table.tableId, formatName })
    );
    for (const f of facilities) {
      if (!best || f.distanceKm < best.distanceKm) best = f;
    }
    // Lines (rail, canals, metro corridors) still count for the legacy single answer,
    // but they are networks, not facilities: they are not listed or drawn as markers.
    if (table.kind !== 'point' || facilities.length === 0) continue;
    const totalInRange = Math.max(
      facilities.length,
      ...table.rows.map((r) => Number(r.total_in_range) || 0)
    );
    groups.push({
      type: table.tableId,
      tableId: table.tableId,
      layerId: table.layerId,
      count: facilities.length,
      totalInRange,
      truncated: totalInRange > facilities.length,
      nearestKm: facilities[0].distanceKm,
      facilities,
    });
  }

  groups.sort((a, b) => a.nearestKm - b.nearestKm);

  // Flat list for the map: nearest first, capped. Each group keeps at least its nearest
  // facility so a type never disappears from the map just because another is dense.
  const all = groups.flatMap((g) => g.facilities).sort((a, b) => a.distanceKm - b.distanceKm);
  const keep = new Set(groups.map((g) => g.facilities[0]));
  for (const f of all) {
    if (keep.size >= MAX_TOTAL) break;
    keep.add(f);
  }
  const facilities = all.filter((f) => keep.has(f));
  const totalInRange = groups.reduce((sum, g) => sum + g.totalInRange, 0);

  const base = {
    center,
    radiusKm,
    perTypeLimit: perType,
    count: facilities.length,
    totalInRange,
    truncated: totalInRange > facilities.length,
    facilities,
    groups,
  };

  if (!best) {
    return { found: false, message: 'No facility found within specified distance', ...base };
  }
  return { found: true, facility: best, ...base };
}

/**
 * Runs the per-table queries and returns the response body.
 * @param pool       object with `query(sql, params)` (pg Pool or a test double)
 * @param options.tables   [{ layerId, tableId, kind }] already filtered to safe, non-polygon tables
 */
async function findNearestFacilities(pool, { lat, lng, maxDistanceKm = 10, perType, tables, formatName }) {
  const maxM = Math.max(MIN_RADIUS_M, Math.min(MAX_RADIUS_M, Math.round(Number(maxDistanceKm) * 1000)));
  const expandDeg = Math.min(2, Math.max(0.01, maxM / 111320));
  const limit = clampInt(perType, 1, MAX_PER_TYPE, DEFAULT_PER_TYPE);

  const results = await Promise.all(
    tables.map(async (table) => {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table.tableId)) return { ...table, rows: [] };
      const rowLimit = table.kind === 'point' ? limit : 1;
      const sql = `
        SELECT (to_jsonb(t) - 'geom') AS properties,
               ST_AsGeoJSON(t.geom)::json AS geometry,
               ST_Distance(t.geom::geography, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography) AS distance_m,
               COUNT(*) OVER () AS total_in_range
        FROM ${table.tableId} t
        WHERE t.geom && ST_Expand(ST_SetSRID(ST_MakePoint($1,$2),4326), $4)
          AND ST_DWithin(t.geom::geography, ST_SetSRID(ST_MakePoint($1,$2),4326)::geography, $3)
        ORDER BY distance_m ASC
        LIMIT $5`;
      try {
        const { rows } = await pool.query(sql, [lng, lat, maxM, expandDeg, rowLimit]);
        return { ...table, rows: rows || [] };
      } catch (e) {
        console.error('[features] nearest facility error', table.tableId, e.message || e);
        return { ...table, rows: [] };
      }
    })
  );

  return buildNearestFacilityResponse({
    center: { lat, lng },
    radiusKm: +(maxM / 1000).toFixed(3),
    perType: limit,
    tables: results,
    formatName,
  });
}

module.exports = {
  findNearestFacilities,
  buildNearestFacilityResponse,
  DEFAULT_PER_TYPE,
  MAX_PER_TYPE,
  MAX_TOTAL,
};
