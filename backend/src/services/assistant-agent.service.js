/**
 * Ask LOCATIUM agent: the model decides what to look up, our tools supply every fact.
 *
 *   system prompt → APP STATE + language + memory → last turns → user message
 *        │
 *   LLM (tools, tool_choice auto) ──tool_calls──► runTool() ──compact JSON──┐
 *        ▲                                                                  │
 *        └──────────────────────── up to MAX_ROUNDS ◄───────────────────────┘
 *        │ text (then a forced final round with tool_choice "none")
 *   ReplyFilter: every sentence checked against THIS turn's tool results + APP STATE
 *        │
 *   stream sentences → final envelope (old fields + uiActions, suggestions, toolTrace, shortlist)
 *
 * Failure ladder, so a turn always returns something honest:
 *   bad first sentence → regenerate once with the problem fed back → rule-based reply.
 *   LLM unavailable / quota spent before anything was shown → caller falls back to the rule-based
 *   pipeline (assistant.service), with a short note when the daily quota is the reason.
 */

const llmAdapter = require('./llm/llm-adapter');
const telemetry = require('./llm/llm-telemetry');
const language = require('./assistant-language.service');
const memoryService = require('./assistant-memory.service');
const style = require('./assistant-style.service');
const { localizeTurn } = require('./assistant-i18n.service');
const { SYSTEM_PROMPT, LANGUAGE_LINE } = require('./assistant-agent-prompt');
const { deriveAppState, renderAppState } = require('./assistant-appstate.service');
const { toolSchemas, runTool, createToolContext } = require('./assistant-tools');
const { AppError } = require('../middleware/error.middleware');

const MAX_ROUNDS = Number(process.env.ASSISTANT_AGENT_MAX_ROUNDS) || 4;
const HISTORY_TURNS = Number(process.env.ASSISTANT_AGENT_HISTORY_TURNS) || 8;
const LLM_TIMEOUT_MS = Number(process.env.ASSISTANT_LLM_TIMEOUT_MS) || 20000;
const MAX_TOKENS = Number(process.env.ASSISTANT_AGENT_MAX_TOKENS) || 900;
const TEMPERATURE = Number(process.env.ASSISTANT_AGENT_TEMPERATURE) || 0.4;
const FOLLOWUP_RE = /(?:^|\n)[ \t*_>#-]*FOLLOW[- ]?UPS?\s*:?|FOLLOW[- ]?UPS?\s*:/i;

const TOOL_NAME_RE = /\b(?:score_location|get_site_details|search_sites|compare_sites|cost_breakdown|explain_term|ui_action|propose_action|tool_choice|APP STATE)\b/i;

/** "It's done / sent / prepared" — false while a proposal still waits for the user's Confirm. */
const CLAIMS_DONE_RE = /\b(?:has|have|had)\s+been\s+(?:done|sent|saved|generated|created|emailed|added|prepared|queued|scheduled|set up)\b|\b(?:I'?ve|I have|I(?:'| ha)ve just)\s+(?:sent|saved|generated|created|emailed|added|prepared|queued|scheduled|set up)\b|\b(?:is|are)\s+(?:now\s+)?(?:done|sent|saved|ready|generated|created)\b|ho gaya|ho gayi|bhej diya|bhej di\b|kar diya|kar di\b|bana diya|save kar|हो गया|हो गई|भेज दिया|कर दिया|बना दिया/i;

const DISCLAIMER_EN = 'Based on LOCATIUM’s data — please verify with official records before you decide.';

function isEnabled() {
  return String(process.env.ASSISTANT_AGENT_ENABLED ?? 'true').toLowerCase() !== 'false';
}

/* ------------------------------------------------------------------ */
/* message assembly                                                    */
/* ------------------------------------------------------------------ */

function resolveLanguage(q, input, appState) {
  const detected = language.detectLanguage(q);
  const pref = input.language || (appState.uiLanguage !== 'auto' ? appState.uiLanguage : null);
  return { reply: ['en', 'hi', 'hinglish'].includes(pref) ? pref : detected.language, detected };
}

/** The last question the assistant asked, so the model can avoid repeating it. */
function lastClosingLine(history = []) {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const m = history[i];
    if (m?.role !== 'assistant') continue;
    const text = String(m.content || m.text || '').trim();
    const sentences = text.split(/(?<=[.!?।])\s+/).filter(Boolean);
    const last = sentences[sentences.length - 1] || '';
    return /[?？]$/.test(last) ? last.slice(0, 160) : null;
  }
  return null;
}

function turnContextBlock({ appState, replyLanguage, memory, history }) {
  const lines = [`LANGUAGE: ${LANGUAGE_LINE[replyLanguage] || LANGUAGE_LINE.en}`, renderAppState(appState)];
  if (memory?.summary) lines.push(`EARLIER IN THIS CONVERSATION: ${String(memory.summary).slice(0, 600)}`);
  const closing = lastClosingLine(history);
  if (closing) lines.push(`YOUR PREVIOUS CLOSING LINE (do not repeat it): "${closing}"`);
  return lines.join('\n');
}

function buildMessages({ q, history, appState, replyLanguage, memory }) {
  const messages = [{ role: 'system', content: turnContextBlock({ appState, replyLanguage, memory, history }) }];
  for (const m of (history || []).slice(-HISTORY_TURNS)) {
    const role = m?.role === 'user' ? 'user' : m?.role === 'assistant' ? 'assistant' : null;
    const content = String(m?.content || m?.text || '').slice(0, 700).trim();
    if (role && content) messages.push({ role, content });
  }
  // Small models drift to English and forget the FOLLOWUPS line; a reminder next to the question
  // (the most recent text they read) holds both far better than the system prompt alone.
  messages.push({ role: 'user', content: `${q}\n\n(${REMINDER[replyLanguage] || REMINDER.en})` });
  return messages;
}

const REMINDER = {
  en: 'Reply in English. Last line: FOLLOWUPS: [...]',
  hi: 'जवाब हिंदी (देवनागरी) में दें। Last line: FOLLOWUPS: [...] in Hindi',
  hinglish: 'Reply in Hinglish (Roman-script Hindi, jaise user likh raha hai). Last line: FOLLOWUPS: [...] in Hinglish',
};

/** Word-overlap similarity, for "is this the same closing question as last time?". */
function similarity(a, b) {
  const words = (s) => new Set(String(s || '').toLowerCase().replace(/#\d+/g, ' ').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter += 1;
  return inter / (A.size + B.size - inter);
}

const SITE_ID_TEXT = '[a-z][a-z0-9_]{1,40}:\\d{1,12}';
const ID_RES = [
  new RegExp(`\\s*[(\\[]\\s*(?:id\\s*[:=]?\\s*)?${SITE_ID_TEXT}\\s*[)\\]]`, 'gi'), // " (id hsiidc_boundary:5)"
  new RegExp(`[,;]?\\s*\\bid\\s*[:=]?\\s*${SITE_ID_TEXT}`, 'gi'), // ", id=hsiidc_boundary:5"
  new RegExp(`\\b${SITE_ID_TEXT}\\b`, 'gi'), // a bare id
];

/**
 * Chat-bubble hygiene: markdown emphasis reads as a report label (keep the words, drop the stars),
 * and internal site ids ("hsiidc_boundary:5") are never shown to a user.
 */
function plainEmphasis(text) {
  let out = String(text || '').replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/__([^_\n]+)__/g, '$1');
  for (const re of ID_RES) out = out.replace(re, '');
  return out;
}

/* ------------------------------------------------------------------ */
/* follow-up suggestions (the FOLLOWUPS: tail)                         */
/* ------------------------------------------------------------------ */

/** Split model text into the visible reply and the raw FOLLOWUPS tail (if any). */
function splitFollowups(text) {
  const src = String(text || '');
  const m = FOLLOWUP_RE.exec(src);
  if (!m) return { body: src, tail: null };
  return { body: src.slice(0, m.index), tail: src.slice(m.index + m[0].length) };
}

function parseSuggestions(tail, { query = '' } = {}) {
  if (!tail) return [];
  const raw = String(tail).trim();
  let items = null;
  const arr = raw.match(/\[[\s\S]*\]/);
  if (arr) {
    try {
      const parsed = JSON.parse(arr[0]);
      if (Array.isArray(parsed)) items = parsed;
    } catch {
      items = arr[0].replace(/^\[|\]$/g, '').split(/"\s*,\s*"/);
    }
  }
  if (!items) items = raw.split(/\n|\||;/);
  const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}#]+/gu, ' ').trim();
  const seen = new Set([norm(query)]);
  const out = [];
  for (const it of items) {
    const s = String(it || '')
      .replace(/^[\s"'`\-*•\d.)]+|["'`\s]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (s.length < 3 || s.length > 70) continue;
    const key = norm(s);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= 3) break;
  }
  return out;
}

/** Chips for when the model left out its FOLLOWUPS line: next steps that fit the tool it used. */
const DEFAULT_SUGGESTIONS = {
  search_sites: {
    en: ['Compare #1 and #2', 'Risks on #1?', 'Show cheaper options'],
    hi: ['#1 और #2 की तुलना करो', '#1 के जोखिम?', 'सस्ते विकल्प दिखाओ'],
    hinglish: ['#1 aur #2 compare karo', '#1 ke risks?', 'Saste options dikhao'],
  },
  compare_sites: {
    en: ['Risks on #1?', 'All-in cost for 500 sq yd at #1'],
    hi: ['#1 के जोखिम?', '#1 पर 500 गज का कुल खर्च'],
    hinglish: ['#1 ke risks?', '#1 par 500 gaj ka total kharcha'],
  },
  score_location: {
    en: ['What does land cost here?', 'Find better sites nearby'],
    hi: ['यहाँ ज़मीन का रेट क्या है?', 'पास में बेहतर जगह दिखाओ'],
    hinglish: ['Yahan zameen ka rate kya hai?', 'Paas mein better sites dikhao'],
  },
  get_site_details: {
    en: ['All-in cost for 500 sq yd', 'Compare #1 and #2', 'What checks before buying?'],
    hi: ['500 गज का कुल खर्च', '#1 और #2 की तुलना करो', 'खरीदने से पहले क्या जाँचें?'],
    hinglish: ['500 gaj ka total kharcha', '#1 aur #2 compare karo', 'Kharidne se pehle kya check karein?'],
  },
  cost_breakdown: {
    en: ['Show cheaper options', 'What checks before buying?'],
    hi: ['सस्ते विकल्प दिखाओ', 'खरीदने से पहले क्या जाँचें?'],
    hinglish: ['Saste options dikhao', 'Kharidne se pehle kya check karein?'],
  },
};

function defaultSuggestions(traces, lang, q) {
  const last = [...traces].reverse().find((t) => t.ok && DEFAULT_SUGGESTIONS[t.name]);
  if (!last) return [];
  const set = DEFAULT_SUGGESTIONS[last.name][lang] || DEFAULT_SUGGESTIONS[last.name].en;
  return parseSuggestions(JSON.stringify(set), { query: q });
}

/* ------------------------------------------------------------------ */
/* evidence for the guardrail                                          */
/* ------------------------------------------------------------------ */

function evidenceText({ traces, appState, q }) {
  // Scores are shown as "71/100": the scale itself is never an invented figure.
  return [renderAppState(appState), `USER SAID: ${q}`, 'SCALE: scores are out of 100', ...traces.map((t) => `${t.name}: ${JSON.stringify(t.result)}`)].join('\n');
}

function siteNames({ traces, appState }) {
  const names = new Set();
  for (const r of appState.lastShortlist || []) names.add(r.name);
  if (appState.selectedSite?.name) names.add(appState.selectedSite.name);
  const collect = (node) => {
    if (Array.isArray(node)) node.forEach(collect);
    else if (node && typeof node === 'object') {
      if (typeof node.name === 'string' && (node.id || node.site_id)) names.add(node.name);
      Object.values(node).forEach(collect);
    }
  };
  traces.forEach((t) => collect(t.result));
  return [...names];
}

/* ------------------------------------------------------------------ */
/* envelope                                                            */
/* ------------------------------------------------------------------ */

function mapActionsFor(ctx) {
  const out = [];
  const top = ctx.searchRows?.[0];
  if (top?.center?.lat != null) {
    out.push({ type: 'flyTo', label: `Show ${top.name} on map`, readOnly: true, params: { lat: top.center.lat, lng: top.center.lng, zoom: 12, name: top.name, zoneId: top.id } });
  }
  if (ctx.searchRows?.length > 1) {
    out.push({ type: 'highlightOpportunities', label: 'Pin top matches', readOnly: true, params: { highlights: ctx.mapHighlights || [] } });
  }
  return out.slice(0, 2);
}

function toolTraceFor(traces) {
  return traces.map((t) => ({
    name: t.name,
    args: t.args,
    ok: t.ok,
    ms: t.ms,
    ...(t.ok ? {} : { error: t.result?.error?.code || t.result?.error || 'failed' }),
  }));
}

function buildEnvelope({ prep, ctx, traces, answer, method, meta, suggestions, guardrail, nextMemory, showDisclaimer }) {
  const lang = prep.replyLanguage;
  const shortlist = ctx.searchRows?.length
    ? ctx.searchRows.map((z, i) => ({ rank: i + 1, id: z.id, name: z.name, district: z.district, lat: z.center?.lat ?? null, lng: z.center?.lng ?? null }))
    : null;
  const s = ctx.scoredLocation;
  const searchArgs = [...traces].reverse().find((t) => t.name === 'search_sites' && t.ok)?.args || {};
  return localizeTurn(
    {
      answer,
      method,
      provider: meta.provider || null,
      model: meta.model || null,
      intent: traces[0]?.name || 'conversation',
      intents: [...new Set(traces.map((t) => t.name))],
      dialogue: null,
      language: {
        reply: lang,
        detected: prep.detected?.language || lang,
        confidence: prep.detected?.confidence ?? null,
        speechLocale: lang === 'hi' ? 'hi-IN' : 'en-IN',
      },
      beginner: { isNew: false, starters: [], terms: [] },
      disclaimer: showDisclaimer ? DISCLAIMER_EN : null,
      mapActions: mapActionsFor(ctx),
      actionProposals: ctx.proposals.slice(0, 2),
      followUps: suggestions,
      suggestions,
      uiActions: ctx.uiActions,
      shortlist,
      toolTrace: toolTraceFor(traces),
      session: nextMemory,
      contextSummary: {
        sector: searchArgs.purpose || prep.appState.filters.purpose || null,
        district: searchArgs.district || prep.appState.filters.district || null,
        budgetInr: searchArgs.max_budget_inr || prep.appState.filters.budgetInr || null,
        risk: searchArgs.risk || null,
        opportunityCount: ctx.searchRows?.length || 0,
        hasScore: Boolean(s),
        overallScore: s?.overallScore ?? null,
        clarification: !traces.length && /[?？]\s*$/.test(String(answer || '').trim()),
        partial: traces.some((t) => t.result?.error?.code === 'TIMEOUT'),
      },
      resolvedReferences: null,
      queryRewrite: null,
      grounding: { toolCalls: traces.length, rounds: meta.rounds || 0, elapsedMs: meta.toolMs || 0, partial: false },
      guardrail,
      cacheHit: false,
      opportunities: (ctx.searchRows || []).slice(0, 6),
      scoredLocation: s
        ? { overallScore: s.overallScore, verdict: s.insights?.verdict, landValue: s.landValue, scores: s.scores || null, distancesKm: s.distancesKm || null }
        : null,
      usage: meta.usage || null,
      ttftMs: meta.ttftMs ?? null,
      elapsedMs: Date.now() - prep.startedAt,
    },
    lang
  );
}

function nextMemoryFor(prep, ctx, traces, showDisclaimer) {
  const searchArgs = [...traces].reverse().find((t) => t.name === 'search_sites' && t.ok)?.args || {};
  const sector = searchArgs.purpose ? require('./assistant-tools/data-tools').sectorFor(searchArgs.purpose, ctx) : null;
  return memoryService.updateMemory({
    memory: prep.memory,
    context: {
      primaryIntent: traces[0]?.name || 'conversation',
      sector,
      district: searchArgs.district || null,
      budgetInr: searchArgs.max_budget_inr || null,
      risk: searchArgs.risk === 'low' ? 'low' : null,
    },
    summary: prep.memory.summary || '',
    opportunities: ctx.searchRows || [],
    proposals: ctx.proposals || [],
    dialogueState: { ...prep.memory.state, lastAsked: null, disclaimerShown: Boolean(prep.memory.state.disclaimerShown || showDisclaimer) },
  });
}

function addUsage(total, u) {
  if (!u) return total;
  const out = total || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  out.prompt_tokens += u.prompt_tokens || 0;
  out.completion_tokens += u.completion_tokens || 0;
  out.total_tokens += u.total_tokens || 0;
  return out;
}

/* ------------------------------------------------------------------ */
/* the turn                                                            */
/* ------------------------------------------------------------------ */

function prepare(input = {}) {
  if (input.query != null && typeof input.query !== 'string') throw AppError.badRequest('query must be a string');
  const q = String(input.query || '').trim();
  if (!q) throw AppError.badRequest('query is required');
  const memory = memoryService.normalizeMemory(input.session || {});
  const appState = deriveAppState(input, memory);
  const { reply, detected } = resolveLanguage(q, input, appState);
  return { q, memory, appState, replyLanguage: reply, detected, startedAt: Date.now(), history: Array.isArray(input.history) ? input.history : [] };
}

const REVISION = {
  language: (lang) => `REVISION NEEDED: write the whole answer in ${LANGUAGE_LINE[lang] || 'English'}. Same content, then the FOLLOWUPS line.`,
  unverified: (v) => `REVISION NEEDED: your draft stated figures or names that no tool returned this turn (${v}). Answer again using only figures and site names from the tool results above, or none. Then the FOLLOWUPS line.`,
  empty: () => 'REVISION NEEDED: you returned no answer. Answer the user now from the tool results above, then the FOLLOWUPS line.',
};

/**
 * Run one agent turn. Async generator of events:
 *   {type:'status', phase:'tool', detail}  a tool is about to run (UI shows "checking …")
 *   {type:'meta', payload}                 cards / map actions, before the first text
 *   {type:'token', text}                   verified text, sentence by sentence
 *   {type:'final', payload}                full envelope; payload.answer === all streamed text
 *
 * Throws only if the LLM fails before any text was shown (caller falls back).
 * `onTrace(result)` receives each full tool result (the eval uses it; the envelope's toolTrace is compact).
 */
async function* runAgent(input = {}, { stream = true, onTrace = null } = {}) {
  const prep = prepare(input);
  const { q, appState, replyLanguage } = prep;
  const ctx = createToolContext({ appState, authenticated: input.authenticated, language: replyLanguage });
  const tools = toolSchemas();
  const messages = buildMessages({ q, history: prep.history, appState, replyLanguage, memory: prep.memory });
  const traces = [];
  const meta = { rounds: 0, usage: null, ttftMs: null, provider: null, model: null, toolMs: 0 };

  const filter = new style.ReplyFilter({
    contextText: evidenceText({ traces, appState, q }),
    zoneNames: siteNames({ traces, appState }),
    lang: replyLanguage,
    closing: null,
    stripGreeting: prep.memory.turnCount > 0 || prep.history.length > 0,
    maxProse: 6,
    maxList: 5,
    maxProseNumbers: 8,
    onEvent: (e) => telemetry.recordGuardrail(e),
  });
  const refreshFilter = () => {
    filter.contextText = evidenceText({ traces, appState, q });
    filter.zoneNames = siteNames({ traces, appState });
  };

  const prevClosing = lastClosingLine(prep.history);
  let shown = '';
  let listNo = 0;
  let langDecided = replyLanguage !== 'hinglish';
  let pendingUnits = [];
  let tail = null;
  let failure = null;
  let metaSent = false;
  let forcedFinal = false;
  let finished = false;

  const metaEvent = () => ({
    type: 'meta',
    payload: buildEnvelope({ prep, ctx, traces, answer: '', method: 'agent', meta, suggestions: [], guardrail: null, nextMemory: null, showDisclaimer: false }),
  });

  /** Feed model text through the filter; returns events to yield. Stops at FOLLOWUPS. */
  function* feedText(state, chunk, final = false) {
    if (tail != null) {
      tail += chunk;
      return;
    }
    state.buffer += chunk;
    const cut = splitFollowups(state.buffer);
    let workable = state.buffer;
    if (cut.tail != null) {
      workable = cut.body;
      tail = cut.tail;
    } else {
      // Hold back a trailing partial line that could be the start of "FOLLOWUPS".
      const nl = workable.lastIndexOf('\n');
      const lastLine = workable.slice(nl + 1).trim();
      if (!final && lastLine && /^[*_>#-]*\s*F(O(L(L(O(W(U(P(S)?)?)?)?)?)?)?)?$/i.test(lastLine)) return;
    }
    const split = style.takeUnits(workable, { sep: state.sep, final: final || tail != null });
    state.buffer = tail != null ? '' : split.rest;
    state.sep = split.sep;
    let units = split.units;
    // Hinglish vs English can't be judged on a short opener ("Score 69/100."): hold the first
    // units until there are enough words, judge them together, and only then show them.
    if (!langDecided) {
      pendingUnits.push(...units);
      units = [];
      const words = pendingUnits.map((u) => u.text).join(' ').toLowerCase().match(/[a-z]+/g) || [];
      if (words.length >= 8 || final || tail != null) {
        langDecided = true;
        const sample = pendingUnits.map((u) => plainEmphasis(u.text)).join(' ');
        if (!style.languageMatches(sample, 'hinglish', { strictHinglish: true })) {
          failure = { action: 'abort', reason: 'language' };
          return;
        }
        units = pendingUnits;
        pendingUnits = [];
      }
    }
    for (const unit of units) {
      const text = plainEmphasis(unit.text);
      // The same closing question as last turn makes the bot sound canned: drop it.
      if (prevClosing && /[?？]\s*$/.test(text) && similarity(text, prevClosing) >= 0.5) {
        telemetry.recordGuardrail({ action: 'drop_sentence', reason: 'repeated_closing', language: replyLanguage });
        continue;
      }
      // Our tool names mean nothing to a user ("use search_sites"): drop the sentence.
      if (TOOL_NAME_RE.test(text)) {
        telemetry.recordGuardrail({ action: 'drop_sentence', reason: 'tool_name', language: replyLanguage });
        continue;
      }
      // Nothing has run yet while an action waits for Confirm: never let the reply say otherwise.
      if (ctx.proposals.length && CLAIMS_DONE_RE.test(text)) {
        telemetry.recordGuardrail({ action: 'drop_sentence', reason: 'claims_done', language: replyLanguage });
        continue;
      }
      const r = filter.accept({ ...unit, text });
      if (r.action === 'emit') {
        if (!metaSent) {
          metaSent = true;
          yield metaEvent();
        }
        // A dropped list item must not leave a gap in the numbering ("1, 2, 3, 5").
        let out = r.text;
        const num = /^(\s*)(\d{1,2})([.)]\s)/.exec(out);
        if (num) {
          listNo += 1;
          out = out.replace(num[0], `${num[1]}${listNo}${num[3]}`);
        } else if (/^\n/.test(out) && !/^\s*[-•*]\s/.test(out)) {
          // A new line that is not a list item ends the list; a second sentence inside an item does not.
          listNo = 0;
        }
        shown += out;
        yield { type: 'token', text: out };
      } else if (r.action === 'abort') {
        failure = r;
        return;
      }
    }
  }

  for (let round = 0; round <= MAX_ROUNDS && !finished && !failure; round += 1) {
    const lastRound = round === MAX_ROUNDS;
    if (lastRound) forcedFinal = true;
    meta.rounds = round + 1;
    const req = {
      systemPrompt: SYSTEM_PROMPT,
      messages,
      tools,
      toolChoice: lastRound ? 'none' : 'auto',
      maxTokens: MAX_TOKENS,
      temperature: TEMPERATURE,
      timeoutMs: LLM_TIMEOUT_MS,
      signal: input.signal,
    };

    let done = null;
    const state = { buffer: '', sep: '' };
    try {
      if (stream) {
        for await (const chunk of llmAdapter.streamChat(req)) {
          if (chunk.type === 'token') {
            yield* feedText(state, chunk.text);
            if (failure) break;
          } else if (chunk.type === 'done') {
            done = chunk;
          }
        }
      } else {
        const res = await llmAdapter.complete(req);
        done = { ...res, type: 'done' };
        if (!res.toolCalls?.length && res.text) yield* feedText(state, res.text);
      }
    } catch (err) {
      if (!shown.trim()) throw err;
      // Partial reply already on screen: finish with what we have.
      telemetry.recordTurn({ method: 'agent_interrupted', error: err.message });
      finished = true;
      break;
    }
    if (done) {
      meta.usage = addUsage(meta.usage, done.usage);
      meta.provider = done.provider || meta.provider;
      meta.model = done.model || meta.model;
      if (meta.ttftMs == null && done.ttftMs != null) meta.ttftMs = done.ttftMs;
    }
    if (failure) break;

    const calls = done?.toolCalls || [];
    if (calls.length && !lastRound) {
      messages.push(done.message);
      const started = Date.now();
      for (const call of calls) {
        yield { type: 'status', phase: 'tool', detail: call.name === 'get_site_details' && Array.isArray(call.args?.aspects) ? `${call.name}:${call.args.aspects.join(',')}` : call.name };
      }
      // gpt-oss issues one call per round; when a model sends several, they are independent.
      const results = await Promise.all(calls.map((c) => runTool(c, ctx)));
      meta.toolMs += Date.now() - started;
      for (const r of results) {
        traces.push(r);
        if (onTrace) onTrace(r);
        messages.push({ role: 'tool', tool_call_id: r.id, name: r.name, content: JSON.stringify(r.result) });
      }
      refreshFilter();
      continue;
    }

    // A final text round: flush what is left.
    if (!failure) yield* feedText(state, '', true);
    finished = true;
  }

  let method = 'agent';
  let suggestions = parseSuggestions(tail, { query: q });

  if (failure || !shown.trim()) {
    // Nothing reached the user: regenerate once with the problem fed back.
    const why = failure?.reason || 'empty';
    telemetry.recordGuardrail({ action: 'regenerate', reason: why, violations: failure?.violations || [], language: replyLanguage });
    const v = (failure?.violations || []).map((x) => x.raw || x.value).filter(Boolean).join(', ') || 'unverified';
    let regenerated = null;
    try {
      const res = await llmAdapter.complete({
        systemPrompt: SYSTEM_PROMPT,
        messages: [...messages, { role: 'user', content: why === 'language' ? REVISION.language(replyLanguage) : why === 'empty' ? REVISION.empty() : REVISION.unverified(v) }],
        tools,
        toolChoice: 'none',
        maxTokens: MAX_TOKENS,
        temperature: 0.2,
        timeoutMs: LLM_TIMEOUT_MS,
        signal: input.signal,
      });
      meta.usage = addUsage(meta.usage, res.usage);
      const { body: rawBody, tail: t2 } = splitFollowups(res.text);
      const body = plainEmphasis(rawBody);
      refreshFilter();
      const out = style.filterText(body, {
        contextText: filter.contextText,
        zoneNames: filter.zoneNames,
        lang: replyLanguage,
        closing: null,
        stripGreeting: true,
        maxProse: 6,
        maxList: 5,
        maxProseNumbers: 8,
        strictHinglish: true,
        onEvent: (e) => telemetry.recordGuardrail(e),
      });
      if (!out.aborted) regenerated = { text: out.text, suggestions: parseSuggestions(t2, { query: q }) };
    } catch {
      regenerated = null;
    }
    if (regenerated) {
      method = 'agent_regenerated';
      shown = regenerated.text;
      suggestions = regenerated.suggestions;
    } else if (ctx.proposals.length) {
      // An action is ready and only needs Confirm: say that, in their language, rather than
      // falling back to a search reply that has nothing to do with the request.
      method = 'agent_guardrail_fallback';
      shown = confirmLine(ctx.proposals[0], replyLanguage);
      suggestions = [];
    } else {
      // Last resort: the rule-based reply for this question.
      telemetry.recordGuardrail({ action: 'deterministic', reason: why, language: replyLanguage });
      const legacy = require('./assistant.service');
      const fallback = await legacy.ask({ ...legacyInput(input, appState), noLlm: true });
      method = 'agent_guardrail_fallback';
      shown = fallback.answer;
      suggestions = [];
    }
    if (!metaSent) {
      metaSent = true;
      yield metaEvent();
    }
    yield { type: 'token', text: shown };
  }

  if (!suggestions.length && method !== 'agent_guardrail_fallback') suggestions = defaultSuggestions(traces, replyLanguage, q);
  autoMapActions(ctx);
  const showDisclaimer = traces.length > 0 && !prep.memory.state.disclaimerShown;
  const nextMemory = nextMemoryFor(prep, ctx, traces, showDisclaimer);
  const guardrail = { severity: method === 'agent_guardrail_fallback' ? 'block' : filter.drops.length ? 'warn' : 'none', checked: { sentencesDropped: filter.drops.length } };

  telemetry.recordAgentTurn({ rounds: meta.rounds, forcedFinal });
  telemetry.recordTurn({
    method,
    model: meta.model,
    ttftMs: meta.ttftMs,
    totalMs: Date.now() - prep.startedAt,
    groundingMs: meta.toolMs,
    promptTokens: meta.usage?.prompt_tokens,
    completionTokens: meta.usage?.completion_tokens,
    cacheHit: false,
  });

  yield {
    type: 'final',
    payload: buildEnvelope({ prep, ctx, traces, answer: shown, method, meta, suggestions, guardrail, nextMemory, showDisclaimer }),
  };
}

/**
 * Lists the model fetched are pinned on the map without spending a model round on ui_action
 * (gpt-oss makes one tool call per request, and every request counts against the daily quota).
 */
function autoMapActions(ctx) {
  const has = (type) => ctx.uiActions.some((a) => a.type === type);
  const ids = ctx.compared?.length ? ctx.compared : (ctx.searchRows || []).map((z) => z.id);
  if (!ids.length || has('pin_matches') || has('open_compare') || has('show_on_map') || has('open_site_card')) return;
  const points = ids.map((id) => ctx.knownSite(id)).filter((s) => s && Number.isFinite(s.lat) && Number.isFinite(s.lng)).map((s) => ({ id: s.id, name: s.name, lat: s.lat, lng: s.lng }));
  if (points.length) ctx.uiActions.push({ type: 'pin_matches', ids: points.map((p) => p.id), points, auto: true });
}

function confirmLine(proposal, lang) {
  const label = String(proposal?.label || proposal?.type || '').trim();
  if (lang === 'hi') return `Confirm दबाइए, फिर मैं "${label}" कर दूँगा।`;
  if (lang === 'hinglish') return `Bas Confirm dabaiye, phir "${label}" ho jayega.`;
  return `Tap Confirm and I'll do this: "${label}".`;
}

/** Map agent input onto the legacy pipeline's fields (pin → lat/lng, viewport → viewLat/viewLng). */
function legacyInput(input, appState) {
  // The list on screen is what "#2" means, also for the rule-based reply.
  const shortlist = appState.lastShortlist || [];
  const session = shortlist.length
    ? { ...(input.session || {}), lastResults: shortlist.map((r) => ({ id: r.id, name: r.name, district: null, score: null, lat: null, lng: null })) }
    : input.session;
  return {
    ...input,
    session,
    lat: appState.pin?.lat ?? input.lat,
    lng: appState.pin?.lng ?? input.lng,
    viewLat: appState.viewport?.center?.lat ?? input.viewLat,
    viewLng: appState.viewport?.center?.lng ?? input.viewLng,
    sector: appState.filters?.purpose || input.sector,
    district: appState.filters?.district || input.district,
  };
}

/** Non-streaming agent turn: the final envelope. */
async function ask(input = {}) {
  let final = null;
  for await (const event of runAgent(input, { stream: false })) {
    if (event.type === 'final') final = event.payload;
  }
  return final;
}

module.exports = {
  isEnabled,
  runAgent,
  ask,
  legacyInput,
  buildMessages,
  splitFollowups,
  parseSuggestions,
  lastClosingLine,
  evidenceText,
  similarity,
  plainEmphasis,
  MAX_ROUNDS,
};
