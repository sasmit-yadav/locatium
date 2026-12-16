/**
 * Data tools: each wraps an existing service and returns compact JSON — only the fields the model
 * needs, numbers rounded, ids + names, and a `missing` list for what we do not know, so the model
 * can say "no data" instead of guessing.
 *
 * Business logic stays where it was: scoring (scoringOrchestrator), ranking and site enrichment
 * (investor-opportunities), compaction (assistant-grounding), budget maths (assistant-budget),
 * fees (acquisition-cost) and the glossary (assistant-beginner).
 */

const { speakInr } = require('../assistant-reply.service');
const { buildTrustSection } = require('../trust-summary');
const { getBackend } = require('./backend');
const { compactScore, compactOpportunity, DILIGENCE_STEPS } = require('../assistant-grounding.service');
const { affordableArea } = require('../assistant-budget.service');
const { calculateAcquisitionCost, FEES } = require('../acquisition-cost.service');
const { GLOSSARY, detectTerms } = require('../assistant-beginner.service');
const { SITE_ID_RE } = require('../assistant-appstate.service');

const CONVERSATIONAL_CANDIDATE_CAP = Number(process.env.ASSISTANT_CANDIDATE_CAP) || 12;

const int = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const km = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10) / 10);
const acres = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v) >= 10 ? Math.round(Number(v)) : Math.round(Number(v) * 10) / 10);
const short = (s, n = 140) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const lower = (s) => String(s || '').toLowerCase().trim();

/** Purposes the scoring engine understands; buyer words map onto them. */
const PURPOSE_TO_SECTOR = {
  industrial: 'industrial',
  industry: 'industrial',
  factory: 'industrial',
  manufacturing: 'industrial',
  warehouse: 'industrial',
  godown: 'industrial',
  logistics: 'industrial',
  residential: 'residential',
  house: 'residential',
  home: 'residential',
  housing: 'residential',
  commercial: 'commercial',
  shop: 'commercial',
  office: 'commercial',
  retail: 'commercial',
  agricultural: 'agricultural',
  farm: 'agricultural',
};

function sectorFor(purpose, ctx) {
  const p = lower(purpose);
  return PURPOSE_TO_SECTOR[p] || ctx?.appState?.filters?.purpose && PURPOSE_TO_SECTOR[ctx.appState.filters.purpose] || 'industrial';
}

function badArgs(message) {
  const err = new Error(message);
  err.code = 'BAD_ARGS';
  throw err;
}

function coord(lat, lng) {
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < -90 || a > 90 || b < -180 || b > 180) {
    badArgs('lat and lng must be valid coordinates');
  }
  return { lat: a, lng: b };
}

function siteId(v) {
  const id = String(v || '').trim();
  if (!SITE_ID_RE.test(id)) badArgs(`"${id}" is not a site id; use an id from search_sites or APP STATE`);
  return id;
}

function landBlock(lv) {
  const missing = [];
  if (!lv) return { land: null, missing: ['land price'] };
  const rate = int(lv.estimatedPerSqYardInr);
  const circle = int(lv.circleRatePerSqYardInr);
  if (rate == null) missing.push('market price estimate');
  if (!lv.completedSales && !lv.comparableCount) missing.push('recent completed sales (estimate rests on the government floor)');
  const low = int(lv.estimatedLowPerSqYardInr);
  const high = int(lv.estimatedHighPerSqYardInr);
  return {
    land: {
      rate_per_sq_yd: rate,
      ...(low != null && high != null && high > low ? { range_per_sq_yd: [low, high] } : {}),
      circle_rate_per_sq_yd: circle,
      confidence: lv.confidence || null,
      basis: lv.completedSales || lv.comparableCount ? 'circle rate + comparable sales' : 'government circle rate only',
    },
    missing,
  };
}

/* ------------------------------------------------------------------ */

/** Where this point came from, so the reply can say "I used the centre of your map view". */
function pointSource(p, appState = {}) {
  const near = (q) => q && Math.abs(q.lat - p.lat) < 0.0005 && Math.abs(q.lng - p.lng) < 0.0005;
  if (near(appState.pin)) return 'the user\'s pin';
  const c = appState.viewport?.center;
  if (near(c)) return 'the centre of the map view (no pin dropped): tell the user you used the map centre and they can drop a pin for an exact spot';
  return 'a point the user named';
}

async function scoreLocation(args, ctx) {
  const { lat, lng } = coord(args.lat, args.lng);
  const sector = sectorFor(args.purpose, ctx);
  const raw = await getBackend().scoreLocation({ lat, lng, sector });
  const s = compactScore(raw);
  if (!s) return { point: { lat, lng }, missing: ['score'] };
  ctx.scoredLocation = s;
  ctx.scoredPoint = { lat, lng };
  const { land, missing } = landBlock(s.landValue);
  const d = s.distancesKm || {};
  const distances = {};
  for (const k of ['highway', 'metro', 'rail', 'airport']) {
    if (d[k] != null) distances[k] = km(d[k]);
    else missing.push(`${k} distance`);
  }
  if (s.zoning?.landUseClass == null) missing.push('official land-use class (check the master plan / DTCP)');
  return {
    point: { lat, lng },
    point_is: pointSource({ lat, lng }, ctx.appState),
    purpose: sector,
    score: int(s.overallScore),
    verdict: s.insights?.verdict || null,
    sub_scores_0_100: s.scores
      ? {
          infrastructure: int(s.scores.infrastructure),
          accessibility: int(s.scores.accessibility),
          environment_suitability: int(s.scores.environmentalRisk),
          zone_fit: int(s.scores.zoneCompatibility ?? s.scores.zoneSuitability),
        }
      : null,
    km_to_nearest: distances,
    land,
    zoning: s.zoning
      ? {
          inside_hsiidc_estate: Boolean(s.zoning.insideHsiidc),
          land_use_class: s.zoning.landUseClass || null,
          nearest_hsiidc_km: km(s.zoning.nearestHsiidcKm),
        }
      : null,
    strengths: (s.insights?.strengths || []).slice(0, 2).map((x) => short(x, 120)),
    risks: (s.insights?.cautions || []).slice(0, 3).map((x) => short(x, 130)),
    ...officialChecks(raw?.trust, sector),
    missing,
  };
}

/**
 * Register facts (DTCP licence, regularised colonies, IBBI, CGWB, BMTPC, RERA link) with the
 * agency that publishes each, so the reply can cite them, plus what no public register shows.
 */
function officialChecks(trust, sector) {
  if (!trust || !trust.available) return {};
  const { facts, unknowns } = buildTrustSection(trust, { lang: 'en', sector });
  return {
    official_checks: facts.map((f) => ({
      fact: short(f.text, 220),
      ...(f.detail ? { note: short(f.detail, 120) } : {}),
      source: f.source?.agency || f.source?.name || null,
      ...(f.possibleMatch ? { possible_match_only: true } : {}),
      ...(f.link ? { link: f.link } : {}),
    })),
    not_known_from_public_records: unknowns.map((u) => short(u, 140)),
  };
}

const ASPECTS = ['risks', 'utilities', 'price', 'access', 'policy'];

async function getSiteDetails(args, ctx) {
  const id = siteId(args.site_id);
  const aspects = Array.isArray(args.aspects) && args.aspects.length
    ? args.aspects.map(lower).filter((a) => ASPECTS.includes(a))
    : ['risks', 'utilities', 'price', 'access'];
  const sector = sectorFor(args.purpose, ctx);
  const needContext = aspects.some((a) => ['risks', 'utilities', 'access'].includes(a));
  const b = getBackend();
  const z = await b.getZoneBrief(id, { sector, withContext: needContext });
  if (!z) return { id, missing: ['site'] };
  ctx.rememberSite?.({ id: z.id, name: z.name, district: z.district, lat: z.center?.lat, lng: z.center?.lng });
  const c = z.context || {};
  const out = {
    id: z.id,
    name: z.name,
    district: z.district,
    score: int(z.opportunityScore),
    verdict: z.verdict || null,
    area_acres: acres(z.areaAcres),
  };
  const missing = [];
  if (aspects.includes('price')) {
    const { land, missing: m } = landBlock(z.landValue);
    out.price = land;
    missing.push(...m);
  }
  if (aspects.includes('risks')) {
    const env = c.environmental || {};
    out.risks = {
      key_risk: z.keyRisk || null,
      environment_suitability_0_100: int(z.v3Scores?.environmentalRisk),
      km_to_nearest_low_lying_area: km(env.nearestLowLyingAreaKm),
      km_to_nearest_water_body: km(env.nearestWaterBodyKm),
      km_to_nearest_forest: km(env.nearestForestKm),
      approvals: (z.regulatoryChecklist || []).slice(0, 4).map((r) => `${r.label}: ${String(r.status || '').replace(/_/g, ' ')}`),
    };
    if (env.nearestLowLyingAreaKm == null) missing.push('flood / low-lying-area mapping near this site');
  }
  if (aspects.includes('utilities')) {
    const u = c.utilities || {};
    out.utilities = {
      readiness: z.utilityReadiness || null,
      water_lines_within_2km: u.waterLinesWithin2Km ?? null,
      power_assets_within_2km: u.electricAssetsWithin2Km ?? null,
    };
    if (!u.waterLinesWithin2Km) missing.push('mapped water supply within 2 km (confirm with the municipal / HSIIDC office)');
  }
  if (aspects.includes('access')) {
    const t = c.transport || {};
    const f = c.facilities || {};
    out.access = {
      km_to_nearest_road: km(t.nearestRoadKm),
      km_to_rail: km(t.nearestRailKm),
      km_to_airport: km(t.nearestAirportKm),
      hospitals_within_5km: f.hospitals?.within5Km ?? null,
      schools_within_5km: f.schools?.within5Km ?? null,
    };
  }
  if (aspects.includes('policy')) {
    const rows = await b.retrievePolicy({ sector, keywords: ['clu', 'hsiidc', 'stamp', 'industrial', String(z.district || '').toLowerCase()].filter(Boolean) }).catch(() => []);
    out.policy = (rows || []).slice(0, 2).map((p) => ({ source: p.citation || p.title, excerpt: short(p.excerpt, 180) }));
    if (!out.policy.length) missing.push('policy notes for this site');
  }
  if (z.availability?.status === 'unknown' || !z.availability) missing.push('plot availability (boundary-level data only)');
  out.missing = missing;
  return out;
}

async function searchSites(args, ctx) {
  const sector = sectorFor(args.purpose, ctx);
  const limit = Math.max(1, Math.min(5, Number(args.limit) || 3));
  const exclude = new Set((Array.isArray(args.exclude_ids) ? args.exclude_ids : []).map(String));
  const sort = args.sort === 'price' ? 'price' : 'score';
  const budget = Number(args.max_budget_inr) > 0 ? Math.round(Number(args.max_budget_inr)) : null;
  const minArea = Number(args.min_area_acres) > 0 ? Number(args.min_area_acres) : null;
  const district = args.district ? String(args.district).trim().slice(0, 40) : undefined;

  const query = {
    sector,
    district,
    risk: args.risk === 'low' ? 'low' : undefined,
    limit: Math.min(40, limit + exclude.size + 10),
    candidateCap: sort === 'price' ? CONVERSATIONAL_CANDIDATE_CAP * 2 : CONVERSATIONAL_CANDIDATE_CAP,
  };
  const r = await getBackend().getOpportunities(query);
  let rows = (r.opportunities || []).map(compactOpportunity);
  const priceOf = (z) => z.landValue?.estimatedPerSqYardInr ?? z.landValue?.circleRatePerSqYardInr ?? null;
  // "Cheaper" must really be cheaper: remember the cheapest site the user already saw.
  const shownPrices = rows.filter((z) => exclude.has(z.id)).map(priceOf).filter((p) => p != null);
  const cheapestShown = shownPrices.length ? Math.min(...shownPrices) : null;
  rows = rows.filter((z) => z.id && !exclude.has(z.id));
  if (minArea) rows = rows.filter((z) => Number(z.areaAcres) >= minArea);
  const seen = new Set();
  rows = rows.filter((z) => {
    const key = lower(z.name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (sort === 'price') {
    rows.sort((a, b) => (priceOf(a) ?? Infinity) - (priceOf(b) ?? Infinity));
  }
  const picked = rows.slice(0, limit);
  ctx.searchRows = picked;
  ctx.mapHighlights = picked.map((z, i) => ({ id: z.id, rank: i + 1, name: z.name, opportunityScore: z.opportunityScore, center: z.center }));

  const results = picked.map((z, i) => {
    ctx.rememberSite?.({ id: z.id, name: z.name, district: z.district, lat: z.center?.lat, lng: z.center?.lng });
    const row = {
      rank: i + 1,
      id: z.id,
      name: z.name,
      district: z.district,
      score: int(z.opportunityScore),
      verdict: z.verdict || null,
      rate_per_sq_yd: int(priceOf(z)),
      price_confidence: z.landValue?.confidence || null,
      area_acres: acres(z.areaAcres),
      key_risk: z.keyRisk ? short(z.keyRisk, 90) : null,
      utilities: z.utilityReadiness || null,
    };
    if (budget) {
      const a = affordableArea(budget, z.landValue);
      row.budget_buys_sq_yd = a ? (a.max ? [a.min.spokenSqYd, a.max.spokenSqYd] : a.min.spokenSqYd) : null;
    }
    return row;
  });

  const missing = [];
  if (!results.length) missing.push('no sites matched these filters');
  if (results.some((x) => x.rate_per_sq_yd == null)) missing.push('price for some sites');
  if (budget) missing.push('exact plot sizes on sale (budget_buys_sq_yd is what the budget buys after stamp duty and fees, at the estimated rate)');
  let vsShown = null;
  if (cheapestShown != null && results.length) {
    const cheaper = results.filter((x) => x.rate_per_sq_yd != null && x.rate_per_sq_yd < cheapestShown).length;
    vsShown = cheaper
      ? `${cheaper} of these cost less than the cheapest site already shown (about ₹${Math.round(cheapestShown).toLocaleString('en-IN')}/sq yd)`
      : `none of these is cheaper than the cheapest site already shown (about ₹${Math.round(cheapestShown).toLocaleString('en-IN')}/sq yd); say so plainly`;
  }
  return {
    applied: { purpose: sector, district: district || 'all Haryana (sampled)', sort, ...(budget ? { budget_inr: budget } : {}), ...(args.risk === 'low' ? { risk: 'low' } : {}) },
    results,
    total_matched: r.totalMatched ?? results.length,
    coverage: r.coverage?.mode === 'full_district' ? 'every eligible site in the district' : 'a sample of the largest eligible sites',
    ...(vsShown ? { compared_with_already_shown: vsShown } : {}),
    missing,
  };
}

async function compareSites(args, ctx) {
  const ids = [...new Set((Array.isArray(args.site_ids) ? args.site_ids : []).map(siteId))];
  if (ids.length < 2 || ids.length > 4) badArgs('site_ids needs 2 to 4 distinct site ids');
  const sector = sectorFor(args.purpose, ctx);
  const r = await getBackend().compareZones({ ids, sector });
  const rows = (r.matrix || []).map((z) => {
    ctx.rememberSite?.({ id: z.id, name: z.name, district: z.district });
    return {
      id: z.id,
      name: z.name,
      district: z.district,
      score: int(z.opportunityScore),
      verdict: z.verdict || null,
      rate_per_sq_yd: int(z.landPerSqYard),
      price_confidence: z.landConfidence || null,
      area_acres: acres(z.areaAcres),
      infrastructure: int(z.infrastructure),
      accessibility: int(z.accessibility),
      environment: int(z.environmentalSuitability),
      utilities: z.utilityReadiness || null,
      key_risk: z.keyRisk ? short(z.keyRisk, 90) : null,
    };
  });
  // Keep the order the user asked for, so "#1 vs #2" reads in that order.
  rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  const priced = rows.filter((x) => x.rate_per_sq_yd != null);
  const best = [...rows].sort((a, b) => (b.score ?? -1) - (a.score ?? -1))[0];
  const cheapest = priced.sort((a, b) => a.rate_per_sq_yd - b.rate_per_sq_yd)[0];
  ctx.compared = rows.map((x) => x.id);
  return {
    sites: rows,
    highest_score: best ? best.id : null,
    cheapest: cheapest ? cheapest.id : null,
    missing: rows.length < ids.length ? ['some requested sites were not found'] : [],
  };
}

async function costBreakdown(args, ctx) {
  const size = Number(args.size_sq_yd) > 0 ? Number(args.size_sq_yd) : null;
  const budget = Number(args.budget_inr) > 0 ? Number(args.budget_inr) : null;
  if (!size && !budget) badArgs('give size_sq_yd or budget_inr');
  let landValue = null;
  let where = null;
  const b = getBackend();
  if (args.site_id) {
    const z = await b.getZoneBrief(siteId(args.site_id), { sector: sectorFor(args.purpose, ctx), withContext: false });
    landValue = z?.landValue || null;
    where = { site_id: z?.id, name: z?.name };
  } else if (args.lat != null && args.lng != null) {
    const { lat, lng } = coord(args.lat, args.lng);
    const s = compactScore(await b.scoreLocation({ lat, lng, sector: sectorFor(args.purpose, ctx) }));
    landValue = s?.landValue || null;
    where = { point: { lat, lng } };
  } else {
    badArgs('give site_id, or lat and lng');
  }
  const rate = landValue?.estimatedPerSqYardInr || landValue?.circleRatePerSqYardInr || null;
  if (!rate) return { where, missing: ['land price for this place, so no cost can be worked out'] };
  const circle = landValue.circleRatePerSqYardInr || null;
  const out = { where, rate_per_sq_yd: int(rate), circle_rate_per_sq_yd: int(circle), price_confidence: landValue.confidence || null, fees_as_of: FEES.asOf || null, missing: [] };
  if (!landValue.completedSales && !landValue.comparableCount) out.missing.push('recent sale prices: the rate is the government floor, real deals are often higher');
  if (size) {
    const c = calculateAcquisitionCost({ area: size, unit: 'sqyd', pricePerSqYd: rate, circleRatePerSqYd: circle || undefined });
    const line = (k) => c.lines.find((l) => l.key === k);
    out.for_size = {
      size_sq_yd: Math.round(size),
      land_inr: line('land')?.amount,
      stamp_duty_inr: line('stampDuty')?.amount,
      stamp_duty_pct: line('stampDuty')?.ratePct,
      registration_inr: line('registration')?.amount,
      legal_inr: line('legal')?.amount,
      brokerage_inr: line('brokerage')?.amount,
      total_inr: c.total,
      // How a person says it; quote these, not the raw rupee figures.
      say_total: speakInr(c.total, 'en'),
      say_land: speakInr(line('land')?.amount, 'en'),
    };
  }
  if (budget) {
    const a = affordableArea(budget, landValue);
    out.for_budget = a
      ? {
          budget_inr: Math.round(budget),
          say_budget: speakInr(budget, 'en'),
          buys_sq_yd: a.max ? [a.min.spokenSqYd, a.max.spokenSqYd] : a.min.spokenSqYd,
          buys_acres: a.min.acres,
          all_in_per_sq_yd: a.min.allInPerSqYd,
          low_confidence: a.lowConfidence,
        }
      : null;
    if (!a) out.missing.push('could not work out an area for this budget');
  }
  return out;
}

function findTerm(term) {
  const q = lower(term);
  if (!q) return null;
  const direct = GLOSSARY[q] ? { key: q, ...GLOSSARY[q] } : null;
  if (direct) return direct;
  const hits = detectTerms(q);
  if (hits.length) return hits[0];
  const key = Object.keys(GLOSSARY).find((k) => q.includes(k) || k.includes(q));
  return key ? { key, ...GLOSSARY[key] } : null;
}

async function explainTerm(args) {
  const t = findTerm(args.term);
  if (!t) {
    return { found: false, term: String(args.term || '').slice(0, 40), known_terms: Object.keys(GLOSSARY).slice(0, 25), missing: ['this term is not in the vetted glossary'] };
  }
  return {
    found: true,
    term: t.term,
    plain_english: t.en,
    why_it_matters: t.why,
    hindi: t.hi || null,
    hinglish: t.hl || null,
  };
}

module.exports = {
  scoreLocation,
  getSiteDetails,
  searchSites,
  compareSites,
  costBreakdown,
  explainTerm,
  sectorFor,
  DILIGENCE_STEPS,
};
