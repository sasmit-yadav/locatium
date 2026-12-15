/**
 * Ask LOCATIUM — spatial investment copilot.
 *
 * Turn pipeline:
 *   memory → overrides → reference resolution → (optional) standalone rewrite
 *          → grounding (deadline-bounded) → context compaction → LLM (streamed)
 *          → groundedness verification → memory update + telemetry
 *
 * Design commitments:
 *  - PostGIS/grounding data is the only source of facts; the model narrates, it never supplies numbers.
 *  - Every stage degrades instead of failing: no LLM → rule-based answer; slow grounding → partial
 *    answer; failed verification → deterministic answer. A turn always returns something honest.
 *  - Latency is a feature: tokens stream as they are produced, context is budgeted, and a chat turn
 *    never blocks on a cold full-district scan.
 */

const crypto = require('crypto');
const llmAdapter = require('./llm/llm-adapter');
const telemetry = require('./llm/llm-telemetry');
const { fetchGroundingContext } = require('./assistant-grounding.service');
const { renderContext } = require('./assistant-context.service');
const memoryService = require('./assistant-memory.service');
const { verifyGrounding } = require('./assistant-guardrail.service');
const language = require('./assistant-language.service');
const { localizeTurn } = require('./assistant-i18n.service');
const beginner = require('./assistant-beginner.service');
const actions = require('./assistant-actions.service');
const dialogue = require('./assistant-dialogue.service');
const replyService = require('./assistant-reply.service');
const style = require('./assistant-style.service');
const { affordableArea, renderAffordability } = require('./assistant-budget.service');
const redisCache = require('./redis-cache.service');
const { AppError } = require('../middleware/error.middleware');
const agent = require('./assistant-agent.service');
const { deriveAppState } = require('./assistant-appstate.service');

const SYSTEM_PROMPT = `You are Ask LOCATIUM — a friendly, knowledgeable person at a land counter in Haryana, India, helping people (many buying land for the first time) find and check land. Chat like a helpful human would, but take every fact ONLY from the LIVE DATA block of this turn.

How to reply:
- Answer what they actually asked in your FIRST sentence. No preamble, no restating the question.
- 2-5 short, conversational sentences. No headings, no section labels (never write "Executive Summary", "Verdict", "Breakdown", "Why it matters", "Note:"), no bold titles.
- Use at most 2-3 numbers, rounded the way people say them ("around ₹15,000 per sq yd", "about 1,200 sq yd"). In an option list, give each option at most one figure.
- Options: 2-3 at most, one per line as "1. Name — short reason, price." Refer to them as #1, #2 so the user can follow up.
- End with ONE useful question or next step (REPLY PLAN suggests one).
- Explain jargon (circle rate, stamp duty, CLU, EIA, p50) in a few plain words, inline, only when you use it.
- Go deeper (score breakdown, price band, distances, risks) only when the user asks — the app shows details in a card.
- Be honest about uncertainty, like a person: "we don't have a firm recent price here; our rough estimate is ₹X".
- Small talk: one warm line, then steer back to land. If they are casual ("bro", "yaar"), you can be relaxed too.
- Follow-ups: a question about "here" / the pin is about the pin; "#1" / "#2" means the last shortlist; "too expensive" means cheaper options; "yes" / "do it" means the last proposed action.

Hard rules:
- NEVER invent scores, ₹ figures, areas, distances, zone names or policy claims. Every number must appear in LIVE DATA (rounding is fine). If it is missing, say you don't have it.
- Never work out new figures yourself (no multiplying a budget by a rate). Use the AFFORDABLE AREA lines when present.
- Never name a zone that is not in RANKED ZONES.
- Never say an action is done. Saving, emailing and reports only happen when the user taps Confirm — say what Confirm will do.
- You are a screening aid, not a valuer or lawyer. If asked whether to buy, give the evidence and suggest proper checks.
- Reply ONLY in the language named in the LANGUAGE line — every word of it.`;

const CACHE_TTL_MS = Number(process.env.ASSISTANT_ANSWER_CACHE_TTL_MS) || 5 * 60 * 1000;
const CACHE_MAX = 200;
const ANSWER_CACHE = new Map();

const LLM_TIMEOUT_MS = Number(process.env.ASSISTANT_LLM_TIMEOUT_MS) || 20000;
const LLM_MAX_TOKENS = Number(process.env.ASSISTANT_LLM_MAX_TOKENS) || 420;

function formatInr(n) {
  if (n == null || Number.isNaN(Number(n))) return null;
  return `₹${Number(n).toLocaleString('en-IN')}`;
}

function buildMapActions(context) {
  const actions = [];
  const top = context.opportunities?.[0];
  if (top?.center?.lng != null && top?.center?.lat != null) {
    actions.push({
      type: 'flyTo',
      label: `Fly to ${top.name}`,
      lng: top.center.lng,
      lat: top.center.lat,
      zoom: 12,
      name: top.name,
      zoneId: top.id,
    });
  } else if (context.scoredLocation && context.mapPoint) {
    actions.push({
      type: 'flyTo',
      label: 'Center on this site',
      lng: context.mapPoint.lng,
      lat: context.mapPoint.lat,
      zoom: 13,
      name: 'Scored location',
    });
  }

  if (context.opportunities?.length) {
    actions.push({
      type: 'highlightOpportunities',
      label: 'Pin top matches',
      highlights: context.mapHighlights || [],
    });
    actions.push({ type: 'openInvestor', label: 'Open Investor workspace' });
    context.opportunities.slice(0, 3).forEach((z, i) => {
      if (z.center?.lng == null) return;
      actions.push({
        type: 'flyTo',
        label: `#${i + 1} ${z.name}`,
        lng: z.center.lng,
        lat: z.center.lat,
        zoom: 12,
        name: z.name,
        zoneId: z.id,
      });
    });
  }
  if (context.scoredLocation) {
    actions.push({ type: 'openAnalysis', label: 'Open Analysis brief' });
  }
  return actions.slice(0, 8);
}

function buildFollowUps(context) {
  const chips = [];
  if (context.clarification?.suggestions?.length) {
    return context.clarification.suggestions;
  }
  if (context.opportunities?.length) {
    const top = context.opportunities[0];
    chips.push(top?.name ? `What are the risks on #1?` : 'What are the risks here?');
    chips.push('Too expensive — show cheaper');
    chips.push('Walk me through diligence');
    if (top?.id) chips.push('Add #1 to pipeline');
  }
  if (context.scoredLocation) {
    chips.push('Land price band here');
    chips.push('What is missing nearby — hospitals and schools?');
  }
  if (context.diligence && !chips.includes('Add #1 to pipeline')) {
    chips.push('Generate a PDF for #1');
  }
  if (context.primaryIntent === 'help' || !chips.length) {
    chips.push('Score this site for industry');
    chips.push('Best industrial in Gurugram under 5 crore');
    chips.push('I am new — how does this work?');
    chips.push('What should I do after I like a zone?');
  }
  return [...new Set(chips)].slice(0, 4);
}

function ruleBasedAnswer(query, context) {
  // Conversational turns, option lists and pin verdicts: short, human, in the user's language.
  const composed = replyService.compose(context);
  if (composed) return composed;

  const lang = context.replyLanguage || 'en';
  const hi = lang === 'hi';
  const hinglish = lang === 'hinglish';
  const choose = (english, hindi, roman = english) => (hi ? hindi : hinglish ? roman : english);

  if (context.clarification?.needed) {
    const slot = /click a point|map/i.test(context.clarification.question || '') ? 'pin' : 'purpose';
    return replyService.askSlot(slot, context.dialogue?.state || {}, lang);
  }

  if (context.primaryIntent === 'help' && !context.glossary?.length) {
    return choose(
      'I can help you check a place or find land using Locatium’s records. Are you looking at a particular plot, or exploring options within a budget?',
      'मैं Locatium के आँकड़ों से किसी जगह की जाँच या ज़मीन के विकल्प खोजने में मदद कर सकता हूँ। कोई खास प्लॉट देख रहे हैं, या बजट के हिसाब से जगह ढूँढनी है?',
      'Locatium ke data se main jagah check karne aur options dhoondhne mein help kar sakta hoon. Koi plot dekh rahe ho, ya budget ke hisaab se options chahiye?'
    );
  }

  // A fallback must keep the requested language even when provider narration fails.
  if ((hi || hinglish) && !context.glossary?.length) {
    if (context.compare?.zones?.length) {
      return context.compare.zones.map((z, i) => `${i + 1}. ${z.name} — ${choose('', 'स्कोर', 'score')} ${z.opportunityScore}/100`).join('\n') +
        '\n' + choose('', 'इनमें से किसे और करीब से देखें?', 'Inme se kise detail mein dekhein?');
    }
    if (context.diligence?.steps?.length) {
      return choose('', 'अगला कदम मालिकाना हक़, ज़मीन के उपयोग की मंज़ूरी और खरीद के कुल खर्च की जाँच है। सरकारी रिकॉर्ड और कागज़ किसी भरोसेमंद स्थानीय वकील से जँचवाएँ। क्या पहले कुल खर्च देखें?',
        'Agla step malikana haq, zameen ke use ki permission aur total kharche ki jaanch hai. Sarkari records aur kaagaz kisi bharosemand local vakil se check karwayein. Pehle total kharcha dekhein?');
    }
    if (context.forecast?.p50 != null) {
      const rate = replyService.speakInr(context.forecast.p50, lang);
      return choose('', `यहाँ आम भाव करीब ${rate} प्रति वर्ग गज है — यह आज का अंदाज़ा है, भविष्य की कीमत नहीं। क्या कुल खरीद खर्च देखें?`,
        `Yahan aam rate karib ${rate} per gaj hai — ye aaj ka andaaza hai, future price nahi. Total kharcha dekhein?`);
    }
    return choose('', 'इस सवाल का पक्का जवाब अभी हमारे डेटा में नहीं है। किस जगह या ज़िले की बात कर रहे हैं?',
      'Is sawaal ka pakka jawab abhi hamare data mein nahi hai. Kis jagah ya district ki baat kar rahe ho?');
  }

  // Definitions answer from the vetted glossary — works with no LLM and no map pin.
  // Uses the user's language: a Hindi question must not get an English fallback.
  if (context.glossary?.length) {
    const hindi = context.replyLanguage === 'hi';
    const parts = [];
    for (const t of context.glossary.slice(0, 2)) {
      parts.push(`${t.term}: ${hindi ? t.hi : `${t.en} ${t.why}`}`);
    }
    parts.push(
      hindi
        ? 'अब किसी जगह का स्कोर पूछें, या ज़िले का नाम बताएं।'
        : 'Ask me to score a specific place next, or name a district to see options.'
    );
    return parts.join('\n');
  }

  if (context.clarification?.needed) {
    return context.clarification.question;
  }

  if (context.primaryIntent === 'help') {
    return [
      "I'm sitting on the map with you — score any click, shortlist HSIIDC/industrial zones by district and ₹ budget, decode circle rates, walk diligence, and actually save or email a report when you tap Confirm.",
      'Ask any way you want: “ye jagah kaisi hai”, “gurgaon me warehouse 5 cr ke under”, “too expensive”, “what next”, “add it”. Typos fine.',
      'Click the map for “here/yaha” questions, or name a district to explore.',
    ].join(' ');
  }

  if (context.howItWorks) {
    const h = context.howItWorks;
    return [
      `Scoring engine ${h.engine} blends ${h.components.join(', ')}.`,
      `Land: ${h.land}.`,
      `Investor ranking: ${h.investor}.`,
      h.transparency,
      'Open Analysis → “How this score was calculated” for the live formula on your pin.',
    ].join(' ');
  }

  const parts = [];

  if (context.scoredLocation) {
    const s = context.scoredLocation;
    parts.push(
      `This pin scores ${s.overallScore}/100 — ${s.insights?.verdict || 'see breakdown'} (${s.scoringVersion || 'v3'}).`
    );
    if (s.scores) {
      parts.push(
        `Breakdown: infra ${s.scores.infrastructure}, access ${s.scores.accessibility}, env. suitability ${s.scores.environmentalRisk}, zone fit ${s.scores.zoneCompatibility ?? s.scores.zoneSuitability}.`
      );
    }
    const dist = s.distancesKm || {};
    const distBits = [];
    if (dist.highway != null) distBits.push(`highway ~${Number(dist.highway).toFixed(1)} km`);
    if (dist.metro != null) distBits.push(`metro ~${Number(dist.metro).toFixed(1)} km`);
    if (dist.airport != null) distBits.push(`airport ~${Number(dist.airport).toFixed(1)} km`);
    if (dist.rail != null) distBits.push(`rail ~${Number(dist.rail).toFixed(1)} km`);
    if (distBits.length) parts.push(`Connectivity: ${distBits.join(', ')}.`);

    if (s.landValue?.estimatedPerSqYardInr || s.landValue?.circleRatePerSqYardInr) {
      const est = formatInr(s.landValue.estimatedPerSqYardInr);
      const floor = formatInr(s.landValue.circleRatePerSqYardInr);
      parts.push(
        `Land: ${est ? `est. ${est}/sq yd` : 'estimate pending'}${floor ? ` (circle floor ${floor}/sq yd)` : ''}${s.landValue.district ? ` · ${s.landValue.district}` : ''}${s.landValue.confidence ? ` · confidence ${s.landValue.confidence}` : ''}.`
      );
    }
    if (s.zoning?.insideHsiidc) parts.push('Pin sits inside / on HSIIDC estate context.');
    else if (s.zoning?.nearestHsiidcKm != null) {
      parts.push(`Nearest HSIIDC context ~${Number(s.zoning.nearestHsiidcKm).toFixed(1)} km.`);
    }
    if (s.insights?.summary) parts.push(s.insights.summary);
    if (s.insights?.cautions?.[0]) parts.push(`Watch-out: ${s.insights.cautions[0]}`);
  }

  if (context.opportunities?.length) {
    const where = context.district ? ` in ${context.district}` : '';
    const budget = context.budgetInr ? ` within ~${formatInr(context.budgetInr)}` : '';
    const scanned = context.coverage?.candidatesScored;
    const scanNote =
      context.coverage?.mode === 'full_district' && scanned
        ? ` (scored all ${scanned} investor-eligible sites in ${context.district})`
        : '';
    parts.push(`Top ${context.sector} picks${where}${budget}${scanNote}:`);
    context.opportunities.slice(0, 5).forEach((z, i) => {
      const land = z.landValue?.estimatedPerSqYardInr
        ? `, ~${formatInr(z.landValue.estimatedPerSqYardInr)}/sq yd`
        : '';
      const risk = z.keyRisk ? `; risk: ${z.keyRisk}` : '';
      const dist = z.distanceKm != null ? `, ${Number(z.distanceKm).toFixed(1)} km from pin` : '';
      parts.push(`${i + 1}. ${z.name} (${z.district}) — ${z.opportunityScore}/100, ${z.verdict || 'ranked'}${land}${dist}${risk}`);
    });
  } else if (context.intents?.includes('opportunities')) {
    parts.push(
      'No zones matched those filters right now. Try another district, raise the ₹ cap, or clear risk filters in Investor pro tools.'
    );
  }

  if (context.compare?.zones?.length) {
    parts.push('Quick compare:');
    context.compare.zones.forEach((z) => {
      parts.push(`• ${z.name}: score ${z.opportunityScore}, ${z.verdict || '—'}`);
    });
  }

  if (context.policies?.length) {
    parts.push('Policy notes:');
    context.policies.slice(0, 2).forEach((p) => {
      parts.push(`${p.citation}: ${p.excerpt}`);
    });
  }

  if (context.forecast?.p50 != null) {
    const f = context.forecast;
    parts.push(
      `Current land-price band (not a future forecast): p10 ${formatInr(f.p10)} · p50 ${formatInr(f.p50)} · p90 ${formatInr(f.p90)} per sq yd${f.confidence ? ` · ${f.confidence} confidence` : ''}.`
    );
  }

  if (context.cheaperPicks?.length) {
    parts.push('Cheaper from this shortlist:');
    context.cheaperPicks.slice(0, 3).forEach((z) => {
      parts.push(
        `• ${z.name}: ~${formatInr(z.landValue.estimatedPerSqYardInr)}/sq yd, score ${z.opportunityScore}`
      );
    });
  }

  if (context.facilityGap?.summary) {
    const s = context.facilityGap.summary;
    parts.push(
      `Facility gap (hospitals+schools within 5 km of HSIIDC centroids): ${s.severe || 0} severe, ${s.gap || 0} gap, ${s.served || 0} served of ${s.zones || 0} zones. Screening overlay only.`
    );
  }

  if (context.diligence?.steps?.length) {
    parts.push('If you like this site, next screening steps:');
    context.diligence.steps.slice(0, 5).forEach((step, i) => {
      parts.push(`${i + 1}. ${step}`);
    });
    (context.diligence.extra || []).forEach((line) => parts.push(line));
  }

  if (context.pendingAct?.type) {
    parts.push(`Tap Confirm below and I will actually ${context.pendingAct.type.replace(/([A-Z])/g, ' $1').toLowerCase()} — you do not need to finish it in another panel.`);
  }

  if (context.notes?.length && !parts.length) parts.push(...context.notes);
  else if (context.notes?.length && context.clarification) parts.push(context.notes[0]);

  if (!parts.length) {
    return 'I couldn’t pull enough live data for that. Click the map or name a Haryana district (Gurugram, Faridabad, Sonipat…) and ask again — even jumbled wording is fine.';
  }

  parts.push('Verify on the map + Analysis/Investor panels before you commit.');
  return parts.join('\n');
}

/* ------------------------------------------------------------------ */
/* answer cache — exact key over (question + live-data fingerprint)     */
/* Deliberately NOT semantic: serving a near-miss answer with the wrong */
/* rupee figure is worse than recomputing.                             */
/* ------------------------------------------------------------------ */

function fingerprint(...parts) {
  return crypto.createHash('sha1').update(parts.join('||')).digest('hex').slice(0, 20);
}

function redisKey(key) {
  return `assistant:answer:conversation-v3:${key}`;
}

async function cacheGet(key) {
  const hit = ANSWER_CACHE.get(key);
  if (hit) {
    if (Date.now() - hit.at > CACHE_TTL_MS) {
      ANSWER_CACHE.delete(key);
    } else {
      return hit.value;
    }
  }
  const raw = await redisCache.getString(redisKey(key));
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    ANSWER_CACHE.set(key, { at: Date.now(), value });
    return value;
  } catch {
    return null;
  }
}

async function cacheSet(key, value) {
  ANSWER_CACHE.set(key, { at: Date.now(), value });
  if (ANSWER_CACHE.size > CACHE_MAX) {
    ANSWER_CACHE.delete(ANSWER_CACHE.keys().next().value);
  }
  await redisCache.setString(redisKey(key), JSON.stringify(value), Math.max(60, Math.round(CACHE_TTL_MS / 1000)));
}

const isCoord = (v) => v != null && v !== '' && Number.isFinite(Number(v));

/** A turn the dialogue layer answers itself: no grounding, nothing scored. */
function conversationalContext(plan, memory) {
  const st = plan.state || {};
  return {
    product: 'LOCATIUM',
    intents: [plan.act],
    primaryIntent: plan.act,
    sector: st.sector || memory.state.sector || null,
    district: st.district || null,
    budgetInr: st.budgetInr || null,
    risk: st.risk || null,
    mapPoint: null,
    scoredLocation: null,
    opportunities: [],
    notes: [],
    clarification: plan.ask ? { needed: true, slot: plan.ask } : { needed: false },
  };
}

function describeSlots(st = {}) {
  return [
    st.budgetInr ? `budget Rs ${Math.round(st.budgetInr).toLocaleString('en-IN')}` : null,
    st.purpose ? `purpose ${st.purpose}` : null,
    st.district ? `district ${st.district}` : st.statewide ? 'anywhere in Haryana' : null,
    st.sizeSqYd ? `size ${st.sizeSqYd} sqyd` : null,
    st.timeline ? `timeline ${st.timeline}` : null,
    st.risk ? `risk comfort ${st.risk}` : null,
  ].filter(Boolean).join('; ') || 'nothing yet';
}

const ROUTE_GOAL = {
  search: 'give 2-3 options from RANKED ZONES, each with one short reason and its rate (no scores, no parcel sizes — the buyer buys a plot inside the zone); mention what the budget buys at #1 using AFFORDABLE AREA if present',
  score: 'give a short verdict on this place with 1-2 reasons in plain words; the score breakdown is shown in a card, so do not list it',
  pipeline: 'answer the question directly from LIVE DATA',
};

/** Shared per-turn setup: dialogue routing, memory, references, grounding, prompt assembly. */
async function prepareTurn(input = {}) {
  const { query, lat, lng, sector, district, zoneIds, history, session, signal } = input;
  const startedAt = Date.now();
  // Reject a non-string query outright: String({}) is "[object Object]", which the NLU
  // would happily treat as a real question and answer with a generic clarification.
  if (query != null && typeof query !== 'string') {
    throw AppError.badRequest('query must be a string');
  }
  const q = String(query || '').trim();
  if (!q) throw AppError.badRequest('query is required');

  const memory = memoryService.normalizeMemory(session || {});
  const { state: overriddenState, cleared } = memoryService.applyOverrides(q, memory.state);
  memory.state = overriddenState;

  // Language: mirror whatever the user wrote in. An explicit UI preference wins.
  const detected = language.detectLanguage(q);
  const replyLanguage = input.language || detected.language;

  // Glossary keys and beginner signals are English, so detection runs on the bridged form —
  // otherwise "सर्कल रेट क्या होता है?" matches nothing and falls through to a clarification.
  const bridgedQ = language.bridgeToEnglishTokens(q);
  const detectionText = `${q} ${bridgedQ}`;

  const isNewUser = beginner.isBeginner(detectionText, memory);
  const glossaryTerms = beginner.detectTerms(detectionText);
  const isGlossaryQuestion = glossaryTerms.length > 0 && beginner.isDefinitionQuestion(detectionText);

  // What is the user doing this turn? Decided before any data is fetched, so "I have 2 crore"
  // never turns into a score report for wherever the map happens to be centred.
  const hasPin = isCoord(lat) && isCoord(lng);
  const hasViewCenter = isCoord(input.viewLat) && isCoord(input.viewLng);
  const plan = dialogue.planTurn({ query: q, bridged: bridgedQ, memory, hasPin, hasViewCenter, isGlossaryQuestion });

  // Deterministic reference resolution first — free and exact.
  const refs = memoryService.resolveReferences(q, memory);

  // Only pay for an LLM rewrite when a data question genuinely leans on prior context.
  let effectiveQuery = refs.rewritten || q;
  let rewriteInfo = { rewritten: false };
  if (plan.route === 'pipeline' && !refs.rewritten && memoryService.needsQueryRewrite(q, memory)) {
    rewriteInfo = await memoryService.rewriteStandalone({ query: q, history, memory, signal });
    if (rewriteInfo.rewritten) effectiveQuery = rewriteInfo.query;
  }

  // The intent matcher is English-pattern based and JS `\w` is ASCII-only, so Devanagari has to be
  // bridged to English tokens before NLU. The original text still goes to the model verbatim.
  const nluQuery = language.bridgeToEnglishTokens(effectiveQuery);

  const st = plan.state || {};
  const groundingStarted = Date.now();
  let context;
  if (plan.route === 'reply') {
    context = conversationalContext(plan, memory);
  } else {
    const point =
      plan.route === 'score' && plan.useViewCenter
        ? { lat: input.viewLat, lng: input.viewLng }
        : hasPin
          ? { lat, lng }
          : {};
    const pipeline = plan.route === 'pipeline';
    context = await fetchGroundingContext({
      query: nluQuery,
      lat: point.lat,
      lng: point.lng,
      // Carried state fills gaps the current sentence omitted.
      sector: pipeline ? sector || memory.state.sector || undefined : st.sector || memory.state.sector || sector || undefined,
      district: cleared.includes('district') ? undefined : (pipeline ? district || memory.state.district : st.district) || undefined,
      zoneIds: refs.zoneIds.length ? refs.zoneIds : zoneIds,
      forceIntents: plan.route === 'search' ? ['opportunities'] : plan.route === 'score' ? ['score'] : undefined,
      budgetInr: plan.route === 'search' ? st.budgetInr || undefined : undefined,
      noScore: plan.route === 'search',
      plotBudget: plan.route === 'search',
      session: {
        lastIntent: memory.lastIntent,
        lastResults: memory.lastResults,
        lastProposals: memory.lastProposals,
        sector: memory.state.sector,
        sectorConfirmed: memory.state.sectorConfirmed,
        statewide: memory.state.statewide,
        district: cleared.includes('district') ? null : memory.state.district,
        budgetInr: cleared.includes('budgetInr') ? null : memory.state.budgetInr,
        risk: cleared.includes('risk') ? null : memory.state.risk,
      },
    });
  }
  const groundingMs = plan.route === 'reply' ? 0 : Date.now() - groundingStarted;

  if (isGlossaryQuestion && context.clarification?.needed && plan.route !== 'reply') {
    context.clarification = { needed: false };
    context.notes = (context.notes || []).filter((n) => !/click a point on the map/i.test(n));
  }
  if (isGlossaryQuestion) {
    context.glossary = glossaryTerms;
    if (!context.primaryIntent || context.primaryIntent === 'help') context.primaryIntent = 'explain';
  }
  // Deterministic replies need the language and the dialogue state too.
  context.replyLanguage = replyLanguage;
  context.dialogue = {
    act: plan.act,
    route: plan.route,
    ask: plan.ask,
    state: st,
    casual: plan.casual,
    smalltalk: plan.smalltalk,
  };

  // "I'm new, where do I start?" should get oriented, not interrogated for a district.
  if (plan.route === 'pipeline' && isNewUser && context.clarification?.needed && !context.district && !context.budgetInr) {
    context.clarification = { needed: false };
    context.primaryIntent = 'help';
    context.intents = ['help'];
    context.notes = [
      'New user asking how to begin. Explain in 2-3 sentences what this tool does, then give ONE concrete first step. Do not list features.',
    ];
  }

  if (plan.route === 'search' && context.opportunities?.length) {
    const seenNames = new Set();
    context.opportunities = context.opportunities.filter((z) => {
      const key = String(z.name || '').trim().toLowerCase();
      if (seenNames.has(key)) return false;
      seenNames.add(key);
      return true;
    });
    context.plotBuyer = true;
  }

  // Budget → plot size for the options shown, from land-value + acquisition-cost data.
  let affordLines = [];
  if (plan.route === 'search' && context.budgetInr && context.opportunities?.length && !context.budgetRelaxed) {
    const rows = context.opportunities.slice(0, 3).map((z, i) => ({
      label: `#${i + 1} ${z.name}`,
      affordable: affordableArea(context.budgetInr, z.landValue),
    }));
    affordLines = renderAffordability(context.budgetInr, rows);
  }

  const base = renderContext(context);
  const closing = replyService.closingQuestion(context, replyLanguage);
  const preamble = [
    `LANGUAGE: ${language.replyLanguageInstruction(replyLanguage)}`,
    'REPLY PLAN:',
    `  turn: ${plan.act}`,
    `  what we know about the buyer: ${describeSlots({ ...memory.state, ...st })}`,
    `  goal: ${ROUTE_GOAL[plan.route] || ROUTE_GOAL.pipeline}`,
    `  end with a question like: ${closing}`,
    plan.casual ? '  tone: the user is casual — a relaxed, friendly register is fine' : null,
    isNewUser ? 'USER IS NEW: orient them briefly and offer one concrete first step.' : null,
    beginner.renderGlossary(isGlossaryQuestion ? glossaryTerms : [], replyLanguage),
  ]
    .filter(Boolean)
    .join('\n');

  const rendered = {
    ...base,
    text: [preamble, base.text, ...affordLines].filter(Boolean).join('\n'),
  };

  const proposed = actions.proposeActions(context, {
    authenticated: Boolean(input.authenticated),
    beginner: isNewUser,
  });

  // Slots answered this turn, the question we are about to ask, and the once-per-session
  // disclaimer all ride in the session so nothing is asked or shown twice.
  const showDisclaimer = plan.route !== 'reply' && !memory.state.disclaimerShown;
  let dialogueState = plan.ask ? dialogue.markAsked(st, plan.ask) : { ...st, lastAsked: null };
  dialogueState = { ...dialogueState, disclaimerShown: Boolean(memory.state.disclaimerShown || showDisclaimer) };

  return {
    q,
    effectiveQuery,
    memory,
    refs,
    rewriteInfo,
    context,
    rendered,
    groundingMs,
    startedAt,
    replyLanguage,
    detectedLanguage: detected,
    isNewUser,
    glossaryTerms: isGlossaryQuestion ? glossaryTerms : [],
    proposed,
    plan,
    dialogueState,
    showDisclaimer,
    closing,
  };
}

function nextMemoryFor(prep, summary) {
  return memoryService.updateMemory({
    memory: prep.memory,
    context: prep.context,
    summary,
    opportunities: prep.context.opportunities || [],
    proposals: prep.proposed?.proposals || [],
    dialogueState: prep.dialogueState,
  });
}

function normChip(s) {
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}#]+/gu, ' ').trim();
}

function turnEnvelope({ q, context, refs, rewriteInfo, rendered, groundingMs, startedAt, answer, method, provider, model, usage, ttftMs, guardrail, cacheHit, nextMemory, replyLanguage, detectedLanguage, isNewUser, proposed, plan, showDisclaimer }) {
  const lang = replyLanguage || 'en';
  const route = plan?.route || 'pipeline';
  const quiet = route === 'reply' || context.clarification?.needed;
  const stepChips = replyService.chips(context);
  return localizeTurn({
    answer,
    method,
    provider: provider || null,
    model: model || null,
    intent: context.primaryIntent,
    intents: context.intents,
    dialogue: plan ? { act: plan.act, route, ask: plan.ask || null } : null,
    language: {
      reply: lang,
      detected: detectedLanguage?.language || lang,
      confidence: detectedLanguage?.confidence ?? null,
      // Voice output needs a BCP-47 tag for speechSynthesis.
      speechLocale: lang === 'hi' ? 'hi-IN' : 'en-IN',
    },
    beginner: {
      isNew: Boolean(isNewUser),
      // Definitions are explained in the reply itself; no separate glossary card or starter dump.
      starters: [],
      terms: [],
    },
    // Shown once per session, as small footer text (localized in localizeTurn).
    disclaimer: showDisclaimer ? DISCLAIMER_EN : null,
    // Read-only, safe to run on click.
    mapActions: quiet ? [] : (proposed?.actions?.length ? proposed.actions : buildMapActions(context)).slice(0, 2),
    // Mutating — the UI must ask before firing these; offered only when they fit the moment.
    // Offer a Confirm step only when the user asked for something to be done.
    actionProposals: quiet || route !== 'pipeline' ? [] : (proposed?.proposals || []).slice(0, 1),
    // A chip that repeats what the user just asked is noise.
    followUps: (stepChips ?? (quiet ? [] : buildFollowUps(context)))
      .filter((c) => normChip(c) !== normChip(q))
      .slice(0, 3),
    session: nextMemory,
    contextSummary: {
      sector: context.sector,
      district: context.district,
      budgetInr: context.budgetInr,
      risk: context.risk,
      opportunityCount: context.opportunities?.length || 0,
      hasScore: Boolean(context.scoredLocation),
      overallScore: context.scoredLocation?.overallScore ?? null,
      clarification: Boolean(context.clarification?.needed),
      coverage: context.coverage || null,
      totalCandidates: context.totalCandidates ?? null,
      totalMatched: context.totalMatched ?? null,
      partial: Boolean(context.partial),
    },
    resolvedReferences: refs.refs.length ? { refs: refs.refs, names: refs.resolvedNames } : null,
    queryRewrite: rewriteInfo.rewritten ? { original: rewriteInfo.original, rewritten: rewriteInfo.query } : null,
    grounding: {
      contextTokens: rendered.approxTokens,
      dropped: rendered.dropped,
      elapsedMs: groundingMs,
      partial: Boolean(context.partial),
    },
    guardrail: guardrail ? { severity: guardrail.severity, checked: guardrail.checked } : null,
    cacheHit: Boolean(cacheHit),
    opportunities: (context.opportunities || []).slice(0, 6),
    // Details on demand: the bubble stays human, the card carries the numbers.
    scoredLocation: context.scoredLocation
      ? {
          overallScore: context.scoredLocation.overallScore,
          verdict: context.scoredLocation.insights?.verdict,
          landValue: context.scoredLocation.landValue,
          scores: context.scoredLocation.scores || null,
          distancesKm: context.scoredLocation.distancesKm || null,
        }
      : null,
    usage: usage || null,
    ttftMs: ttftMs ?? null,
    elapsedMs: Date.now() - startedAt,
  }, lang);
}

const DISCLAIMER_EN = 'Based on LOCATIUM’s data — please verify with official records before you decide.';

/** True when the model must not be trusted to narrate (nothing to narrate from). */
function mustUseDeterministic(context) {
  if (context.dialogue?.route === 'reply') return 'conversation';
  if (context.clarification?.needed) return 'clarify';
  const conversational = ['act', 'diligence', 'help', 'how_it_works', 'risk', 'forecast'].includes(
    context.primaryIntent
  );
  if (
    context.intents?.includes('opportunities') &&
    !(context.opportunities && context.opportunities.length) &&
    !conversational
  ) {
    return 'rule_based'; // no shortlist → model would be tempted to invent zones
  }
  return null;
}

function deterministicAnswer(prep) {
  return style.tidy(ruleBasedAnswer(prep.q, prep.context));
}

function filterOptions(prep) {
  return {
    contextText: prep.rendered.text,
    lang: prep.replyLanguage,
    closing: prep.closing,
    stripGreeting: prep.plan?.act !== 'greeting',
    onEvent: (e) => telemetry.recordGuardrail(e),
  };
}

const LANGUAGE_NAMES = { en: 'English', hi: 'Hindi (Devanagari script)', hinglish: 'Hinglish (Roman script)' };

function llmMessages(prep, input, feedback) {
  const messages = memoryService.buildMessages({
    history: input.history || [],
    memory: prep.memory,
    contextText: prep.rendered.text,
    query: prep.effectiveQuery,
  });
  if (feedback) messages.push({ role: 'user', content: feedback });
  return messages;
}

/**
 * One regeneration with the failure fed back, filtered like the first attempt.
 * Returns null if it still fails, so the caller uses the deterministic reply.
 */
async function regenerateOnce(prep, input, failure) {
  const lang = prep.replyLanguage;
  const feedback =
    failure.reason === 'language'
      ? `REVISION NEEDED: your draft was not written in ${LANGUAGE_NAMES[lang] || 'English'}. Answer the same question again, entirely in ${LANGUAGE_NAMES[lang] || 'English'}.`
      : `REVISION NEEDED: your draft stated figures that are not in LIVE DATA (${(failure.violations || []).map((v) => v.raw || v.value).join(', ') || 'unverified'}). Answer again using only figures that appear in LIVE DATA, or none.`;
  telemetry.recordGuardrail({ action: 'regenerate', reason: failure.reason, violations: failure.violations, language: lang });
  try {
    const res = await llmAdapter.complete({
      systemPrompt: SYSTEM_PROMPT,
      messages: llmMessages(prep, input, feedback),
      maxTokens: LLM_MAX_TOKENS,
      temperature: 0.2,
      timeoutMs: LLM_TIMEOUT_MS,
      signal: input.signal,
    });
    const out = style.filterText(res.text, filterOptions(prep));
    if (out.aborted) return null;
    return { text: out.text, drops: out.drops, res };
  } catch {
    return null;
  }
}

function guardrailSummary(drops = [], extra = {}) {
  return {
    severity: extra.severity || (drops.length ? 'warn' : 'none'),
    checked: { sentencesDropped: drops.length, ...extra.checked },
  };
}

/**
 * Non-streaming turn. Kept for callers that want one JSON blob (tests, scripts, PDF flows).
 */
async function legacyAsk(input = {}) {
  const prep = await prepareTurn(input);
  const { q, context, rendered, groundingMs, startedAt } = prep;

  const deterministicReason = mustUseDeterministic(context);
  const useLlm = !input.noLlm && llmAdapter.isEnabled() && !deterministicReason;

  const cacheKey = fingerprint(q.toLowerCase(), rendered.text);
  if (useLlm) {
    const cached = await cacheGet(cacheKey);
    if (cached) {
      telemetry.recordTurn({ method: 'llm_cached', totalMs: Date.now() - startedAt, groundingMs, cacheHit: true });
      return turnEnvelope({
        ...prep,
        answer: cached.answer,
        method: 'llm_cached',
        provider: cached.provider,
        model: cached.model,
        guardrail: cached.guardrail,
        cacheHit: true,
        nextMemory: nextMemoryFor(prep),
        ttftMs: 0,
      });
    }
  }

  let answer;
  let method = deterministicReason === 'clarify' ? 'clarify' : deterministicReason === 'conversation' ? 'conversation' : 'rule_based';
  let provider = null;
  let model = null;
  let usage = null;
  let ttftMs = null;
  let guardrail = null;

  if (useLlm) {
    try {
      const res = await llmAdapter.complete({
        systemPrompt: SYSTEM_PROMPT,
        messages: llmMessages(prep, input),
        maxTokens: LLM_MAX_TOKENS,
        temperature: 0.2,
        timeoutMs: LLM_TIMEOUT_MS,
        signal: input.signal,
      });
      ({ provider, model, usage, ttftMs } = res);
      // Checked before anything is shown: drop a bad sentence, or regenerate once if the
      // reply is wrong from its first sentence. The user only ever sees one reply.
      let out = style.filterText(res.text, filterOptions(prep));
      method = 'llm';
      if (out.aborted) {
        const again = await regenerateOnce(prep, input, out);
        out = again ? { text: again.text, drops: again.drops } : null;
        method = again ? 'llm_regenerated' : 'rule_based_guardrail';
      }
      if (out) {
        answer = out.text;
        guardrail = guardrailSummary(out.drops);
        await cacheSet(cacheKey, { answer, provider, model, guardrail });
      } else {
        telemetry.recordGuardrail({ action: 'deterministic', reason: 'regeneration_failed', language: prep.replyLanguage });
        answer = deterministicAnswer(prep);
        guardrail = guardrailSummary([], { severity: 'block' });
      }
    } catch (err) {
      answer = deterministicAnswer(prep);
      method = 'rule_based_fallback';
      telemetry.recordTurn({ method, error: err.message, groundingMs });
    }
  } else {
    answer = deterministicAnswer(prep);
  }

  const summary = await memoryService.maybeSummarize({ history: input.history || [], memory: prep.memory, signal: input.signal });
  const nextMemory = nextMemoryFor(prep, summary);

  telemetry.recordTurn({
    method,
    model,
    ttftMs,
    totalMs: Date.now() - startedAt,
    groundingMs,
    promptTokens: usage?.prompt_tokens,
    completionTokens: usage?.completion_tokens,
    cacheHit: false,
  });

  return turnEnvelope({ ...prep, answer, method, provider, model, usage, ttftMs, guardrail, nextMemory });
}

/**
 * Streaming turn. Yields, in order:
 *   {type:'status'}   pipeline phase for the UI
 *   {type:'meta'}     everything the UI needs to render cards/actions (before text)
 *   {type:'token'}    verified text, one sentence at a time
 *   {type:'final'}    complete envelope; its answer is exactly the text that was streamed
 *
 * Each sentence is cleaned and checked against LIVE DATA before it is sent. A sentence with an
 * unverified figure is dropped; if the first sentence fails (wrong figure or wrong language),
 * nothing has been shown, so the reply is regenerated once — then falls back to the
 * deterministic reply. There is never a second "verified version" of an answer already shown.
 */
async function* legacyAskStream(input = {}) {
  yield { type: 'status', phase: 'understanding' };

  const prep = await prepareTurn(input);
  const { q, context, rendered, groundingMs, startedAt } = prep;

  if (prep.rewriteInfo.rewritten) {
    yield { type: 'status', phase: 'rewritten', detail: prep.effectiveQuery };
  }
  yield { type: 'status', phase: 'grounded', contextTokens: rendered.approxTokens };

  const deterministicReason = mustUseDeterministic(context);
  const useLlm = !input.noLlm && llmAdapter.isEnabled() && !deterministicReason;

  const emitFinal = async ({ answer, method, provider, model, usage, ttftMs, guardrail, cacheHit }) => {
    const summary = await memoryService.maybeSummarize({ history: input.history || [], memory: prep.memory, signal: input.signal });
    const nextMemory = nextMemoryFor(prep, summary);
    telemetry.recordTurn({
      method,
      model,
      ttftMs,
      totalMs: Date.now() - startedAt,
      groundingMs,
      promptTokens: usage?.prompt_tokens,
      completionTokens: usage?.completion_tokens,
      cacheHit,
    });
    return turnEnvelope({ ...prep, answer, method, provider, model, usage, ttftMs, guardrail, cacheHit, nextMemory });
  };

  // Meta first so the UI can paint cards / zone list while text streams in.
  yield {
    type: 'meta',
    payload: turnEnvelope({ ...prep, answer: '', method: useLlm ? 'llm' : 'rule_based', nextMemory: nextMemoryFor(prep) }),
  };

  if (!useLlm) {
    const answer = deterministicAnswer(prep);
    yield { type: 'token', text: answer };
    yield {
      type: 'final',
      payload: await emitFinal({
        answer,
        method: deterministicReason === 'clarify' ? 'clarify' : deterministicReason === 'conversation' ? 'conversation' : 'rule_based',
      }),
    };
    return;
  }

  const cacheKey = fingerprint(q.toLowerCase(), rendered.text);
  const cached = await cacheGet(cacheKey);
  if (cached) {
    yield { type: 'token', text: cached.answer };
    yield {
      type: 'final',
      payload: await emitFinal({
        answer: cached.answer,
        method: 'llm_cached',
        provider: cached.provider,
        model: cached.model,
        guardrail: cached.guardrail,
        cacheHit: true,
        ttftMs: 0,
      }),
    };
    return;
  }

  const filter = new style.ReplyFilter(filterOptions(prep));
  let shown = '';
  let buffer = '';
  let carrySep = '';
  let failure = null;
  let done = null;

  const feed = function* feed(units) {
    for (const unit of units) {
      const r = filter.accept(unit);
      if (r.action === 'emit') {
        shown += r.text;
        yield { type: 'token', text: r.text };
      } else if (r.action === 'abort') {
        failure = r;
        return;
      }
    }
  };

  try {
    const stream = llmAdapter.streamChat({
      systemPrompt: SYSTEM_PROMPT,
      messages: llmMessages(prep, input),
      maxTokens: LLM_MAX_TOKENS,
      temperature: 0.2,
      timeoutMs: LLM_TIMEOUT_MS,
      signal: input.signal,
    });
    for await (const chunk of stream) {
      if (chunk.type === 'token') {
        buffer += chunk.text;
        const split = style.takeUnits(buffer, { sep: carrySep });
        buffer = split.rest;
        carrySep = split.sep;
        yield* feed(split.units);
        if (failure) break;
      } else if (chunk.type === 'done') {
        done = chunk;
      }
    }
    if (!failure && buffer.trim() && done?.finishReason !== 'length') {
      yield* feed(style.takeUnits(buffer, { final: true, sep: carrySep }).units);
    }
  } catch (err) {
    if (!shown.trim()) {
      const answer = deterministicAnswer(prep);
      yield { type: 'token', text: answer };
      yield { type: 'final', payload: await emitFinal({ answer, method: 'rule_based_fallback' }) };
      return;
    }
    yield { type: 'status', phase: 'stream_interrupted' };
  }

  let method = 'llm';
  let drops = filter.drops;
  if (failure || !shown.trim()) {
    // Nothing has reached the user yet — regenerate once, then fall back.
    const again = await regenerateOnce(prep, input, failure || { reason: 'empty', violations: [] });
    if (again) {
      shown = again.text;
      drops = again.drops;
      method = 'llm_regenerated';
    } else {
      telemetry.recordGuardrail({ action: 'deterministic', reason: failure?.reason || 'empty', language: prep.replyLanguage });
      shown = deterministicAnswer(prep);
      method = 'rule_based_guardrail';
    }
    yield { type: 'token', text: shown };
  } else {
    const tail = filter.finish();
    if (tail) {
      shown += tail;
      yield { type: 'token', text: tail };
    }
  }

  const guardrail = guardrailSummary(drops, method === 'rule_based_guardrail' ? { severity: 'block' } : {});
  if (method !== 'rule_based_guardrail' && shown.trim()) {
    await cacheSet(cacheKey, { answer: shown, provider: done?.provider, model: done?.model, guardrail });
  }

  yield {
    type: 'final',
    payload: await emitFinal({
      answer: shown,
      method,
      provider: done?.provider,
      model: done?.model,
      usage: done?.usage,
      ttftMs: done?.ttftMs,
      guardrail,
    }),
  };
}

/* ------------------------------------------------------------------ */
/* routing: the tool-calling agent first, the rule-based pipeline as   */
/* the last resort                                                     */
/* ------------------------------------------------------------------ */

const QUOTA_NOTE = {
  en: 'Our AI assistant has reached today’s free usage limit, so this is a simpler answer straight from our records.',
  hi: 'हमारे AI सहायक की आज की मुफ़्त सीमा पूरी हो गई है, इसलिए यह हमारे रिकॉर्ड से सीधा, सरल जवाब है।',
  hinglish: 'Hamare AI assistant ki aaj ki free limit poori ho gayi hai, isliye ye hamare records se seedha, simple jawab hai.',
};

function useAgent(input) {
  return !input.noLlm && agent.isEnabled() && llmAdapter.isEnabled();
}

/** Fallback input for the rule-based pipeline: app state mapped onto its lat/lng fields, no LLM. */
function fallbackInput(input) {
  let appState = null;
  try {
    appState = deriveAppState(input, memoryService.normalizeMemory(input.session || {}));
  } catch {
    appState = null;
  }
  return { ...(appState ? agent.legacyInput(input, appState) : input), noLlm: true };
}

function withQuotaNote(envelope, err) {
  if (!err?.quotaExhausted || !envelope) return envelope;
  const lang = envelope.language?.reply || 'en';
  const note = QUOTA_NOTE[lang] || QUOTA_NOTE.en;
  telemetry.recordAgentTurn({ rounds: 0, quotaFallback: true });
  return { ...envelope, answer: `${note}\n${envelope.answer}`, method: 'rule_based_quota', quotaExhausted: true };
}

/**
 * One copilot turn as a single JSON envelope. Uses the agent when enabled and the LLM is
 * configured; on any LLM failure falls back to the rule-based pipeline.
 */
async function ask(input = {}) {
  if (!useAgent(input)) return legacyAsk(input);
  try {
    return await agent.ask(input);
  } catch (err) {
    if (err.code === 'LLM_CANCELLED' || err instanceof AppError) throw err;
    telemetry.recordTurn({ method: 'agent_fallback', error: err.message });
    return withQuotaNote(await legacyAsk(fallbackInput(input)), err);
  }
}

/**
 * Streaming turn. Agent events pass straight through; if the agent fails before any text was
 * shown, the rule-based stream answers instead (with the quota note when that is the reason).
 */
async function* askStream(input = {}) {
  if (!useAgent(input)) {
    yield* legacyAskStream(input);
    return;
  }
  yield { type: 'status', phase: 'understanding' };
  try {
    yield* agent.runAgent(input, { stream: true });
    return;
  } catch (err) {
    if (err.code === 'LLM_CANCELLED' || err instanceof AppError) throw err;
    telemetry.recordTurn({ method: 'agent_fallback', error: err.message });
    const note = err.quotaExhausted;
    let noteSent = false;
    let lang = 'en';
    for await (const event of legacyAskStream(fallbackInput(input))) {
      if (event.type === 'status' && event.phase === 'understanding') continue;
      if (event.type === 'meta') lang = event.payload?.language?.reply || lang;
      if (note && event.type === 'token' && !noteSent) {
        noteSent = true;
        yield { type: 'token', text: `${QUOTA_NOTE[lang] || QUOTA_NOTE.en}\n` };
      }
      if (event.type === 'final') {
        yield { type: 'final', payload: withQuotaNote(event.payload, err) };
        continue;
      }
      yield event;
    }
  }
}

module.exports = {
  ask,
  askStream,
  legacyAsk,
  legacyAskStream,
  ruleBasedAnswer,
  buildMapActions,
  buildFollowUps,
  SYSTEM_PROMPT,
  prepareTurn,
};
