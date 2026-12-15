const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extractEntities,
  detectIntents,
  detectDistrict,
  parseBudgetInr,
} = require('../src/services/assistant-nlu.service');
const { ruleBasedAnswer, buildMapActions, buildFollowUps } = require('../src/services/assistant.service');

test('budget conversation asks for purpose once, then searches without inventing a selected point', () => {
  const { planTurn } = require('../src/services/assistant-dialogue.service');
  const nlu = extractEntities('mere paas 2 crore rupay hai', {}, { lat: null, lng: null });
  assert.equal(nlu.hasPoint, false);
  assert.equal(nlu.budgetInr, 20_000_000);
  const first = planTurn({ query: 'mere paas 2 crore rupay hai', memory: { state: {} } });
  assert.equal(first.act, 'budget_statement');
  assert.equal(first.ask, 'purpose');
  assert.equal(first.state.budgetInr, 20_000_000);
  // Budget + purpose is enough: search (district optional) instead of interrogating further.
  const second = planTurn({ query: 'warehouse', memory: { state: { ...first.state, asked: ['purpose'] } } });
  assert.equal(second.route, 'search');
  assert.equal(second.state.purpose, 'warehouse');
  assert.equal(second.state.budgetInr, 20_000_000);
});

test('Hindi budget turns ask a single useful question and expose no irrelevant actions', async () => {
  const { ask, askStream } = require('../src/services/assistant.service');
  const input = { query: 'mere paas 2 crore rupay hai', language: 'hi', lat: null, lng: null };
  const answer = await ask(input);
  assert.match(answer.answer, /बजट/);
  assert.match(answer.answer, /2 करोड़/);
  assert.doesNotMatch(answer.answer, /This pin|Executive Summary|Breakdown/);
  assert.equal(answer.scoredLocation, null);
  assert.deepEqual(answer.mapActions, []);
  assert.deepEqual(answer.actionProposals, []);
  // Chips answer the question just asked, in the reply language.
  assert.equal(answer.followUps.length, 3);
  assert.ok(answer.followUps.every((chip) => /[ऀ-ॿ]/.test(chip)));
  assert.equal(answer.session.state.budgetInr, 20_000_000);
  assert.equal(answer.session.state.sectorConfirmed, false);
  assert.deepEqual(answer.session.state.asked, ['purpose']);
  const events = [];
  for await (const event of askStream(input)) events.push(event);
  const final = events.find((event) => event.type === 'final');
  assert.equal(final.payload.answer, answer.answer);
});

test('NLU handles Hinglish and typos', () => {
  const a = extractEntities('ye jagah industrial ke liye kaisi hai?', {}, { lat: 28.4, lng: 76.9 });
  assert.ok(a.intents.includes('score'));

  const b = extractEntities('gurgaon me best warehouse under 5 cr', {});
  assert.equal(b.district, 'Gurugram');
  assert.equal(b.budgetInr, 50000000);
  assert.ok(b.intents.includes('opportunities'));

  assert.equal(detectDistrict('zones in gurgoan'), 'Gurugram');
  assert.equal(parseBudgetInr('budget 50 lakh'), 5000000);
});

test('NLU multi-intent and session follow-up', () => {
  const intents = detectIntents('best zones and land rate in faridabad', {});
  assert.ok(intents.includes('opportunities') || intents.includes('land'));

  const follow = extractEntities('same for sonipat', {
    lastIntent: 'opportunities',
    district: 'Gurugram',
    budgetInr: 3e7,
  });
  assert.equal(follow.district, 'Sonipat');
});

test('clarifies when ask is too vague', () => {
  const e = extractEntities('find zones', {}, {});
  assert.equal(e.clarification.needed, true);
});

test('rule-based answer uses grounding', () => {
  const context = {
    primaryIntent: 'score',
    intents: ['score', 'land'],
    sector: 'industrial',
    scoredLocation: {
      overallScore: 72,
      scoringVersion: 'v3-investment',
      scores: { infrastructure: 80, accessibility: 70, environmentalRisk: 65, zoneCompatibility: 75 },
      distancesKm: { highway: 1.2, metro: 4.5 },
      insights: { verdict: 'Moderate opportunity', summary: 'Solid corridor access.', cautions: ['Check CLU'] },
      landValue: { estimatedPerSqYardInr: 12000, circleRatePerSqYardInr: 9000, district: 'Gurugram' },
    },
    opportunities: [],
    notes: [],
  };
  const text = ruleBasedAnswer('score this', context);
  assert.match(text, /72\/100/);
  assert.match(text, /12,000/);
  assert.match(text, /highway/);
});

test('map actions and follow-ups', () => {
  const actions = buildMapActions({
    opportunities: [{ id: 'z1', name: 'IMT Manesar', center: { lng: 76.9, lat: 28.35 }, opportunityScore: 70 }],
    mapHighlights: [{ id: 'z1', rank: 1 }],
    mapPoint: null,
    scoredLocation: null,
  });
  assert.ok(actions.some((a) => a.type === 'flyTo'));
  assert.ok(actions.some((a) => a.type === 'openInvestor'));

  const chips = buildFollowUps({
    scoredLocation: { overallScore: 70, landValue: { district: 'Gurugram' } },
    sector: 'industrial',
    opportunities: [{ id: 1 }],
    district: 'Gurugram',
  });
  assert.ok(chips.length >= 2);
});

test('NLU reads diligence, act, cheaper follow-ups like a human', () => {
  const diligence = detectIntents('what should I do next');
  assert.ok(diligence.includes('diligence'), JSON.stringify(diligence));

  const risks = detectIntents('risks?', { lastIntent: 'opportunities' });
  assert.equal(risks[0], 'risk');

  const act = extractEntities('yes add it', {
    lastIntent: 'opportunities',
    lastResults: [{ id: 'z1', name: 'IMT Manesar' }],
    lastProposals: [{ type: 'addToPipeline', params: { zoneId: 'z1' } }],
  });
  assert.equal(act.primaryIntent, 'act');
  assert.equal(act.confirmTurn, true);

  const cheap = extractEntities('too expensive', {
    lastIntent: 'opportunities',
    district: 'Gurugram',
    budgetInr: 5e7,
    lastResults: [{ id: 'z1' }],
  }, { lat: 28.45, lng: 77.03 });
  assert.equal(cheap.preference, 'cheaper');
  assert.ok(cheap.budgetInr < 5e7);
  assert.equal(cheap.clarification.needed, false);
  assert.ok(cheap.intents.includes('opportunities'), JSON.stringify(cheap.intents));
});

test('rule-based answer covers diligence and land band', () => {
  const text = ruleBasedAnswer('what next', {
    primaryIntent: 'diligence',
    intents: ['diligence'],
    diligence: { steps: ['Confirm CLU vs intended use.'], extra: [] },
    forecast: { p10: 9000, p50: 12000, p90: 16000, confidence: 'medium' },
    pendingAct: { type: 'addToPipeline', params: { zoneId: 'z1' } },
    opportunities: [],
    notes: [],
  });
  assert.match(text, /CLU/);
  assert.match(text, /12,000/);
  assert.match(text, /Confirm/i);
});
