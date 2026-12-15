/**
 * Reply filter for Ask LOCATIUM: style rules and number verification, applied sentence by
 * sentence BEFORE anything reaches the user.
 *
 * The old flow streamed the model's text, verified it afterwards, and on failure swapped in a
 * second, rule-based answer under "here is the verified version" — the user saw both. Now each
 * sentence is cleaned and checked as it completes:
 *
 *   - report labels ("Executive Summary:", "Verdict:", "Why it matters:") and headings are removed
 *   - a sentence with a figure not in LIVE DATA is dropped (and logged); if the very first
 *     sentence fails, nothing has been shown yet, so the caller regenerates once instead
 *   - a reply in the wrong language is caught on its first sentence, before it is shown
 *   - length is capped (≤5 sentences, ≤3 list items, ~3 figures outside a list)
 *   - the reply ends on a question or next step
 *
 * The same filter runs over complete text for the non-streaming path, so both behave alike.
 */

const { verifyGrounding, extractNumbers, extractNameCandidates } = require('./assistant-guardrail.service');

const MAX_PROSE = 5;
const MAX_LIST = 3;
const MAX_PROSE_NUMBERS = 3;

/** Report-style labels that must never appear in a chat bubble, in any language. */
const LABEL_WORDS = [
  'executive summary', 'summary', 'verdict', 'breakdown', 'why it matters', 'watch-out', 'watch out',
  'connectivity', 'recommendation', 'conclusion', 'overview', 'key strengths', 'key risks', 'land',
  'note', 'bottom line', 'tl;dr', 'next step', 'next steps', 'missing', 'risks', 'risk', 'tip', 'pro tip',
  'निष्कर्ष', 'सारांश', 'फ़ैसला', 'फैसला', 'अगला कदम',
];
const LABEL_PREFIX_RE = new RegExp(
  `^\\s*(?:\\*\\*|__)?\\s*(?:${LABEL_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\;-]/g, '\\$&')).join('|')})\\s*(?:\\*\\*|__)?\\s*[:：]\\s*(?:\\*\\*|__)?\\s*`,
  'i'
);
const INLINE_LABEL_RE = /\b(?:why it matters|executive summary|verdict|breakdown)\s*[:：]\s*/gi;
const ABBREVIATIONS = /(?:^|\s)(?:rs|no|e\.g|i\.e|dr|st|approx|vs|sq|mr|mrs|ms|nos)\.$/i;

function stripLabels(unit) {
  let s = String(unit || '');
  s = s.replace(/^\s*#{1,6}\s+/, ''); // markdown heading, not "#1"
  s = s.replace(LABEL_PREFIX_RE, '');
  s = s.replace(INLINE_LABEL_RE, '');
  s = s.replace(/^\s*\*\*\s*\*\*\s*/, '').trim();
  // A removed label can leave "it is near." — restore the sentence capital.
  if (s !== String(unit || '').trim()) s = s.replace(/^[a-z]/, (c) => c.toUpperCase());
  return s;
}


function isListItem(s) {
  return /^\s*(?:\d{1,2}[.)]|[-•*])\s+/.test(s);
}

function scriptRatio(text) {
  const dev = (String(text).match(/[ऀ-ॿ]/g) || []).length;
  const lat = (String(text).match(/[A-Za-z]/g) || []).length;
  return { dev, lat, total: dev + lat, devRatio: dev + lat ? dev / (dev + lat) : 0 };
}

/** Hindi function words that turn up in nearly every Hinglish sentence and almost never in English. */
const HINGLISH_GLUE = new Set(['hai', 'hain', 'ka', 'ki', 'ke', 'ko', 'mein', 'se', 'nahi', 'nahin', 'aur', 'bhi', 'kar', 'karo', 'karein', 'ho', 'hoga', 'hogi', 'tha', 'thi', 'raha', 'rahi', 'wala', 'wali', 'liye', 'yeh', 'ye', 'woh', 'wo', 'aap', 'aapka', 'aapke', 'apna', 'apne', 'kya', 'toh', 'sirf', 'lekin', 'par', 'yahan', 'wahan', 'jagah', 'zameen', 'lagbhag', 'kareeb', 'chahiye', 'sakte', 'sakta', 'batao', 'dekho']);

/**
 * Does this sentence read as the language we promised the user?
 * `strictHinglish`: a Hinglish reply must actually be Hinglish (the agent sets it; the legacy
 * path accepts any Roman-script reply for Hinglish).
 */
function languageMatches(text, lang, { strictHinglish = false } = {}) {
  const { total, devRatio } = scriptRatio(text);
  if (total < 12) return true;
  if (lang === 'hi') return devRatio >= 0.5;
  if (devRatio > 0.1) return false;
  if (lang === 'hinglish' && strictHinglish) {
    const words = String(text).toLowerCase().match(/[a-z]+/g) || [];
    if (words.length < 5) return true;
    return words.some((w) => HINGLISH_GLUE.has(w));
  }
  return true;
}

/**
 * Split off complete units (sentences or lines) from a growing buffer.
 * `sep` carries the separator owed to the next unit across calls ('\n' after a line break).
 * @returns {{units: Array<{text: string, sep: string}>, rest: string, sep: string}}
 */
function takeUnits(buffer, { final = false, sep: carried = '' } = {}) {
  const units = [];
  let start = 0;
  let sep = carried;
  const push = (end, nextSep) => {
    const text = buffer.slice(start, end).trim();
    if (text) {
      units.push({ text, sep });
      sep = nextSep;
    } else if (nextSep === '\n') {
      sep = '\n';
    }
    start = end;
  };
  for (let i = 0; i < buffer.length; i += 1) {
    const ch = buffer[i];
    if (ch === '\n') {
      push(i, '\n');
      start = i + 1;
      continue;
    }
    if ('.!?।'.includes(ch)) {
      const next = buffer[i + 1];
      if (next === undefined) break; // "1.5" or a list marker may still continue
      if (!/\s/.test(next)) continue;
      const sofar = buffer.slice(start, i + 1);
      if (/^\s*(?:\d{1,2}|[a-z])[.)]$/i.test(sofar)) continue; // "1." list marker
      if (ABBREVIATIONS.test(sofar)) continue;
      push(i + 1, ' ');
    }
  }
  if (final) {
    push(buffer.length, sep);
    return { units, rest: '', sep };
  }
  return { units, rest: buffer.slice(start), sep };
}

/**
 * Stateful filter: feed it units in order; it decides emit / drop / abort for each.
 */
/** Zone names listed in the context's RANKED ZONES block. */
function knownZoneNames(contextText) {
  const names = new Set();
  for (const m of String(contextText || '').matchAll(/^\s*#\d+ \[[^\]]*\] (.+?)(?: — [^(]*)? \(/gm)) names.add(m[1].trim());
  return [...names];
}

function editDistance(a, b) {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The model sometimes misspells a zone it was given ("HSIIDC Sonarat Zone"). Restoring the
 * real name is not inventing anything; an unknown name still fails verification.
 */
function fixNameTypos(text, names) {
  if (!names.length) return text;
  let out = text;
  for (const cand of extractNameCandidates(text)) {
    const c = squash(cand);
    if (c.length < 6 || names.some((n) => squash(n).includes(c))) continue;
    const hit = names.find((n) => editDistance(c, squash(n)) <= 2);
    if (hit) out = out.split(cand).join(hit);
  }
  return out;
}

const LEADING_GREETING_RE = /^\s*(?:hi|hello|hey|namaste|namaskar|हाय|हैलो|नमस्ते|नमस्कार)\s*[,!।]+\s*/i;

function capitalizeFirst(s) {
  return s.replace(/^(\s*)([a-z])/, (m, sp, c) => sp + c.toUpperCase());
}

class ReplyFilter {
  constructor({
    contextText = '',
    lang = 'en',
    closing = null,
    onEvent = null,
    stripGreeting = false,
    zoneNames = null,
    maxProse = MAX_PROSE,
    maxList = MAX_LIST,
    maxProseNumbers = MAX_PROSE_NUMBERS,
    strictHinglish = false,
  } = {}) {
    this.strictHinglish = strictHinglish;
    this.stripGreeting = stripGreeting;
    // The agent passes the site names its tools returned; the legacy path parses RANKED ZONES.
    this.zoneNames = Array.isArray(zoneNames) ? zoneNames : knownZoneNames(contextText);
    this.maxProse = maxProse;
    this.maxList = maxList;
    this.maxProseNumbers = maxProseNumbers;
    this.contextText = contextText;
    this.lang = lang;
    this.closing = closing;
    this.onEvent = onEvent;
    this.emitted = [];
    this.prose = 0;
    this.list = 0;
    this.proseNumbers = 0;
    this.pendingQuestion = null;
    this.languageChecked = false;
    this.drops = [];
  }

  /** @returns {{action: 'emit'|'drop'|'abort', text?: string, reason?: string, violations?: Array}} */
  accept(unit) {
    let clean = stripLabels(unit.text);
    // "Hi, ..." in the middle of a conversation reads like a form letter.
    if (this.stripGreeting && !this.emitted.length) clean = capitalizeFirst(clean.replace(LEADING_GREETING_RE, ''));
    if (!clean.trim()) return { action: 'drop', reason: 'empty' };
    const list = isListItem(clean);

    if (!this.languageChecked && !list && scriptRatio(clean).total >= 12) {
      this.languageChecked = true;
      if (!languageMatches(clean, this.lang, { strictHinglish: this.strictHinglish })) {
        if (!this.emitted.length) return { action: 'abort', reason: 'language' };
      }
    }

    clean = fixNameTypos(clean, this.zoneNames);
    // One currency style everywhere: the context says "Rs", people read "₹".
    clean = clean.replace(/\bRs\.?\s?(?=\d)/g, '₹');
    const check = verifyGrounding(clean, this.contextText);
    const failed = check.violations.filter((v) => v.type !== 'empty');
    if (failed.length) {
      if (!this.emitted.length) return { action: 'abort', reason: 'unverified', violations: failed };
      this.drops.push({ reason: 'unverified', violations: failed });
      this.onEvent?.({ action: 'drop_sentence', reason: 'unverified', violations: failed, language: this.lang });
      return { action: 'drop', reason: 'unverified', violations: failed };
    }

    const numbers = extractNumbers(clean).filter((n) => !(Number.isInteger(n.value) && n.value <= 12)).length;
    if (list) {
      if (this.list >= this.maxList) return { action: 'drop', reason: 'length' };
      this.list += 1;
    } else {
      const overLength = this.prose >= this.maxProse;
      const overNumbers = this.prose > 0 && this.proseNumbers + numbers > this.maxProseNumbers;
      if (overLength || overNumbers) {
        if (/[?？]\s*$/.test(clean)) this.pendingQuestion = clean;
        return { action: 'drop', reason: 'length' };
      }
      this.prose += 1;
      this.proseNumbers += numbers;
    }
    const text = (this.emitted.length ? unit.sep || ' ' : '') + clean;
    this.emitted.push(clean);
    return { action: 'emit', text };
  }

  /** Text to append so the reply ends on a question or a next step ('' when it already does). */
  finish() {
    if (!this.emitted.length) return '';
    const last = this.emitted[this.emitted.length - 1];
    if (/[?？]\s*$/.test(last)) return '';
    const tail = this.pendingQuestion || this.closing;
    if (!tail) return '';
    this.emitted.push(tail);
    return (isListItem(last) ? '\n' : ' ') + tail;
  }

  text() {
    return this.emitted.join(' ');
  }
}

/**
 * Run complete text through the filter. Used for non-streamed and regenerated replies.
 * @returns {{text: string, aborted: boolean, reason?: string, violations?: Array, drops: Array}}
 */
function filterText(text, opts = {}) {
  const filter = new ReplyFilter(opts);
  const { units } = takeUnits(String(text || ''), { final: true });
  let out = '';
  for (const unit of units) {
    const r = filter.accept(unit);
    if (r.action === 'abort') return { text: '', aborted: true, reason: r.reason, violations: r.violations || [], drops: filter.drops };
    if (r.action === 'emit') out += r.text;
  }
  if (!out.trim()) return { text: '', aborted: true, reason: 'empty', violations: [], drops: filter.drops };
  out += filter.finish();
  return { text: out, aborted: false, drops: filter.drops };
}

/** Light clean-up for deterministic text: labels and headings only (it is already grounded). */
function tidy(text) {
  return String(text || '')
    .split('\n')
    .map((line) => stripLabels(line))
    .filter((line) => line.trim())
    .join('\n');
}

module.exports = {
  ReplyFilter,
  filterText,
  takeUnits,
  stripLabels,
  tidy,
  languageMatches,
  MAX_PROSE,
  MAX_LIST,
};
