/**
 * Fixture data backend for the agent's tools (unit tests + `npm run eval:agent`).
 *
 * Same shapes the live services return, built from a small fixed set of Haryana sites, so eval
 * expectations ("only #1", "cheaper than what was shown", "no invented numbers") are checkable
 * and do not depend on a database. Figures are modelled on real outputs (2026-12 snapshot).
 */

const SITES = [
  // Gurugram
  { id: 'hsiidc_boundary:18', name: 'HSIIDC Gurgaon Zone', district: 'Gurugram', score: 66, verdict: 'review', lat: 28.5033, lng: 77.0862, acres: 600, rate: 22203, circle: 22203, conf: 'medium', keyRisk: 'no utility mesh within 2 km; low environmental suitability', utility: 'Low', env: 43, infra: 95, access: 92, lowLyingKm: null, waterKm: 1.4, waterLines: 0, power: 2 },
  { id: 'hsiidc_boundary:21', name: 'IMT Manesar Sector 8', district: 'Gurugram', score: 74, verdict: 'shortlist', lat: 28.3615, lng: 76.9402, acres: 410, rate: 31500, circle: 26800, conf: 'high', keyRisk: 'congested NH-48 access at peak hours', utility: 'High', env: 58, infra: 92, access: 88, lowLyingKm: 3.6, waterKm: 2.2, waterLines: 6, power: 9 },
  { id: 'licensed_colony:2671', name: 'Unitech', district: 'Gurugram', score: 57, verdict: 'review', lat: 28.4577, lng: 77.067, acres: 120, rate: 41800, circle: 35500, conf: 'medium', keyRisk: 'residential colony; industrial use unlikely', utility: 'Medium', env: 51, infra: 97, access: 90, lowLyingKm: 1.1, waterKm: 0.8, waterLines: 3, power: 5 },
  { id: 'hsiidc_boundary:30', name: 'HSIIDC Pataudi Road Estate', district: 'Gurugram', score: 61, verdict: 'review', lat: 28.3302, lng: 76.7804, acres: 220, rate: 14900, circle: 12600, conf: 'low', keyRisk: 'patchy power supply reported; low-lying patches nearby', utility: 'Low', env: 47, infra: 71, access: 69, lowLyingKm: 0.6, waterKm: 0.9, waterLines: 0, power: 1 },
  // Sonipat
  { id: 'hsiidc_boundary:5', name: 'HSIIDC Kundli Zone', district: 'Sonipat', score: 71, verdict: 'shortlist', lat: 28.8805, lng: 77.1215, acres: 830, rate: 15400, circle: 13200, conf: 'medium', keyRisk: 'flood-prone drain 1.2 km east', utility: 'Medium', env: 49, infra: 88, access: 90, lowLyingKm: 1.2, waterKm: 1.0, waterLines: 4, power: 6 },
  { id: 'hsiidc_boundary:7', name: 'HSIIDC Barhi Estate', district: 'Sonipat', score: 68, verdict: 'review', lat: 29.0532, lng: 77.0441, acres: 540, rate: 9800, circle: 8400, conf: 'medium', keyRisk: 'thin public transport for workers', utility: 'Medium', env: 62, infra: 74, access: 77, lowLyingKm: 4.1, waterKm: 2.8, waterLines: 2, power: 4 },
  { id: 'hsiidc_boundary:9', name: 'HSIIDC Rai Estate', district: 'Sonipat', score: 64, verdict: 'review', lat: 28.9611, lng: 77.0992, acres: 300, rate: 12100, circle: 10500, conf: 'low', keyRisk: 'mixed land use around the estate', utility: 'Medium', env: 55, infra: 80, access: 83, lowLyingKm: 2.4, waterKm: 1.9, waterLines: 3, power: 3 },
  // Rewari
  { id: 'hsiidc_boundary:40', name: 'HSIIDC Bawal Estate', district: 'Rewari', score: 70, verdict: 'shortlist', lat: 28.0805, lng: 76.5843, acres: 1100, rate: 8700, circle: 7400, conf: 'medium', keyRisk: 'groundwater depletion zone', utility: 'Medium', env: 60, infra: 79, access: 81, lowLyingKm: 5.0, waterKm: 3.4, waterLines: 3, power: 7 },
  { id: 'hsiidc_boundary:41', name: 'HSIIDC Dharuhera Estate', district: 'Rewari', score: 65, verdict: 'review', lat: 28.2104, lng: 76.7905, acres: 460, rate: 11200, circle: 9600, conf: 'medium', keyRisk: 'industrial effluent complaints nearby', utility: 'Medium', env: 50, infra: 82, access: 84, lowLyingKm: 2.9, waterKm: 2.0, waterLines: 2, power: 5 },
  // Faridabad (one site with no price data at all, for the "missing data" case)
  { id: 'hsiidc_boundary:60', name: 'HSIIDC Faridabad Sector 59', district: 'Faridabad', score: 63, verdict: 'review', lat: 28.3428, lng: 77.3536, acres: 150, rate: null, circle: null, conf: null, keyRisk: 'unknown utility coverage', utility: null, env: 52, infra: 86, access: 85, lowLyingKm: null, waterKm: null, waterLines: null, power: null },
];

/** Points the eval drops pins on. */
const POINTS = {
  gurgaonPin: { lat: 28.4595, lng: 77.0266 },
  sonipatPin: { lat: 28.9288, lng: 77.0913 },
  remotePin: { lat: 29.9695, lng: 76.0301 }, // no land data, no distances
};

const DISTRICT_ALIASES = { gurgaon: 'gurugram', gurugram: 'gurugram', sonepat: 'sonipat', sonipat: 'sonipat', rewari: 'rewari', faridabad: 'faridabad' };
const normDistrict = (d) => DISTRICT_ALIASES[String(d || '').toLowerCase().trim()] || String(d || '').toLowerCase().trim();

function landValue(s) {
  if (s.rate == null && s.circle == null) return null;
  return {
    estimatedPerSqYardInr: s.rate,
    circleRatePerSqYardInr: s.circle,
    estimatedLowPerSqYardInr: s.rate,
    estimatedHighPerSqYardInr: s.rate,
    confidence: s.conf,
    comparableCount: s.rate > s.circle ? 3 : 0,
    completedSales: s.rate > s.circle ? 3 : 0,
    reserveLotCount: 0,
    district: s.district,
  };
}

function row(s) {
  return {
    id: s.id,
    name: s.name,
    district: s.district,
    opportunityScore: s.score,
    verdict: s.verdict,
    center: { lat: s.lat, lng: s.lng },
    areaAcres: s.acres,
    zoneType: 'government',
    landValue: landValue(s),
    landCostBand: s.rate ? { lowPerSqYard: s.rate, highPerSqYard: s.rate } : null,
    keyRisk: s.keyRisk,
    utilityReadiness: s.utility,
    availability: { status: 'unknown', label: 'Unknown (boundary-level data)' },
    v3Scores: { infrastructure: s.infra, accessibility: s.access, environmentalRisk: s.env, zoneCompatibility: 65 },
    regulatoryChecklist: [
      { label: 'EIA screening', status: s.env < 50 ? 'likely_required' : 'check' },
      { label: 'CLU / DTCP', status: 'hsiidc_estate_path' },
    ],
  };
}

function context(s) {
  return {
    facilities: { hospitals: { within2Km: 4, within5Km: 19 }, schools: { within2Km: 3, within5Km: 14 } },
    utilities: { waterLinesWithin2Km: s.waterLines, electricAssetsWithin2Km: s.power },
    transport: { nearestRoadKm: 0.3, nearestRailKm: 4.2, nearestAirportKm: 38.5, nearestBusStopKm: 1.1 },
    environmental: { nearestForestKm: 6.2, nearestLowLyingAreaKm: s.lowLyingKm, nearestWaterBodyKm: s.waterKm },
  };
}

function scoreAt({ lat, lng, sector }) {
  const near = (p) => Math.abs(p.lat - lat) < 0.01 && Math.abs(p.lng - lng) < 0.01;
  if (near(POINTS.remotePin)) {
    return {
      overallScore: 48,
      scores: { infrastructure: 40, accessibility: 45, environmentalRisk: 61, zoneCompatibility: 50 },
      location: { lat, lng, sector },
      details: { accessibility: { metrics: {} }, infrastructure: { metrics: {} } },
      landValue: null,
      zoning: { insideHsiidc: false, landUseClass: null, nearestHsiidcKm: null },
      insights: { verdict: 'Weak opportunity', strengths: [], cautions: ['Sparse infrastructure data for this area.'] },
    };
  }
  const sonipat = near(POINTS.sonipatPin);
  return {
    overallScore: sonipat ? 69 : 72,
    scores: sonipat
      ? { infrastructure: 84, accessibility: 86, environmentalRisk: 44, zoneCompatibility: 66 }
      : { infrastructure: 100, accessibility: 87, environmentalRisk: 36, zoneCompatibility: 61 },
    location: { lat, lng, sector },
    details: {
      accessibility: { metrics: sonipat ? { nearestRoadKm: 0.4, nearestRailKm: 2.6, nearestAirportKm: 41.2, nearestMetroKm: 9.8 } : { nearestRoadKm: 0.01, nearestRailKm: 3.19, nearestAirportKm: 14.03, nearestMetroKm: 1.79 } },
      infrastructure: { metrics: {} },
    },
    landValue: sonipat
      ? { circleRatePerSqYardInr: 13200, estimatedPerSqYardInr: 15400, estimatedLowPerSqYardInr: 14100, estimatedHighPerSqYardInr: 16900, confidence: 'medium', comparableCount: 4, district: 'Sonipat' }
      : { circleRatePerSqYardInr: 22203, estimatedPerSqYardInr: 22203, estimatedLowPerSqYardInr: 22203, estimatedHighPerSqYardInr: 22203, confidence: 'medium', comparableCount: 0, district: 'Gurugram' },
    zoning: { insideHsiidc: false, landUseClass: null, nearestHsiidcKm: sonipat ? 2.1 : 3.4 },
    insights: sonipat
      ? {
          verdict: 'Moderate opportunity',
          strengths: ['Rail corridor 2.6 km from site — useful for bulk freight.', 'KMP expressway access within 0.4 km.'],
          cautions: ['Low-lying land 1.2 km east floods in heavy monsoon years.', 'Environmental suitability only 44/100 — plan for EIA.', 'Only 2 mapped water lines within 2 km.'],
        }
      : {
          verdict: 'Moderate opportunity',
          strengths: ['Primary road network right next to the site.', 'Metro station 1.8 km away.'],
          cautions: ['Environmental suitability only 36/100 — plan for EIA and clearances.', 'Air-quality risk 54/100 from traffic density.', 'Licensed residential colony 1.3 km away — NOC friction possible.'],
        },
  };
}

const fixtureBackend = {
  async scoreLocation({ lat, lng, sector }) {
    return scoreAt({ lat, lng, sector });
  },
  async getOpportunities(query = {}) {
    const d = normDistrict(query.district);
    let rows = SITES.filter((s) => !d || normDistrict(s.district) === d);
    if (query.risk === 'low') rows = rows.filter((s) => s.env >= 50);
    rows = [...rows].sort((a, b) => b.score - a.score);
    const limit = Number(query.limit) || 20;
    return {
      opportunities: rows.slice(0, limit).map(row),
      totalMatched: rows.length,
      coverage: { mode: d ? 'full_district' : 'capped_statewide' },
    };
  },
  async getZoneBrief(id, { withContext } = {}) {
    const s = SITES.find((x) => x.id === id);
    if (!s) {
      const err = new Error(`Zone not found: ${id}`);
      err.status = 400;
      throw err;
    }
    return { ...row(s), context: withContext ? context(s) : null };
  },
  async compareZones({ ids }) {
    const rows = ids.map((id) => SITES.find((x) => x.id === id)).filter(Boolean);
    return {
      matrix: rows.map((s) => ({
        id: s.id,
        name: s.name,
        district: s.district,
        opportunityScore: s.score,
        verdict: s.verdict,
        areaAcres: s.acres,
        landPerSqYard: s.rate,
        landConfidence: s.conf,
        infrastructure: s.infra,
        accessibility: s.access,
        environmentalSuitability: s.env,
        utilityReadiness: s.utility,
        keyRisk: s.keyRisk,
      })),
    };
  },
  async retrievePolicy() {
    return [{ citation: 'Haryana EPP 2020 §4.2', excerpt: 'Units in HSIIDC estates get CLU through the estate path; private land needs CLU from DTCP.' }];
  },
};

module.exports = { fixtureBackend, SITES, POINTS };
