const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateAcquisitionCost, registrationFee, emi, toSqYd } = require('../src/services/acquisition-cost.service');
const { parseQuery } = require('../src/services/place-search.service');
const { buildPlotSummary, scoreWord } = require('../src/services/plot-summary.service');
const { renderPlotReport } = require('../src/services/plot-report.service');
const { normalizePlotStatus, summarizeZoneInventory } = require('../src/services/plot-inventory.service');
const { plotReportCost } = require('../src/controllers/analysis.controller');
const { AppError, errorHandler } = require('../src/middleware/error.middleware');

test('public API errors retain their meaning and expose a stable translation code', () => {
  const cases = [
    [AppError.unauthorized('Invalid email or password'), 'invalidCredentials'],
    [AppError.badRequest('Location is outside the supported Haryana districts'), 'outsideCoverage'],
    [AppError.badRequest('This link is invalid or has expired'), 'expiredLink'],
  ];
  for (const [error, code] of cases) {
    let body;
    let status;
    const response = {
      status(value) { status = value; return this; },
      json(value) { body = value; },
    };
    errorHandler(error, { requestId: 'translation-test' }, response);
    assert.equal(status, error.statusCode);
    assert.equal(body.error, error.message);
    assert.equal(body.code, code);
    assert.equal(body.requestId, 'translation-test');
  }
});

test('PDF cost uses the buyer scenario even when reference pricing is absent', () => {
  const summary = { land: {} };
  const query = { lat: '28.44', lng: '77.05', area: '900', unit: 'sqft',
    pricePerSqYd: '2500', buyer: 'woman', areaType: 'urban', withLoan: 'false' };
  const expected = calculateAcquisitionCost({ ...query, withLoan: false });
  const report = plotReportCost(query, summary);
  assert.equal(report.areaSqYd, 100);
  assert.equal(report.total, expected.total);
  assert.equal(report.loan, expected.loan);
  const financed = { ...query, withLoan: 'true', loanSharePct: '0.6', interestPct: '8', tenureYears: '10' };
  assert.deepEqual(plotReportCost(financed, summary).loan,
    calculateAcquisitionCost({ ...financed, withLoan: true }).loan);
});

test('availability requires an explicit listing and a match inside the zone', () => {
  for (const status of ['unavailable', 'not for sale', 'open space', null]) {
    assert.equal(normalizePlotStatus(status, 'karnal_land_bank'), 'unknown');
  }
  assert.equal(normalizePlotStatus(' Available for allotment ', 'karnal_land_bank'), 'available');
  const nearby = { matchMode: 'nearby', status: 'available' };
  assert.equal(summarizeZoneInventory([nearby]).aggregateStatus, 'boundary_only');
  const summary = summarizeZoneInventory([nearby, { ...nearby, matchMode: 'intersect' }]);
  assert.equal(summary.available, 1);
  assert.equal(summary.inZone, 1);
});

test('a sector proxy and auction reserves do not establish an official rate or a sale', () => {
  const landValue = { circleRatePerSqYardInr: 5000, sectorProxyApplied: true, reserveLotCount: 3 };
  for (const lang of ['en', 'hi']) {
    const { land } = buildPlotSummary({ landValue }, { lang });
    assert.equal(land.circleRatePerSqYd, null);
    assert.equal(land.source, null);
    assert.equal(land.salesUsed, 0);
    assert.equal(land.estimatePerSqYd, null);
    assert.ok(land.lines.some((line) => line.includes('3')));
  }
});

test('stamp duty follows buyer and urban/rural, on the higher of deal and circle value', () => {
  const base = { area: 100, pricePerSqYd: 10_000 };
  const line = (r) => r.lines.find((l) => l.key === 'stampDuty');
  assert.equal(line(calculateAcquisitionCost({ ...base, buyer: 'man', areaType: 'urban' })).amount, 70_000);
  assert.equal(line(calculateAcquisitionCost({ ...base, buyer: 'woman', areaType: 'urban' })).amount, 50_000);
  assert.equal(line(calculateAcquisitionCost({ ...base, buyer: 'joint', areaType: 'rural' })).amount, 40_000);
  const belowFloor = calculateAcquisitionCost({ ...base, circleRatePerSqYd: 20_000, buyer: 'man', areaType: 'urban' });
  assert.equal(line(belowFloor).amount, 140_000, 'duty charged on circle value when it is higher');
  assert.equal(line(belowFloor).basis, 'circle');
  assert.equal(belowFloor.belowCircleRate, true);
});

test('registration slabs, unit conversion and EMI', () => {
  assert.equal(registrationFee(40_000), 100);
  // Slabs from the official schedule (jamabandi.nic.in): ₹25–30 lakh → ₹15,000; ₹45 lakh → ₹25,000.
  assert.equal(registrationFee(3_000_000), 15_000);
  assert.equal(registrationFee(4_500_000), 25_000);
  assert.equal(registrationFee(8_500_000), 45_000);
  assert.equal(registrationFee(90_000_000), 50_000);
  assert.equal(toSqYd(1, 'acre'), 4840);
  assert.equal(Math.round(toSqYd(900, 'sqft')), 100);
  // ₹10 lakh, 10% a year, 10 years ≈ ₹13,215 a month
  assert.equal(Math.round(emi(1_000_000, 10, 10)), 13_215);
  const withLoan = calculateAcquisitionCost({ area: 100, pricePerSqYd: 10_000, withLoan: true });
  assert.ok(withLoan.loan.emi > 0);
  assert.equal(withLoan.loan.upfrontCash, withLoan.total - withLoan.loan.principal);
  assert.throws(() => calculateAcquisitionCost({ area: 0, pricePerSqYd: 1 }));
});

test('place queries understand sectors, plots, hadbast and old names', () => {
  assert.deepEqual(
    { s: parseQuery('Sector 46 Gurgaon').sector, p: parseQuery('Sector 46 Gurgaon').phrase },
    { s: '46', p: 'gurugram' }
  );
  const plot = parseQuery('plot no. 379, sec 18');
  assert.equal(plot.plot, '379');
  assert.equal(plot.sector, '18');
  assert.equal(parseQuery('hadbast 116 bawal').hadbast, '116');
  assert.equal(parseQuery('hadbast 116 bawal').phrase, 'bawal');
});

const sample = {
  overallScore: 64,
  scores: { environmentalRisk: 28 },
  location: { lat: 28.44, lng: 76.9, sector: 'industrial' },
  zoning: { insideHsiidc: false },
  details: {
    accessibility: { metrics: { nearestRoadKm: 0.36, nearestRailKm: 0.13, nearestAirportKm: 23.8, nearestMunicipalBoundaryKm: 0.09 } },
    infrastructure: { metrics: { hospitals: 25, schools: 23 } },
    environmentalRisk: { metrics: { nearestForestKm: 2.1, nearestWaterBodyKm: 0.24, nearestLowLyingAreaKm: 2.4 } },
    zoneCompatibility: { metrics: { nearestIndustrialZoneKm: 5.4 } },
  },
  landValue: { estimatedPerSqYardInr: 31786, circleRatePerSqYardInr: 22203, circleRateEffectiveFrom: '2026-04-01', district: 'Gurgaon', confidence: 'low', comparableSampleCount: 1 },
};

test('plot summary is plain, bilingual and built only from measured values', () => {
  assert.equal(scoreWord(80), 'good');
  assert.equal(scoreWord(60), 'average');
  assert.equal(scoreWord(30), 'weak');
  const en = buildPlotSummary(sample, { lang: 'en' });
  const hi = buildPlotSummary(sample, { lang: 'hi' });
  assert.equal(en.scoreLabel, 'Average');
  assert.equal(hi.scoreLabel, 'ठीक-ठाक');
  assert.ok(en.good.some((g) => g.includes('Main road 360 m')), 'sub-km distances in metres');
  assert.ok(en.watch.some((w) => w.includes('Forest land 2.1 km')));
  assert.equal(en.good.length, hi.good.length, 'both languages say the same things');
  assert.equal(en.watch.length, hi.watch.length);
  assert.equal(en.checklist.length, 13);
  assert.ok(en.checklist.every((c) => !c.url || !/igrharyana/.test(c.url)), 'no links to the dead igrharyana domain');
  assert.ok(en.checklist.every((c) => c.title && c.detail));
  assert.ok(en.land.source.verifyUrl.startsWith('https://'));
  // Chart data: measured numbers only, nearest first, close hazards flagged.
  const d = en.visual.distances;
  assert.deepEqual(d.map((x) => x.km), [...d.map((x) => x.km)].sort((a, b) => a - b));
  assert.equal(d.find((x) => x.key === 'water').tone, 'watch', 'water body 240 m away is flagged');
  assert.equal(d.find((x) => x.key === 'lowLying').tone, 'info', 'low-lying land 2.4 km away is not');
  assert.deepEqual(en.visual.counts, { hospitals: 25, schools: 23 });
  assert.equal(en.visual.scores.find((x) => x.key === 'environment').value, 28);
  assert.equal(en.visual.groundwater, null);
});

test('plot report renders a PDF in both languages', async () => {
  for (const lang of ['en', 'hi']) {
    const buf = await renderPlotReport(buildPlotSummary(sample, { lang }), {
      cost: calculateAcquisitionCost({ area: 200, pricePerSqYd: 31786, withLoan: true }),
      place: 'Harsaru, Gurugram',
    });
    assert.equal(buf.subarray(0, 4).toString(), '%PDF');
    assert.ok(buf.length > 5000);
  }
});
