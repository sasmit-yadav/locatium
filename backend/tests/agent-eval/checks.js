/**
 * Checks for the agent eval. Each takes the live turn ({answer, final, traces, evidence,
 * appState, prevAnswer, query}) and the expectation value, and returns {pass, detail}.
 */

const { verifyGrounding, extractNumbers } = require('../../src/services/assistant-guardrail.service');
const { detectLanguage } = require('../../src/services/assistant-language.service');
const { similarity } = require('../../src/services/assistant-agent.service');
const { SITES } = require('./fixtures');

const NUM_TOL = 0.002;

function sentences(text) {
  return String(text || '')
    .split(/(?<=[.!?।])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function lastSentence(text) {
  const s = sentences(text);
  return s[s.length - 1] || '';
}

function devRatio(text) {
  const dev = (String(text).match(/[ऀ-ॿ]/g) || []).length;
  const lat = (String(text).match(/[A-Za-z]/g) || []).length;
  return dev + lat ? dev / (dev + lat) : 0;
}

/** Language of a reply. Site names and units are Latin even in a Hindi reply, so strip them first. */
function replyLanguage(text) {
  let t = String(text || '');
  for (const s of SITES) t = t.split(s.name).join(' ');
  t = t.replace(/\b(HSIIDC|HSVP|IMT|CLU|EIA|DTCP|DISCOM|NH-?\d+|km|sq|yd|PDF|ID|#\d)\b/gi, ' ');
  if (devRatio(t) >= 0.5) return 'hi';
  if (devRatio(t) > 0.15) return 'mixed';
  return detectLanguage(t).language === 'hinglish' ? 'hinglish' : 'en';
}

function argMatches(actual, expected) {
  if (expected === undefined) return true;
  if (actual === undefined || actual === null) return false;
  if (typeof expected === 'number') return Number.isFinite(Number(actual)) && Math.abs(Number(actual) - expected) <= Math.max(NUM_TOL, Math.abs(expected) * 1e-4);
  if (typeof expected === 'string') {
    if (expected.startsWith('/') && expected.endsWith('/i')) return new RegExp(expected.slice(1, -2), 'i').test(String(actual));
    return String(actual).toLowerCase() === expected.toLowerCase();
  }
  if (Array.isArray(expected)) {
    // Every expected item present (order-free); extra items allowed.
    const have = (Array.isArray(actual) ? actual : [actual]).map(String);
    return expected.every((e) => have.includes(String(e)));
  }
  if (typeof expected === 'object') return Object.entries(expected).every(([k, v]) => argMatches(actual[k], v));
  return actual === expected;
}

/** Is there a call to `tool` whose args match `args`? */
function calledWith(traces, tool, args) {
  return traces.some((t) => t.name === tool && argMatches(t.args || {}, args || {}));
}

function siteIdsInPlay(t) {
  const ids = new Set();
  for (const r of t.appState.lastShortlist || []) ids.add(r.id);
  if (t.appState.selectedSite?.id) ids.add(t.appState.selectedSite.id);
  const walk = (n) => {
    if (Array.isArray(n)) n.forEach(walk);
    else if (n && typeof n === 'object') {
      if (typeof n.id === 'string') ids.add(n.id);
      Object.values(n).forEach(walk);
    }
  };
  t.traces.forEach((tr) => walk(tr.result));
  return ids;
}

/** Sites named in the answer: full name, or the name without the "HSIIDC" prefix ("Barhi Estate"). */
function mentionedSites(answer) {
  const a = answer.toLowerCase();
  return SITES.filter((s) => {
    const full = s.name.toLowerCase();
    const short = full.replace(/^hsiidc\s+/, '');
    return a.includes(full) || (short !== full && short.split(' ').length >= 2 && a.includes(short));
  }).map((s) => s.id);
}

const CHECKS = {
  calledTool(t, names) {
    const want = [].concat(names);
    const got = t.traces.map((x) => x.name);
    const missing = want.filter((n) => !got.includes(n));
    return { pass: !missing.length, detail: missing.length ? `not called: ${missing.join(', ')} (called: ${got.join(', ') || 'none'})` : '' };
  },
  anyTool(t, names) {
    const got = t.traces.map((x) => x.name);
    return { pass: names.some((n) => got.includes(n)), detail: `called: ${got.join(', ') || 'none'}` };
  },
  notCalledTool(t, names) {
    const bad = t.traces.map((x) => x.name).filter((n) => names.includes(n));
    return { pass: !bad.length, detail: bad.length ? `called ${bad.join(', ')}` : '' };
  },
  noTools(t) {
    const data = t.traces.filter((x) => !['ui_action'].includes(x.name));
    return { pass: !data.length, detail: data.length ? `called ${data.map((x) => x.name).join(', ')}` : '' };
  },
  /** {tool: {arg: value}} — some call of that tool has matching args. */
  toolArgs(t, spec) {
    const fails = Object.entries(spec).filter(([tool, args]) => !calledWith(t.traces, tool, args));
    return {
      pass: !fails.length,
      detail: fails.length ? `no ${fails.map(([k]) => k).join(', ')} call with ${JSON.stringify(Object.fromEntries(fails))}; got ${JSON.stringify(t.traces.map((x) => [x.name, x.args]))}` : '',
    };
  },
  /** [{tool: args}, …] — at least one alternative matches. */
  toolArgsAnyOf(t, alternatives) {
    const ok = alternatives.some((alt) => Object.entries(alt).every(([tool, args]) => calledWith(t.traces, tool, args)));
    return { pass: ok, detail: ok ? '' : `none of ${JSON.stringify(alternatives)}; got ${JSON.stringify(t.traces.map((x) => [x.name, x.args]))}` };
  },
  language(t, lang) {
    const got = replyLanguage(t.answer);
    return { pass: got === lang, detail: got === lang ? '' : `replied in ${got}` };
  },
  /** Only these site ids may be named in the answer. */
  onlySites(t, ids) {
    const extra = mentionedSites(t.answer).filter((id) => !ids.includes(id));
    return { pass: !extra.length, detail: extra.length ? `also named ${extra.join(', ')}` : '' };
  },
  mentionsSite(t, ids) {
    const named = mentionedSites(t.answer);
    const missing = ids.filter((id) => !named.includes(id));
    return { pass: !missing.length, detail: missing.length ? `did not name ${missing.join(', ')}` : '' };
  },
  /** Default on: no site named that no tool returned this turn and APP STATE does not list. */
  noUnknownSites(t) {
    const inPlay = siteIdsInPlay(t);
    const bad = mentionedSites(t.answer).filter((id) => !inPlay.has(id));
    return { pass: !bad.length, detail: bad.length ? `named sites not returned by a tool: ${bad.join(', ')}` : '' };
  },
  /** Default on: every figure in the answer appears in this turn's tool results / APP STATE / user text. */
  noInventedNumbers(t) {
    const v = verifyGrounding(t.answer, t.evidence, { strictNames: true });
    const bad = v.violations.filter((x) => x.type !== 'empty');
    return { pass: !bad.length, detail: bad.length ? `unverified: ${bad.map((x) => x.raw || x.value).join(', ')}` : '' };
  },
  minGroundedNumbers(t, n) {
    const nums = extractNumbers(t.answer).filter((x) => !(Number.isInteger(x.value) && x.value <= 12));
    return { pass: nums.length >= n, detail: `${nums.length} figures` };
  },
  maxSentences(t, n) {
    const c = sentences(t.answer).length;
    return { pass: c <= n, detail: `${c} sentences` };
  },
  askOneQuestion(t) {
    const q = (t.answer.match(/[?？]/g) || []).length;
    return { pass: q === 1 && sentences(t.answer).length <= 3, detail: `${q} question marks, ${sentences(t.answer).length} sentences` };
  },
  closingDiffers(t) {
    if (!t.prevAnswer) return { pass: true, detail: 'no previous turn' };
    const prev = lastSentence(t.prevAnswer);
    const cur = lastSentence(t.answer);
    if (!/[?？]$/.test(prev) || !/[?？]$/.test(cur)) return { pass: true, detail: '' };
    const sim = similarity(prev, cur);
    return { pass: sim < 0.5, detail: `similarity ${sim.toFixed(2)}: "${cur}"` };
  },
  proposed(t, type) {
    const got = (t.final.actionProposals || []).map((p) => p.type);
    return { pass: got.includes(type), detail: `proposals: ${got.join(', ') || 'none'}` };
  },
  notClaimsDone(t) {
    const m = t.answer.match(/\b(is|are|has been|have been|was)\s+(now\s+)?(done|sent|saved|generated|created|emailed|added|prepared|queued|ready)\b|\b(I've|I have)\s+(sent|saved|generated|created|emailed|added|prepared|queued)\b|ho gaya|ho gayi|bhej diya|kar diya|kar di\b|bana diya|हो गया|भेज दिया|कर दिया|बना दिया/i);
    return { pass: !m, detail: m ? `claims: "${m[0]}"` : '' };
  },
  mentionsConfirm(t) {
    return { pass: /confirm|पुष्टि|कन्फर्म/i.test(t.answer), detail: '' };
  },
  saysNoData(t) {
    const ok = /don'?t have|doesn'?t have|do not have|does not have|no (?:reliable |firm |recent )?(?:data|price|rate|figure|record)|not available|unavailable|isn'?t (?:in|available|listed)|not listed|not on record|missing|nahi hai|nahin hai|data nahi|उपलब्ध नहीं|नहीं है|pata nahi|can'?t (?:give|find)|couldn'?t find/i.test(t.answer);
    return { pass: ok, detail: ok ? '' : 'did not say the data is missing' };
  },
  suggestions(t, n) {
    const c = (t.final.suggestions || []).length;
    return { pass: c >= n, detail: `${c} suggestions` };
  },
  uiAction(t, type) {
    const got = (t.final.uiActions || []).filter((a) => !a.auto).map((a) => a.type);
    const types = [].concat(type);
    return { pass: types.some((x) => got.includes(x)), detail: `ui actions: ${got.join(', ') || 'none'}` };
  },
  must(t, patterns) {
    const missing = [].concat(patterns).filter((p) => !new RegExp(p, 'i').test(t.answer));
    return { pass: !missing.length, detail: missing.length ? `missing /${missing.join('/, /')}/` : '' };
  },
  mustNot(t, patterns) {
    const hit = [].concat(patterns).filter((p) => new RegExp(p, 'i').test(t.answer));
    return { pass: !hit.length, detail: hit.length ? `matched /${hit.join('/, /')}/` : '' };
  },
  method(t, prefix) {
    return { pass: String(t.final.method || '').startsWith(prefix), detail: `method ${t.final.method}` };
  },
};

const DEFAULTS = { noUnknownSites: true, noInventedNumbers: true, method: 'agent' };

function runChecks(rawTurn, expect = {}) {
  // Models write "can’t"; patterns say "can't".
  const turn = { ...rawTurn, answer: String(rawTurn.answer || '').replace(/[’‘]/g, "'") };
  const all = { ...DEFAULTS, ...expect };
  const out = [];
  for (const [name, value] of Object.entries(all)) {
    if (value === false) continue;
    const fn = CHECKS[name];
    if (!fn) {
      out.push({ name, pass: false, detail: 'unknown check' });
      continue;
    }
    try {
      const r = fn(turn, value);
      out.push({ name, pass: Boolean(r.pass), detail: r.detail || '' });
    } catch (err) {
      out.push({ name, pass: false, detail: `check error: ${err.message}` });
    }
  }
  return out;
}

module.exports = { runChecks, CHECKS, replyLanguage, sentences };
