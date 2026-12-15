/**
 * Budget → land maths for Ask LOCATIUM.
 *
 * "₹2 crore" means nothing to a first-time buyer until it becomes "about 1,200 sq yd here".
 * This module turns a budget into an affordable plot size using only our own figures: the
 * land-value estimate (circle rate + comps) for the price, and the acquisition-cost service for
 * stamp duty, registration, legal and brokerage. No rate, fee or percentage is invented here.
 */

const { calculateAcquisitionCost, registrationFee } = require('./acquisition-cost.service');

const SQ_YD_PER_ACRE = 4840;
const PROBE_SQ_YD = 1000;

/** Round an area the way people say it: 1,234 → 1,200; 437 → 440; 12,345 → 12,300. */
function speakArea(sqYd) {
  const v = Number(sqYd);
  if (!Number.isFinite(v) || v <= 0) return null;
  if (v < 1000) return Math.round(v / 10) * 10;
  if (v < 10000) return Math.round(v / 100) * 100;
  return Math.round(v / 1000) * 1000;
}

/**
 * Area a budget buys at one price, after purchase costs.
 * Cost is linear in area apart from the registration slab fee, so one probe through the real
 * cost calculator gives the all-in cost per sq yd.
 */
function areaAtPrice(budgetInr, pricePerSqYd, circleRatePerSqYd) {
  const price = Number(pricePerSqYd);
  if (!(budgetInr > 0) || !(price > 0)) return null;
  const probe = calculateAcquisitionCost({
    area: PROBE_SQ_YD,
    unit: 'sqyd',
    pricePerSqYd: price,
    circleRatePerSqYd: circleRatePerSqYd || undefined,
  });
  const registration = probe.lines.find((l) => l.key === 'registration')?.amount || 0;
  const allInPerSqYd = (probe.total - registration) / PROBE_SQ_YD;
  const spendable = budgetInr - registrationFee(budgetInr);
  if (!(allInPerSqYd > 0) || spendable <= 0) return null;
  const sqYd = spendable / allInPerSqYd;
  return {
    sqYd: Math.floor(sqYd),
    spokenSqYd: speakArea(sqYd),
    acres: Math.round((sqYd / SQ_YD_PER_ACRE) * 100) / 100,
    allInPerSqYd: Math.round(allInPerSqYd),
    pricePerSqYd: price,
  };
}

/**
 * Affordable area for a land-value record. Uses the low/high band when the record has one
 * (a scored pin), otherwise the single estimate. Falls back to the circle rate only when no
 * market estimate exists, and says so via `basis`.
 *
 * @returns {null | {
 *   min: object, max: object|null, basis: 'estimate'|'band'|'circle_rate',
 *   confidence: string|null, lowConfidence: boolean,
 * }}
 */
function affordableArea(budgetInr, landValue) {
  if (!budgetInr || !landValue) return null;
  const circle = landValue.circleRatePerSqYardInr || null;
  const est = landValue.estimatedPerSqYardInr || null;
  const low = landValue.estimatedLowPerSqYardInr || null;
  const high = landValue.estimatedHighPerSqYardInr || null;
  const confidence = landValue.confidence || null;
  const lowConfidence = !est || /low|weak|insufficient/i.test(String(confidence || ''));

  if (low && high && high > low) {
    const min = areaAtPrice(budgetInr, high, circle);
    const max = areaAtPrice(budgetInr, low, circle);
    if (min && max) return { min, max, basis: 'band', confidence, lowConfidence };
  }
  if (est) {
    const min = areaAtPrice(budgetInr, est, circle);
    if (min) return { min, max: null, basis: 'estimate', confidence, lowConfidence };
  }
  if (circle) {
    const min = areaAtPrice(budgetInr, circle, circle);
    if (min) return { min, max: null, basis: 'circle_rate', confidence, lowConfidence: true };
  }
  return null;
}

/** Lines for the LIVE DATA block, so the model may quote these figures and the guardrail allows them. */
function renderAffordability(budgetInr, rows = []) {
  const out = [];
  rows.forEach((row, i) => {
    const a = row?.affordable;
    if (!a) return;
    const range = a.max
      ? `${a.min.sqYd}-${a.max.sqYd} sqyd (say ${a.min.spokenSqYd}-${a.max.spokenSqYd})`
      : `${a.min.sqYd} sqyd (say ${a.min.spokenSqYd})`;
    out.push(
      `  ${row.label || `#${i + 1}`}: budget Rs ${budgetInr} buys about ${range} after stamp duty + fees; all-in Rs ${a.min.allInPerSqYd}/sqyd; basis ${a.basis}${a.lowConfidence ? ' (low confidence: say the rate is a rough estimate)' : ''}`
    );
  });
  return out.length ? ['AFFORDABLE AREA (budget after stamp duty, registration, legal, brokerage):', ...out] : [];
}

module.exports = { affordableArea, areaAtPrice, speakArea, renderAffordability, SQ_YD_PER_ACRE };
