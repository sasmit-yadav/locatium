/**
 * Conversation behaviour of Ask LOCATIUM, checked as behaviour rather than exact strings:
 * routing (is anything scored?), slot memory, language of everything the user sees, reply
 * shape (length, one question, no report labels) and that every figure is grounded.
 *
 * Data services and the LLM are stubbed on their module objects, so the suite needs no DB,
 * network or API key.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const investor = require('../src/services/investor-opportunities.service');
const scoring = require('../src/services/scoringOrchestrator');
const llmAdapter = require('../src/services/llm/llm-adapter');
const { allowedNumberSet, extractNumbers } = require('../src/services/assistant-guardrail.service');
const { affordableArea } = require('../src/services/assistant-budget.service');
const { ask, askStream } = require('../src/services/assistant.service');

/* ------------------------------ fixtures ------------------------------ */

const SONIPAT_ZONES = [
  {
    id: 'z-kundli', name: 'HSIIDC Kundli Zone', district: 'Sonipat', opportunityScore: 74, verdict: 'Shortlist',
    zoneType: 'government', areaAcres: 410, center: { lat: 28.86, lng: 77.12 },
    landValue: { estimatedPerSqYardInr: 14730, circleRatePerSqYardInr: 11000, confidence: 'medium', comparableCount: 6 },
  },
  {
    id: 'z-rai', name: 'HSIIDC Rai Zone', district: 'Sonipat', opportunityScore: 69, verdict: 'Review',
    zoneType: 'government', areaAcres: 220, center: { lat: 28.95, lng: 77.1 },
    landValue: { estimatedPerSqYardInr: 12400, circleRatePerSqYardInr: 9500, confidence: 'medium', comparableCount: 3 },
  },
  {
    id: 'z-barhi', name: 'Barhi Industrial Area', district: 'Sonipat', opportunityScore: 61, verdict: 'Review',
    zoneType: 'private', availability: { status: 'available' }, areaAcres: 95, center: { lat: 29.05, lng: 77.0 },
    landValue: { estimatedPerSqYardInr: 9800, circleRatePerSqYardInr: 7600, confidence: 'low', comparableCount: 1 },
  },
];

const SCORED_PIN = {
  overallScore: 62,
  scoringVersion: 'v3-investment',
  scores: { infrastructure: 48, accessibility: 71, environmentalRisk: 66, zoneCompatibility: 58 },
  details: { accessibility: { metrics: { nearestRoadKm: 3.2, nearestRailKm: 9.4 } } },
  landValue: {
    estimatedPerSqYardInr: 15200, circleRatePerSqYardInr: 12000,
    estimatedLowPerSqYardInr: 13100, estimatedHighPerSqYardInr: 17900,
    confidence: 'medium', district: 'Jhajjar',
  },
  zoning: { insideHsiidc: false, nearestHsiidcKm: 4.1 },
  insights: {
    verdict: 'Moderate opportunity',
    summary: 'Executive Summary: The site presents a moderate investment case with mixed infrastructure.',
    cautions: ['Thin social infrastructure within 5 km'],
  },
};

const calls = { opportunities: [], scores: [], districts: 0 };
const originals = {
  getOpportunities: investor.getOpportunities,
  listDistricts: investor.listDistricts,
  scoreLocation: scoring.scoreLocation,
  isEnabled: llmAdapter.isEnabled,
  streamChat: llmAdapter.streamChat,
  complete: llmAdapter.complete,
};

test.before(() => {
  investor.getOpportunities = async (q) => {
    calls.opportunities.push(q);
    const rows = q.district === 'Sonipat' || !q.district ? SONIPAT_ZONES : [];
    return { opportunities: rows, coverage: { mode: 'capped' }, totalCandidates: rows.length, totalMatched: rows.length, filters: q, mapHighlights: [] };
  };
  investor.listDistricts = async () => {
    calls.districts += 1;
    return { districts: ['Sonipat', 'Gurugram'] };
  };
  scoring.scoreLocation = async (input) => {
    calls.scores.push(input);
    return SCORED_PIN;
  };
  llmAdapter.isEnabled = () => false;
});

test.after(() => Object.assign(investor, { getOpportunities: originals.getOpportunities, listDistricts: originals.listDistricts }));
test.after(() => { scoring.scoreLocation = originals.scoreLocation; });
test.after(() => Object.assign(llmAdapter, { isEnabled: originals.isEnabled, streamChat: originals.streamChat, complete: originals.complete }));
test.beforeEach(() => {
  calls.opportunities = [];
  calls.scores = [];
  calls.districts = 0;
});

/* ------------------------------ helpers ------------------------------ */

const LABEL_LEAKS = /Executive Summary|Verdict|Breakdown|Why it matters|Watch-out|Connectivity:|Summary:/i;

function words(text) {
  return String(text).trim().split(/\s+/).filter(Boolean).length;
}

function questions(text) {
  return (String(text).match(/[?？]/g) || []).length;
}

/** Script check that ignores zone names (data proper nouns stay in Latin script). */
function scriptOf(text) {
  let t = String(text);
  for (const z of SONIPAT_ZONES) t = t.split(z.name).join(' ');
  t = t.replace(/\b(HSIIDC|CLU|EIA|PDF|p10|p50|p90|Locatium|LOCATIUM)\b/g, ' ');
  const dev = (t.match(/[ऀ-ॿ]/g) || []).length;
  const lat = (t.match(/[A-Za-z]/g) || []).length;
  return { dev, lat, devRatio: dev + lat ? dev / (dev + lat) : 0 };
}

function assertLanguage(text, lang, what = 'reply') {
  const { devRatio } = scriptOf(text);
  if (lang === 'hi') {
    assert.ok(devRatio > 0.85, `${what} should be Devanagari Hindi: ${text}`);
    assert.doesNotMatch(text, LABEL_LEAKS, `${what} leaks an English label`);
  } else {
    assert.ok(devRatio === 0, `${what} should be Roman script (${lang}): ${text}`);
  }
}

/** Everything the user can see in a turn, apart from data proper nouns. */
function visibleStrings(res) {
  return [
    res.answer,
    ...(res.followUpLabels || res.followUps || []),
    ...(res.mapActions || []).map((a) => a.label),
    ...(res.actionProposals || []).map((a) => a.confirm || a.label),
    res.disclaimer,
    ...(res.beginner?.terms || []).flatMap((t) => [t.explanation, t.why]),
  ].filter(Boolean);
}

/** Every non-structural figure in the reply must come from the grounding output. */
function assertGrounded(answer, sources) {
  const allowed = allowedNumberSet(sources.join('\n'));
  for (const n of extractNumbers(answer)) {
    if (Number.isInteger(n.value) && n.value <= 12) continue; // list markers, #refs
    if (/#\s*$/.test(n.before)) continue;
    if (n.value === 100 && /\/\s*$/.test(n.before)) continue; // "62/100" scale
    const ok = [...allowed].some((a) => a === n.value || (a && Math.abs(a - n.value) / a <= 0.02));
    assert.ok(ok, `ungrounded figure ${n.raw} in: ${answer}`);
  }
}

const BUDGET = {
  en: 'I have 2 crore rupees',
  hi: 'मेरे पास 2 करोड़ रुपये हैं',
  hinglish: 'mere paas 2 crore rupay hai',
};

/* ------------------------- budget statement, no pin ------------------------- */

for (const [lang, query] of Object.entries(BUDGET)) {
  test(`[${lang}] budget statement with no pin: no score, budget remembered, one short question`, async () => {
    const res = await ask({ query });
    assert.equal(res.language.reply, lang);
    assert.equal(res.scoredLocation, null, 'nothing may be scored without a pin');
    assert.equal(calls.scores.length, 0);
    assert.equal(calls.opportunities.length, 0, 'no search before the purpose is known');
    assert.equal(res.session.state.budgetInr, 2_00_00_000);
    assert.equal(res.dialogue.ask, 'purpose');
    assert.equal(questions(res.answer), 1, res.answer);
    assert.ok(words(res.answer) < 60, `too long (${words(res.answer)} words): ${res.answer}`);
    assert.doesNotMatch(res.answer, /\/100|score|स्कोर/i);
    for (const s of visibleStrings(res)) assertLanguage(s, lang, `visible text "${s}"`);
    assert.ok(res.followUps.length <= 3);
    assert.equal(res.disclaimer, null, 'no disclaimer on a conversational turn');
  });
}

test('the map centre is never scored for a budget statement, even when the client sends it', async () => {
  const res = await ask({ query: BUDGET.hinglish, viewLat: 28.5405, viewLng: 76.3435 });
  assert.equal(calls.scores.length, 0);
  assert.equal(res.scoredLocation, null);
});

/* ------------------------- need follow-up → options ------------------------- */

const NEED = {
  en: 'I need a warehouse near Sonipat',
  hi: 'गोदाम चाहिए, सोनीपत के पास',
  hinglish: 'godown chahiye, sonipat ke paas',
};

for (const [lang, query] of Object.entries(NEED)) {
  test(`[${lang}] need follow-up searches our data and every figure is grounded`, async () => {
    const first = await ask({ query: BUDGET[lang] });
    const res = await ask({ query, session: first.session });
    assert.equal(res.dialogue.route, 'search');
    assert.equal(calls.scores.length, 0, 'a search must not score anything');
    assert.equal(calls.opportunities.length, 1);
    const q = calls.opportunities[0];
    assert.equal(q.district, 'Sonipat');
    assert.equal(q.sector, 'industrial');
    // The budget buys a plot inside a zone; it must not cap the whole zone's cost.
    assert.equal(q.maxLandCr, undefined);
    // 2-3 options by name, from the data
    const named = SONIPAT_ZONES.filter((z) => res.answer.includes(z.name)).length;
    assert.ok(named >= 2 && named <= 3, res.answer);
    // budget → land maths comes from land-value + acquisition-cost
    const area = affordableArea(2_00_00_000, SONIPAT_ZONES[0].landValue);
    assert.ok(area, 'affordable area computed from our data');
    assertGrounded(res.answer, [
      JSON.stringify(SONIPAT_ZONES),
      JSON.stringify(area),
      'budget 20000000',
    ]);
    assert.ok(res.answer.trim().endsWith('?'), 'ends on a question');
    assert.doesNotMatch(res.answer, LABEL_LEAKS);
    assertLanguage(res.answer.replace(/^\d\..*$/gm, ''), lang, 'prose');
    for (const s of visibleStrings(res).slice(1)) assertLanguage(s, lang, `visible text "${s}"`);
    assert.equal(res.session.state.purpose, 'warehouse');
    assert.equal(res.session.state.budgetInr, 2_00_00_000, 'budget never re-asked or lost');
    assert.ok(res.disclaimer, 'disclaimer shown once, on the first data answer');
    assert.ok(res.followUps.length <= 3);
  });
}

test('slots already answered are never asked again, and the disclaimer is not repeated', async () => {
  const a = await ask({ query: 'mere paas 2 crore rupay hai' });
  const b = await ask({ query: 'godown chahiye, sonipat ke paas', session: a.session });
  const c = await ask({ query: 'godown chahiye', session: b.session });
  assert.notEqual(c.dialogue.ask, 'purpose');
  assert.notEqual(c.dialogue.ask, 'budget');
  assert.equal(c.disclaimer, null);
});

test('a purpose without a budget asks for the budget, then searches', async () => {
  const a = await ask({ query: 'I want land for a factory' });
  assert.equal(a.dialogue.ask, 'budget');
  assert.equal(questions(a.answer), 1);
  const b = await ask({ query: 'about 50 lakh', session: a.session });
  assert.equal(b.dialogue.route, 'search');
  assert.equal(b.session.state.budgetInr, 50_00_000);
  assert.equal(calls.opportunities.at(-1).maxLandCr, undefined);
});

test('a search lists each zone once, even when the data has several parcels with one name', async () => {
  const dup = { ...SONIPAT_ZONES[0], id: 'z-kundli-2', areaAcres: 1365 };
  const saved = investor.getOpportunities;
  investor.getOpportunities = async (q) => ({ opportunities: [SONIPAT_ZONES[0], dup, ...SONIPAT_ZONES.slice(1)], coverage: { mode: 'capped' }, filters: q, mapHighlights: [] });
  try {
    const a = await ask({ query: 'I have 2 crore rupees' });
    const b = await ask({ query: 'I need a warehouse near Sonipat', session: a.session });
    const count = b.answer.split(SONIPAT_ZONES[0].name).length - 1;
    assert.equal(count, 1, b.answer);
    assert.doesNotMatch(b.answer, /\bac\b|acre/i, 'no parcel sizes for a plot buyer');
  } finally {
    investor.getOpportunities = saved;
  }
});

/* ------------------------------- greeting ------------------------------- */

const HELLO = { en: 'hello', hi: 'नमस्ते', hinglish: 'hi, kya haal hai' };

for (const [lang, query] of Object.entries(HELLO)) {
  test(`[${lang}] greeting gets a greeting and an offer of help, no data`, async () => {
    const res = await ask({ query });
    assert.equal(res.dialogue.act, 'greeting');
    assert.equal(calls.scores.length + calls.opportunities.length, 0);
    assert.equal(res.scoredLocation, null);
    assert.deepEqual(res.opportunities, []);
    assert.ok(words(res.answer) < 45, res.answer);
    assert.equal(questions(res.answer), 1);
    assert.doesNotMatch(res.answer, /\d/);
    for (const s of visibleStrings(res)) assertLanguage(s, lang, `visible text "${s}"`);
  });
}

test('casual small talk stays brief and relaxed, then steers back', async () => {
  const res = await ask({ query: 'thanks bro' });
  assert.equal(res.dialogue.act, 'smalltalk');
  assert.ok(words(res.answer) < 25, res.answer);
  assert.match(res.answer, /\?$/);
  const off = await ask({ query: 'who won the cricket match yesterday' });
  assert.equal(off.dialogue.act, 'smalltalk');
  assert.match(off.answer, /land|zameen|ज़मीन/i);
});

/* ------------------------------ explain term ------------------------------ */

const CIRCLE = { en: 'what is a circle rate?', hi: 'सर्कल रेट क्या होता है?', hinglish: 'circle rate kya hota hai' };

for (const [lang, query] of Object.entries(CIRCLE)) {
  test(`[${lang}] "what is a circle rate" gets a plain explanation and no score`, async () => {
    const res = await ask({ query });
    assert.equal(res.dialogue.act, 'explain_term');
    assert.equal(res.scoredLocation, null);
    assert.equal(calls.scores.length + calls.opportunities.length, 0);
    assert.match(res.answer, lang === 'hi' ? /सरकार/ : /government|sarkar/i);
    assert.deepEqual(res.beginner.terms, [], 'explained inline, no separate glossary card');
    assert.ok(words(res.answer) < 70, res.answer);
    for (const s of visibleStrings(res)) assertLanguage(s, lang, `visible text "${s}"`);
  });
}

/* ------------------------------ pinned place ------------------------------ */

const HOW_IS_IT = { en: 'How is this place?', hi: 'यह जगह कैसी है?', hinglish: 'kaisi jagah hai?' };

for (const [lang, query] of Object.entries(HOW_IS_IT)) {
  test(`[${lang}] pin + "how is this place": short verdict, 1-2 reasons, a question; details in the card`, async () => {
    const res = await ask({ query, lat: 28.5405, lng: 76.3435 });
    assert.equal(calls.scores.length, 1);
    assert.equal(res.dialogue.route, 'score');
    assert.ok(res.scoredLocation?.scores, 'breakdown travels in the card payload');
    assert.match(res.answer, /62\/100/);
    assert.ok(words(res.answer) < 70, `${words(res.answer)} words: ${res.answer}`);
    assert.equal(questions(res.answer), 1);
    assert.ok(res.answer.trim().endsWith('?'));
    assert.doesNotMatch(res.answer, LABEL_LEAKS);
    assert.doesNotMatch(res.answer, /p10|p50|p90|infra \d|Executive/i, 'no breakdown dump in the bubble');
    assertGrounded(res.answer, [JSON.stringify(SCORED_PIN), '3.2']);
    for (const s of visibleStrings(res)) assertLanguage(s, lang, `visible text "${s}"`);
  });
}

test('"how is this place" without a pin asks for one instead of scoring the map centre', async () => {
  const res = await ask({ query: 'kaisi jagah hai?', viewLat: 28.54, viewLng: 76.34 });
  assert.equal(res.dialogue.ask, 'pin');
  assert.equal(calls.scores.length, 0);
});

test('an explicit "is jagah ka score" may use the map centre', async () => {
  const res = await ask({ query: 'is jagah ka score batao', viewLat: 28.54, viewLng: 76.34 });
  assert.equal(calls.scores.length, 1);
  assert.equal(calls.scores[0].lat, 28.54);
  assert.ok(res.scoredLocation);
});

/* -------------------------------- guardrail -------------------------------- */

function streamOf(text) {
  return async function* fakeStream() {
    const pieces = text.match(/.{1,9}/gs);
    for (const p of pieces) yield { type: 'token', text: p };
    yield { type: 'done', provider: 'stub', model: 'stub' };
  };
}

async function runStream(input) {
  const events = [];
  for await (const e of askStream(input)) events.push(e);
  return events;
}

test('guardrail: a fake figure in the first sentence → one clean regenerated reply, never two', async () => {
  // These three tests cover the rule-based pipeline's own guardrail, which stays behind
  // ASSISTANT_AGENT_ENABLED=false; the agent's guardrail is covered in assistant-agent.test.js.
  process.env.ASSISTANT_AGENT_ENABLED = 'false';
  llmAdapter.isEnabled = () => true;
  let completeCalls = 0;
  llmAdapter.streamChat = () => streamOf('HSIIDC Kundli Zone is going for ₹99,999 per sq yd. It is a strong pick. Shall I show it?')();
  llmAdapter.complete = async () => {
    completeCalls += 1;
    return { text: 'HSIIDC Kundli Zone is the best match, at around ₹15,000 per sq yd. Shall I show it on the map?', provider: 'stub', model: 'stub' };
  };
  try {
    const first = await ask({ query: 'mere paas 2 crore rupay hai', language: 'en' });
    const events = await runStream({ query: 'I need a warehouse near Sonipat with 2 cr guardrail-a', session: first.session, language: 'en' });
    const finals = events.filter((e) => e.type === 'final');
    const streamed = events.filter((e) => e.type === 'token').map((e) => e.text).join('');
    assert.equal(finals.length, 1);
    assert.equal(events.filter((e) => e.type === 'guardrail').length, 0, 'no "verified version" swap');
    assert.equal(streamed, finals[0].payload.answer, 'what streamed is exactly the final answer');
    assert.doesNotMatch(streamed, /99,999/);
    assert.equal(completeCalls, 1, 'regenerated once with the error fed back');
    assert.equal(finals[0].payload.method, 'llm_regenerated');
  } finally {
    llmAdapter.isEnabled = () => false;
    delete process.env.ASSISTANT_AGENT_ENABLED;
  }
});

test('guardrail: a fake figure later in the reply drops only that sentence', async () => {
  process.env.ASSISTANT_AGENT_ENABLED = 'false';
  llmAdapter.isEnabled = () => true;
  llmAdapter.streamChat = () => streamOf('HSIIDC Kundli Zone looks like the best match. Its rate is about ₹15,000 per sq yd. Prices there will hit ₹55,555 soon. Shall I show it on the map?')();
  llmAdapter.complete = async () => { throw new Error('should not regenerate'); };
  try {
    const first = await ask({ query: 'mere paas 2 crore rupay hai', language: 'en' });
    const events = await runStream({ query: 'I need a warehouse near Sonipat guardrail-b', session: first.session, language: 'en' });
    const streamed = events.filter((e) => e.type === 'token').map((e) => e.text).join('');
    const final = events.find((e) => e.type === 'final').payload;
    assert.equal(streamed, final.answer);
    assert.doesNotMatch(streamed, /55,555/);
    assert.match(streamed, /15,000/);
    assert.ok(streamed.trim().endsWith('?'));
    assert.equal(final.method, 'llm');
  } finally {
    llmAdapter.isEnabled = () => false;
    delete process.env.ASSISTANT_AGENT_ENABLED;
  }
});

test('guardrail: wrong language or a second failure falls back to the deterministic reply, still once', async () => {
  process.env.ASSISTANT_AGENT_ENABLED = 'false';
  llmAdapter.isEnabled = () => true;
  llmAdapter.streamChat = () => streamOf('This is the best area for your warehouse needs in the district. Shall I show it?')();
  llmAdapter.complete = async () => ({ text: 'Still English text that should have been Hindi for this user.' });
  try {
    const first = await ask({ query: 'मेरे पास 2 करोड़ रुपये हैं' });
    const events = await runStream({ query: 'गोदाम चाहिए, सोनीपत के पास', session: first.session });
    const tokens = events.filter((e) => e.type === 'token');
    const final = events.find((e) => e.type === 'final').payload;
    assert.equal(tokens.length, 1, 'shown once');
    assert.equal(tokens[0].text, final.answer);
    assert.equal(final.method, 'rule_based_guardrail');
    assertLanguage(final.answer.replace(/^\d\..*$/gm, ''), 'hi', 'fallback');
  } finally {
    llmAdapter.isEnabled = () => false;
    delete process.env.ASSISTANT_AGENT_ENABLED;
  }
});

test('a misspelt zone name is restored from the data; an invented one is dropped', () => {
  const style = require('../src/services/assistant-style.service');
  const ctx = 'RANKED ZONES (only these exist — never invent others):\n  #1 [z:1] HSIIDC Sonipat Zone (Sonipat) — 63/100 | Rs 15,500/sqyd\n  #2 [z:2] Mapsko Buildwell (Sonipat) — 56/100';
  const out = style.filterText(
    'Here are two spots.\n1. HSIIDC Sonarat Zone — government hub, Rs 15,500 per sq yd.\n2. Fakeville Industrial Estate — cheap.\nShall I show #1 on the map?',
    { contextText: ctx, lang: 'en' }
  ).text;
  assert.match(out, /HSIIDC Sonipat Zone/);
  assert.doesNotMatch(out, /Sonarat|Fakeville/);
});
