const test = require('node:test');
const assert = require('node:assert/strict');
const {
  findNearestFacilities,
  buildNearestFacilityResponse,
  MAX_TOTAL,
} = require('../src/services/nearest-facilities.service');

function point(lng, lat) {
  return { type: 'Point', coordinates: [lng, lat] };
}

function row(id, name, distanceM, total, geometry = point(76.7, 28.37)) {
  return { properties: { id, name }, geometry, distance_m: distanceM, total_in_range: total };
}

/** Stands in for pg: answers by the table named in the SQL and records each call. */
function fakePool(rowsByTable) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      const table = /FROM\s+(\w+)\s+t/.exec(sql)[1];
      calls.push({ table, params });
      if (rowsByTable[table] instanceof Error) throw rowsByTable[table];
      return { rows: (rowsByTable[table] || []).slice(0, params[4]) };
    },
  };
}

const TABLES = [
  { layerId: 'social-infrastructure', tableId: 'hospitals', kind: 'point' },
  { layerId: 'social-infrastructure', tableId: 'govt_school', kind: 'point' },
  { layerId: 'transportation', tableId: 'rail_network', kind: 'line' },
];

test('nearest-facility lists every facility in range per type, nearest first, and keeps the legacy single answer', async () => {
  const pool = fakePool({
    hospitals: [row(1, 'Civil Hospital', 1200, 2), row(2, 'PHC Mahchana', 3400, 2)],
    govt_school: [row(10, 'GSSS Karaula', 800, 3), row(11, 'GPS Khandewla', 1900, 3), row(12, 'GMS Haileymandi', 4600, 3)],
    rail_network: [row(99, 'Rewari line', 300, 1, { type: 'LineString', coordinates: [[76.7, 28.3], [76.8, 28.4]] })],
  });

  const body = await findNearestFacilities(pool, {
    lat: 28.37124,
    lng: 76.70471,
    maxDistanceKm: 5,
    tables: TABLES,
    formatName: (props) => props.name,
  });

  // Legacy shape is untouched: the single closest feature, lines included.
  assert.equal(body.found, true);
  assert.equal(body.facility.name, 'Rewari line');
  assert.equal(body.facility.distanceKm, 0.3);

  // New fields: all facilities per type, sorted by distance.
  assert.deepEqual(body.center, { lat: 28.37124, lng: 76.70471 });
  assert.equal(body.radiusKm, 5);
  assert.equal(body.groups.length, 2, 'line networks are not listed as facility groups');
  assert.deepEqual(body.groups.map((g) => g.tableId), ['govt_school', 'hospitals']);
  const schools = body.groups[0];
  assert.equal(schools.count, 3);
  assert.equal(schools.totalInRange, 3);
  assert.equal(schools.truncated, false);
  assert.deepEqual(schools.facilities.map((f) => f.distanceKm), [0.8, 1.9, 4.6]);
  assert.deepEqual(schools.facilities[0].coordinates, [76.7, 28.37]);

  assert.equal(body.count, 5);
  assert.equal(body.totalInRange, 5);
  assert.deepEqual(
    body.facilities.map((f) => f.name),
    ['GSSS Karaula', 'Civil Hospital', 'GPS Khandewla', 'PHC Mahchana', 'GMS Haileymandi']
  );

  // Radius goes to PostGIS in metres; points ask for the per-type cap, lines for one row.
  const byTable = Object.fromEntries(pool.calls.map((c) => [c.table, c.params]));
  assert.equal(byTable.hospitals[2], 5000);
  assert.equal(byTable.hospitals[4], 25);
  assert.equal(byTable.rail_network[4], 1);
});

test('nearest-facility reports truncation, honours per_type, and survives a failing table', async () => {
  const pool = fakePool({
    hospitals: [row(1, 'A', 100, 40), row(2, 'B', 200, 40), row(3, 'C', 300, 40)],
    govt_school: new Error('relation does not exist'),
  });
  const original = console.error;
  console.error = () => {};
  let body;
  try {
    body = await findNearestFacilities(pool, { lat: 28.4, lng: 76.9, perType: 2, tables: TABLES });
  } finally {
    console.error = original;
  }
  assert.equal(body.perTypeLimit, 2);
  assert.equal(body.groups.length, 1);
  assert.equal(body.groups[0].count, 2);
  assert.equal(body.groups[0].totalInRange, 40);
  assert.equal(body.groups[0].truncated, true);
  assert.equal(body.truncated, true);
});

test('nearest-facility keeps the not-found shape and caps the map list without dropping a type', () => {
  const empty = buildNearestFacilityResponse({ center: { lat: 1, lng: 2 }, radiusKm: 5, perType: 25, tables: [] });
  assert.equal(empty.found, false);
  assert.equal(empty.message, 'No facility found within specified distance');
  assert.deepEqual(empty.facilities, []);
  assert.deepEqual(empty.groups, []);

  const many = Array.from({ length: 50 }, (_, i) => row(i, `near ${i}`, 10 + i, 50));
  const tables = [
    { layerId: 'a', tableId: 't1', kind: 'point', rows: many },
    { layerId: 'a', tableId: 't2', kind: 'point', rows: many },
    { layerId: 'a', tableId: 't3', kind: 'point', rows: many },
    { layerId: 'a', tableId: 'far', kind: 'point', rows: [row(1, 'far away', 4900, 1)] },
  ];
  const body = buildNearestFacilityResponse({ center: { lat: 1, lng: 2 }, radiusKm: 5, perType: 50, tables });
  assert.equal(body.facilities.length, MAX_TOTAL);
  assert.ok(body.facilities.some((f) => f.tableId === 'far'), 'the only facility of a type stays on the map');
  assert.equal(body.groups.find((g) => g.tableId === 'far').count, 1);
  assert.equal(body.truncated, true);
});
