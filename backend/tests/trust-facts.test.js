const test = require('node:test');
const assert = require('node:assert/strict');

const { licenceKeys } = require('../src/utils/licence-keys');
const { districtKey } = require('../src/utils/district-names');
const { normCompany } = require('../src/utils/names');
const { placeSkeleton, parseTable } = require('../scripts/trust/lib');
const { parseLicences } = require('../scripts/trust/import-dtcp-licences');
const { subIndex, toStations } = require('../scripts/trust/refresh-aqi');
const { parsePdfText, unitKey } = require('../scripts/trust/import-cgwb-blocks');
const { buildTrustSection } = require('../src/services/trust-summary');
const { freshness } = require('../src/services/trust-facts.service');
const { stripPrivate, publicPropsSql } = require('../src/config/private-columns');

test('licence numbers expand to joinable keys', () => {
  assert.deepEqual(licenceKeys('   40 OF 2008'), ['40/2008']);
  assert.deepEqual(licenceKeys('198 OF 2007 & 93 OF 2013').sort(), ['198/2007', '93/2013']);
  assert.equal(licenceKeys('52-57 OF 1997').length, 6);
  const except = licenceKeys('63-105(Except 88 of 2007 as cancelled) OF 2007');
  assert.equal(except.length, 42);
  assert.ok(!except.includes('88/2007'));
  assert.deepEqual(licenceKeys(null), []);
});

test('names from different registers meet on one key', () => {
  assert.equal(districtKey('Gurgaon'), 'gurugram');
  assert.equal(districtKey('MEWAT'), 'nuh');
  assert.equal(districtKey('Yamuna Nagar'), 'yamunanagar');
  assert.equal(normCompany('M/s Raheja Developers Pvt. Ltd.'), normCompany('RAHEJA DEVELOPERS LIMITED'));
  assert.equal(placeSkeleton('Panjlasa'), placeSkeleton('Panjlass'));
  assert.equal(placeSkeleton('Shahbazpur Khalsa'), placeSkeleton('Shahbajpur Khalsa'));
  assert.notEqual(placeSkeleton('Kheri'), placeSkeleton('Khera'));
});

test('DTCP licence rows carry rowspan cells and take the latest validity date', () => {
  const html = `<table><tr><th>Case No</th><th>Colony Name</th><th>BR-III</th><th>BR-VII (OC)</th><th>LC-IX (CC)</th>
    <th>File/Case ID</th><th>License No</th><th>Issue Date</th><th>Purpose</th><th>Area</th><th>Dev. Plan</th>
    <th>Valid/Renewal Upto</th><th>Sector Covered</th><th>Developer Name</th><th>Land Schedule</th><th>View</th></tr>
    <tr><td rowspan="2">LC-1 | <a href="/CS_marking/LicenceGIS/LicenceIndex?LCNo=LC-1">Map View</a></td><td rowspan="2">Test Colony</td>
      <td rowspan="2"></td><td rowspan="2"><a href="/oc.pdf">OC</a></td><td rowspan="2"></td>
      <td>LC-1A</td><td>5 OF 2010</td><td>01/02/2010</td><td>RPL</td><td>10.5</td><td>X</td><td>31/01/2015 31/01/2020</td><td>5</td><td>Acme Pvt Ltd</td><td></td><td></td></tr>
    <tr><td>LC-1B</td><td>6 OF 2012</td><td>01/02/2012</td><td>RPL</td><td>2</td><td>X</td><td></td><td>5</td><td>Acme Pvt Ltd</td><td></td><td></td></tr>
    </table>`;
  assert.equal(parseTable(html, 'Valid/Renewal Upto', 'https://tcpharyana.gov.in/').rows.length, 2);
  const rows = parseLicences(html);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].valid_upto, '2020-01-31');
  assert.equal(rows[1].valid_upto, null);
  assert.equal(rows[1].colony_name, 'Test Colony', 'rowspan cell carried to the second licence');
  assert.ok(rows[1].has_oc);
  assert.deepEqual(rows[0].licence_keys, ['5/2010']);
});

test('CGWB text rows give unit + category only', () => {
  const rows = parsePdfText('1959  HARYANA   Ambala   AMBALA-I    over_exploited\n2000  PUNJAB  X  Y  safe\n2001  HARYANA  Gurugram   GURGAON_URBAN   over_exploited');
  assert.deepEqual(rows, [{ unit: 'AMBALA-I', category: 'over_exploited' }, { unit: 'GURGAON_URBAN', category: 'over_exploited' }]);
  assert.equal(unitKey('GURGAON_URBAN'), 'gurgaon urban');
  assert.equal(unitKey('HANSI'), 'hansi i');
});

test('AQI uses CPCB breakpoints and needs 3 pollutants including PM', () => {
  assert.equal(subIndex('PM2.5', 45), 75);
  assert.equal(subIndex('PM10', 300), 250);
  const base = { state: 'Haryana', city: 'Rohtak', station: 'MD University, Rohtak - HSPCB', last_update: '15-12-2026 18:00:00', latitude: '28.87', longitude: '76.62' };
  const two = [{ ...base, pollutant_id: 'PM10', avg_value: '200' }, { ...base, pollutant_id: 'NO2', avg_value: '30' }];
  assert.equal(toStations(two).length, 0, 'two pollutants are not enough for an AQI');
  const three = [...two, { ...base, pollutant_id: 'SO2', avg_value: '10' }];
  const [s] = toStations(three);
  assert.equal(s.aqi, 167);
  assert.equal(s.pollutant, 'PM10');
  assert.equal(s.observed_at, '2026-12-15T18:00:00+05:30');
});

const SOURCES = {
  dtcp_licences: { agency: 'Town & Country Planning Dept, Haryana', lastFetchedAt: new Date().toISOString(), cadence: 'weekly', storageBasis: 'public_fact' },
  ibbi_announcements: { agency: 'IBBI', lastFetchedAt: '2020-01-01T00:00:00Z', cadence: 'weekly', storageBasis: 'public_fact' },
  hrera: { agency: 'HRERA', storageBasis: 'link_only' },
};

test('trust section is cautious, sourced and bilingual', () => {
  const trust = {
    available: true,
    district: 'Gurgaon',
    licence: { status: 'validity_passed', licenceNo: '49 of 2011', validUpto: '2021-05-30', insolvency: [{ company: 'X Developers Limited', type: 'insolvency', announcedOn: '2026-06-09' }] },
    regularised: null,
    groundwater: null,
    seismic: { zone: 'IV', verified: true, sourceUrl: 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf' },
    sources: SOURCES,
  };
  const en = buildTrustSection(trust, { lang: 'en', sector: 'residential' });
  const hi = buildTrustSection(trust, { lang: 'hi', sector: 'residential' });
  assert.equal(en.facts.length, hi.facts.length);
  const ibbi = en.facts.find((f) => f.key === 'insolvency');
  assert.ok(ibbi.possibleMatch && /Possible match/.test(ibbi.text), 'insolvency is only ever a possible match');
  assert.equal(ibbi.source.freshness, 'official_stale');
  assert.equal(en.facts.find((f) => f.key === 'licence').tone, 'watch');
  assert.ok(en.facts.find((f) => f.key === 'rera').link.endsWith('/2'), 'Gurugram uses the Gurugram RERA list');
  assert.equal(en.facts.find((f) => f.key === 'rera').source.freshness, 'link');
  assert.ok(en.unknowns.some((u) => /Groundwater/.test(u)), 'missing groundwater is listed as unknown');
  assert.ok(en.unknowns.some((u) => /owns this land/.test(u)));
  assert.deepEqual(buildTrustSection(null).facts, []);
  assert.equal(freshness({ lastFetchedAt: null }), 'unknown');
});

test('private columns never leave the API', () => {
  const out = stripPrivate({ name: 'City Hospital', owner_name: 'A Person', contact_no: '99999', mobile: '1', email: 'x@y.z', beds: 20 });
  assert.deepEqual(out, { name: 'City Hospital', beds: 20 });
  const sql = publicPropsSql('t');
  assert.ok(/[{,]owner_name[,}]/.test(sql) && sql.includes("- 'geom'"));
});

test('a database without the registers never claims "not on the register"', async () => {
  const { gatherTrustFacts } = require('../src/services/trust-facts.service');
  // Like a production DB before trust_data.sql: the map layers exist, the registers do not.
  const pool = {
    async query(sql) {
      if (/data_sources|dtcp_licences|ibbi_announcements|groundwater_blocks|seismic_zones|regularised_colonies/.test(sql)) {
        throw new Error('relation does not exist');
      }
      if (/FROM licensed_colony/.test(sql)) return { rows: [{ id: 1, license_no: '49 of 2011', developer: 'Raheja Developers' }] };
      if (/FROM village_boundary/.test(sql)) return { rows: [{ id: 9, n_v_name: 'Shikohpur', b_name: 'GURGAON', n_d_name: 'Gurgaon' }] };
      if (/FROM district_boundary/.test(sql)) return { rows: [{ n_d_name: 'Gurgaon' }] };
      return { rows: [] };
    },
  };
  const trust = await gatherTrustFacts(pool, { lat: 28.37, lng: 76.97 });
  assert.equal(trust.licence.status, 'unchecked');
  assert.equal(trust.groundwater, null);
  const en = buildTrustSection(trust, { lang: 'en', sector: 'residential' });
  const lic = en.facts.find((f) => f.key === 'licence');
  assert.equal(lic.tone, 'info');
  assert.ok(!/not found/i.test(lic.text), lic.text);
  assert.ok(!en.facts.some((f) => f.key === 'regularised'), 'no "none found" claim from an empty list');
  assert.ok(en.unknowns.some((u) => /still valid/.test(u)));
  assert.ok(en.unknowns.some((u) => /insolvency/.test(u)));
  const hi = buildTrustSection(trust, { lang: 'hi', sector: 'residential' });
  assert.equal(hi.facts.length, en.facts.length);
  assert.equal(hi.unknowns.length, en.unknowns.length);
});
