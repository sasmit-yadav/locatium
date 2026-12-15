/**
 * Dialogue layer for Ask LOCATIUM: what is the user *doing* this turn, and what do we still
 * need to know?
 *
 * The data pipeline (grounding → scoring → narration) answers questions about land. It is the
 * wrong tool for "hello", "thanks bro" or "mere paas 2 crore rupay hai" — those are
 * conversation, and running them through grounding is how a budget statement turned into a
 * full score report for whatever the map happened to be centred on.
 *
 * So every turn is classified first, before any data is fetched:
 *
 *   greeting / smalltalk            → short warm reply, no data
 *   explain_term                    → plain-language definition, no data
 *   budget_statement / need_statement → fill slots; ask ONE question for the next missing slot,
 *                                     or search once budget + purpose are known
 *   search                          → explicit "show me options" with enough to go on
 *   location_query                  → score a place, only with a pin (or an explicit
 *                                     "is jagah ka score" about the map centre)
 *   compare / action_request / data → the existing data pipeline
 *
 * Slots live in the client-held session (assistant-memory) and are never re-asked once answered.
 */

const { parseBudgetInr, detectDistrict, normalizeText, detectIntents, CONFIRM_RE } = require('./assistant-nlu.service');

/** Purposes a first-time buyer names, mapped to the scoring sectors our data understands. */
const PURPOSES = [
  { key: 'warehouse', sector: 'industrial', re: /\b(godown|godam|godaam|warehouse|warehousing|storage|logistics|cold storage)\b/ },
  { key: 'factory', sector: 'industrial', re: /\b(factory|factories|manufactur\w*|industr\w*|plant|unit|karkhana|udyog)\b/ },
  { key: 'shop', sector: 'commercial', re: /\b(shop|shops|dukan|dukaan|office|commercial|showroom|retail|store|business)\b/ },
  { key: 'home', sector: 'residential', re: /\b(home|house|ghar|housing|makan|makaan|residential|rehne|rehna|kothi|flat|villa|colony)\b/ },
  { key: 'farm', sector: 'agricultural', re: /\b(farm|farming|farmhouse|kheti|khet|agricultur\w*|crop|orchard)\b/ },
];

const GREETING_RE = /^(hi+|hello+|hey+|helo|hii|namaste|namaskar|namaskaar|ram ram|sat sri akal|good (morning|afternoon|evening)|yo|hola|salaam|salam)\b/;
const GREETING_DEV = /^(नमस्ते|नमस्कार|राम राम|हैलो|हेलो|हाय|प्रणाम)/;

const SMALLTALK = [
  { kind: 'thanks', re: /\b(thanks|thank you|thank u|thx|ty|shukriya|dhanyavad|dhanyawad)\b/, dev: /(धन्यवाद|शुक्रिया)/ },
  { kind: 'how_are_you', re: /\b(how are you|how r u|kaise ho|kaisa hai bhai|kya haal|kya hal|sab badhiya|whats up|what s up|sup)\b/, dev: /(कैसे हो|क्या हाल|कैसे हैं)/ },
  { kind: 'who', re: /\b(who are you|what are you|tum kaun|aap kaun|tera naam|your name)\b/, dev: /(आप कौन|तुम कौन|नाम क्या)/ },
  { kind: 'ack', re: /^(ok|okay|k|cool|nice|great|good|accha|acha|achha|theek|thik|hmm+|alright|sahi|badhiya|wow)[.!]*$/, dev: /^(ठीक|अच्छा|बढ़िया|हम्म)/ },
  { kind: 'bye', re: /\b(bye|goodbye|see you|alvida|chalo bye)\b/, dev: /(अलविदा|फिर मिलते)/ },
];

const CASUAL_RE = /\b(bro|bruh|bhai|yaar|yar|dude|boss|brother)\b/;

/** "Is jagah ka score", "yahan kaisi hai" — explicitly about the place on screen. */
const DEICTIC_RE = /\b(yahan|yaha|yahaa|idhar|is jagah|iss jagah|ye jagah|yeh jagah|is jageh|this place|this spot|this location|this site|this plot|this area|here|is area|is plot|my pin|the pin|pin (?:lagayi|lagaya|lagai|dala|daala|rakha)|jaha(?:n)? (?:maine|pe|par)|wahan jaha)\b/;
/** Asking how good a place is, with or without pointing at it. */
const PLACE_QUESTION_RE = /\b(kaisi|kaisa|kaise hai|how is|how good|is it good|worth|score|rating|check|theek hai kya|sahi hai kya|lena chahiye|should i buy|accha hai|achhi hai)\b/;
/** Explicit "show me options" wording. */
const SEARCH_RE = /\b(best|top|options?|dikhao|dikha do|batao|bata do|suggest|recommend|find|dhundo|dhoondo|dhoondho|shortlist|kahan|kaha|where|which place|kaun si jagah|kon si jagah|search)\b/;
/** Questions about a price, not a statement of budget. */
const PRICE_QUESTION_RE = /\b(rate|price|kitna|kitne|keemat|kimat|bhav|daam|cost)\b/;
const UNKNOWN_ANSWER_RE = /\b(pata nahi|nahi pata|don t know|dont know|not sure|kuch bhi|anything|koi bhi|any)\b/;

const PIPELINE_INTENTS = new Set(['compare', 'policy', 'risk', 'diligence', 'act', 'how_it_works', 'forecast', 'navigate']);

function detectPurpose(text) {
  const t = normalizeText(text);
  for (const p of PURPOSES) if (p.re.test(t)) return p;
  return null;
}

const UNIT_TO_SQYD = { gaj: 1, yard: 1, yd: 1, 'sq yd': 1, 'sq yard': 1, sqyd: 1, acre: 4840, acres: 4840, ekad: 4840, kanal: 605, marla: 30.25, sqft: 1 / 9, 'sq ft': 1 / 9, sqm: 1.19599, 'sq m': 1.19599 };

function parseSize(text) {
  const t = normalizeText(text);
  const m = t.match(/(\d+(?:\.\d+)?)\s*(sq ?yd|sq yard|square yards?|gaj|yards?|yd|acres?|ekad|kanal|marla|sq ?ft|sqft|sq ?m|sqm)\b/);
  if (!m) return null;
  const unit = m[2].replace(/square yards?/, 'sq yd').replace(/yards?$/, 'yard').replace(/^sq ?yd$/, 'sq yd').replace(/^acres$/, 'acre');
  const factor = UNIT_TO_SQYD[unit] ?? UNIT_TO_SQYD[unit.replace(' ', '')] ?? null;
  if (!factor) return null;
  return Math.round(Number(m[1]) * factor);
}

function parseTimeline(text) {
  const t = normalizeText(text);
  if (/\b(abhi|turant|jaldi|immediately|asap|right away|this month|is mahine)\b/.test(t)) return 'now';
  if (/\b(this year|is saal|6 months|6 mahine|chhe mahine|few months|kuch mahine)\b/.test(t)) return 'within_year';
  if (/\b(next year|agle saal|long term|baad mein|later|2 3 saal|few years)\b/.test(t)) return 'later';
  return null;
}

function parseRiskComfort(text) {
  const t = normalizeText(text);
  if (/\b(safe|safer|low risk|kam risk|no risk|surakshit|conservative|risk nahi)\b/.test(t)) return 'low';
  if (/\b(high risk|aggressive|risk le sakta|risk chalega|risky chalega)\b/.test(t)) return 'high';
  return null;
}

/** A budget, but not a price ("5000 per gaj" is a rate, not what they have to spend). */
function parseBudget(text) {
  const t = normalizeText(text);
  if (/\b(per|\/)\s*(gaj|sq|yard|yd|acre|ekad)\b/.test(t) || /\d\s*\/\s*(sq|gaj|yd)/.test(t)) return null;
  return parseBudgetInr(t, {});
}

/** Slots stated in this sentence only — memory is merged by the caller. */
function extractSlots(text) {
  const t = normalizeText(text);
  const purpose = detectPurpose(text);
  const district = detectDistrict(t, {}) || null;
  return {
    budgetInr: parseBudget(text),
    purpose: purpose?.key || null,
    sector: purpose?.sector || null,
    district,
    sizeSqYd: parseSize(text),
    timeline: parseTimeline(text),
    risk: parseRiskComfort(text),
    statewide: /\b(anywhere|any district|all haryana|anywhere in haryana|kahi bhi|kahin bhi|poore haryana|pure haryana|koi bhi shehar|any city)\b/.test(t),
  };
}

function hasAnySlot(s) {
  return Boolean(s.budgetInr || s.purpose || s.district || s.sizeSqYd || s.timeline || s.risk || s.statewide);
}

/** Merge this turn's slots into memory without erasing what was already answered. */
function mergeSlots(state = {}, slots = {}) {
  const next = { ...state };
  for (const key of ['budgetInr', 'purpose', 'district', 'sizeSqYd', 'timeline', 'risk']) {
    if (slots[key] != null && slots[key] !== '') next[key] = slots[key];
  }
  if (slots.sector) {
    next.sector = slots.sector;
    next.sectorConfirmed = true;
  }
  if (slots.statewide) next.statewide = true;
  if (slots.district) next.statewide = false;
  return next;
}

/** The single next thing worth asking, or null when we have enough to search. */
function nextMissingSlot(state = {}) {
  const asked = new Set(state.asked || []);
  if (!state.purpose && !asked.has('purpose')) return 'purpose';
  if (!state.budgetInr && !asked.has('budget')) return 'budget';
  return null;
}

function strip(text) {
  // "mere paas" / "hamare paas" = "I have", not "near"; it must not trigger the nearby intent.
  return String(text || '').replace(/\b(mere|hamare|apne|humare|mera|hamara)\s+paas\b/gi, ' $1 ');
}

/**
 * Decide what this turn is and how to handle it.
 *
 * @param {object} input
 * @param {string} input.query        what the user typed
 * @param {string} input.bridged      Devanagari bridged to English tokens (same as query for Latin)
 * @param {object} input.memory       normalized memory
 * @param {boolean} input.hasPin      the user dropped/selected a point
 * @param {boolean} input.hasViewCenter the client sent the map centre (never scored implicitly)
 * @param {boolean} input.isGlossaryQuestion
 * @returns {{
 *   act: string, route: 'reply'|'search'|'score'|'pipeline', ask: string|null,
 *   state: object, slots: object, casual: boolean, useViewCenter: boolean, smalltalk: string|null,
 * }}
 */
function planTurn({ query, bridged, memory = {}, hasPin = false, hasViewCenter = false, isGlossaryQuestion = false }) {
  const raw = String(query || '').trim();
  const text = strip(`${raw} ${bridged && bridged !== raw ? bridged : ''}`);
  const norm = normalizeText(text);
  const words = normalizeText(raw).split(/\s+/).filter(Boolean);
  const prevState = memory.state || {};
  const slots = extractSlots(text);
  let state = mergeSlots(prevState, slots);
  const casual = CASUAL_RE.test(norm);
  const intents = detectIntents(text, { lastIntent: memory.lastIntent, lastResults: memory.lastResults, lastProposals: memory.lastProposals, hasMapPoint: hasPin });
  const primary = intents[0];
  const base = { slots, casual, useViewCenter: false, smalltalk: null, intents };

  // A bare "yes" / "do it" after a proposal is an action, whatever else it looks like.
  if (CONFIRM_RE.test(raw) && (memory.lastProposals?.length || memory.lastResults?.length)) {
    return { ...base, act: 'action_request', route: 'pipeline', ask: null, state };
  }

  if (isGlossaryQuestion) {
    return { ...base, act: 'explain_term', route: 'reply', ask: null, state };
  }

  const greeting = (GREETING_RE.test(norm) || GREETING_DEV.test(raw)) && words.length <= 5 && !hasAnySlot(slots);
  if (greeting) return { ...base, act: 'greeting', route: 'reply', ask: null, state };

  for (const s of SMALLTALK) {
    if ((s.re.test(norm) || s.dev.test(raw)) && words.length <= 7 && !hasAnySlot(slots) && !PIPELINE_INTENTS.has(primary)) {
      return { ...base, act: 'smalltalk', smalltalk: s.kind, route: 'reply', ask: null, state };
    }
  }

  // "Risks here?" / "jaha maine pin lagayi uska risk" is about the pin, even with a shortlist in
  // memory. Checked before the pipeline shortcut, which would otherwise answer about the list.
  if (hasPin && DEICTIC_RE.test(norm) && !slots.district && !/#\s*\d|\b(compare|vs)\b/.test(norm)) {
    return { ...base, act: 'location_query', route: 'score', ask: null, state };
  }

  // Comparisons, risks, diligence, policy, reports: the existing pipeline already does these well.
  if (PIPELINE_INTENTS.has(primary)) {
    return { ...base, act: primary === 'compare' ? 'compare' : primary === 'act' ? 'action_request' : 'data_query', route: 'pipeline', ask: null, state };
  }

  // "How is this place?" — only with something to point at.
  const deictic = DEICTIC_RE.test(norm);
  const placeQuestion = deictic || (PLACE_QUESTION_RE.test(norm) && !slots.budgetInr && !slots.purpose && !SEARCH_RE.test(norm));
  if (placeQuestion && !slots.district && !memory.lastResults?.length) {
    if (hasPin) return { ...base, act: 'location_query', route: 'score', ask: null, state };
    if (deictic && hasViewCenter) {
      return { ...base, act: 'location_query', route: 'score', ask: null, state, useViewCenter: true };
    }
    return { ...base, act: 'location_query', route: 'reply', ask: 'pin', state };
  }
  if (placeQuestion && hasPin && !hasAnySlot(slots)) {
    return { ...base, act: 'location_query', route: 'score', ask: null, state };
  }

  // A price question ("sonipat mein rate kya hai") is data, not a budget statement.
  if (PRICE_QUESTION_RE.test(norm) && !slots.budgetInr) {
    return { ...base, act: 'data_query', route: 'pipeline', ask: null, state };
  }

  const explicitSearch = SEARCH_RE.test(norm);
  const statesNeed = hasAnySlot(slots);
  // The user answered a question we asked but we could not read a value from it.
  const lastAsked = prevState.lastAsked || null;
  if (lastAsked && !statesNeed && UNKNOWN_ANSWER_RE.test(norm)) {
    state = { ...state, asked: [...new Set([...(state.asked || []), lastAsked])] };
  }

  if (explicitSearch && (state.purpose || state.district || state.budgetInr)) {
    return { ...base, act: 'search', route: 'search', ask: null, state };
  }

  if (statesNeed || (lastAsked && UNKNOWN_ANSWER_RE.test(norm))) {
    const act = slots.budgetInr && !slots.purpose && !slots.district ? 'budget_statement' : 'need_statement';
    const missing = nextMissingSlot(state);
    if (!missing) return { ...base, act, route: 'search', ask: null, state };
    return { ...base, act, route: 'reply', ask: missing, state };
  }

  if (explicitSearch) {
    return { ...base, act: 'search', route: 'reply', ask: nextMissingSlot(state) || 'purpose', state };
  }

  // Nothing about land at all: be friendly, then steer back.
  const scored = intents.length && primary !== 'help' && primary !== 'opportunities';
  if (!scored && primary !== 'help' && !memory.lastResults?.length && words.length <= 12 && !/\d/.test(norm)) {
    const domain = /\b(land|zameen|jameen|plot|jagah|property|gaj|acre|registry|haryana|sector|village|gaon)\b/.test(norm);
    if (!domain) return { ...base, act: 'smalltalk', smalltalk: 'offtopic', route: 'reply', ask: null, state };
  }

  return { ...base, act: primary === 'help' ? 'help' : 'data_query', route: 'pipeline', ask: null, state };
}

/** Record that we asked about a slot, so it is never asked twice. */
function markAsked(state = {}, slot) {
  if (!slot || slot === 'pin') return { ...state, lastAsked: slot || null };
  return { ...state, asked: [...new Set([...(state.asked || []), slot])], lastAsked: slot };
}

module.exports = {
  planTurn,
  extractSlots,
  mergeSlots,
  nextMissingSlot,
  markAsked,
  detectPurpose,
  parseSize,
  parseBudget,
  PURPOSES,
};
