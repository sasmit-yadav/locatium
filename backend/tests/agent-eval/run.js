#!/usr/bin/env node
/**
 * Ask LOCATIUM agent eval — runs the scripted multi-turn cases in cases.json against the real
 * Groq model and prints a scorecard.
 *
 *   npm run eval:agent                          all cases, LLM_MODEL from .env, fixture data
 *   npm run eval:agent -- --model openai/gpt-oss-20b
 *   npm run eval:agent -- --only compare-1-2,woh-price
 *   npm run eval:agent -- --resume              skip cases already in the results file
 *   npm run eval:agent -- --rerun-failed        run only the cases that failed last time
 *   npm run eval:agent -- --live-data           tools hit the real DB instead of fixtures
 *   npm run eval:agent -- --probe               print the model's remaining daily requests, then exit
 *   npm run eval:agent -- --rescore             re-run the checks on saved answers (no model calls)
 *
 * Free-tier aware: turns are paced under the model's tokens-per-minute limit (--tpm, default 7000),
 * a per-minute 429 waits and retries, and a daily-quota 429 stops the run and prints a partial
 * scorecard (re-run with --resume tomorrow). No cascade to other models: the score is one model's.
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });

const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, dflt = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : dflt;
};

if (opt('model')) process.env.LLM_MODEL = opt('model');
process.env.LLM_FALLBACK_MODELS = ','; // one model per scorecard
process.env.ASSISTANT_AGENT_ENABLED = 'true';

const llmAdapter = require('../../src/services/llm/llm-adapter');
const agent = require('../../src/services/assistant-agent.service');
const memoryService = require('../../src/services/assistant-memory.service');
const { deriveAppState } = require('../../src/services/assistant-appstate.service');
const { setBackend } = require('../../src/services/assistant-tools/backend');
const { fixtureBackend } = require('./fixtures');
const { runChecks } = require('./checks');

const style = require('../../src/services/assistant-style.service');

/* Diagnostics: what the model drafted and what the guardrail dropped, per turn (results file only). */
let turnLog = null;
const origAccept = style.ReplyFilter.prototype.accept;
style.ReplyFilter.prototype.accept = function accept(unit) {
  const r = origAccept.call(this, unit);
  if (turnLog && r.action !== 'emit') turnLog.drops.push({ action: r.action, reason: r.reason, text: String(unit.text || '').slice(0, 200), violations: (r.violations || []).map((v) => v.raw || v.value) });
  return r;
};
const origStream = llmAdapter.streamChat;
llmAdapter.streamChat = async function* streamChat(req) {
  let text = '';
  for await (const chunk of origStream.call(llmAdapter, req)) {
    if (chunk.type === 'token') text += chunk.text;
    yield chunk;
  }
  if (turnLog && text) turnLog.drafts.push(text.slice(0, 1500));
};
const origComplete = llmAdapter.complete;
llmAdapter.complete = async function complete(req) {
  const res = await origComplete.call(llmAdapter, req);
  if (turnLog && res?.text) turnLog.drafts.push(`[regenerated] ${res.text.slice(0, 1500)}`);
  return res;
};

const MODEL = process.env.LLM_MODEL || 'openai/gpt-oss-120b';
const TPM_BUDGET = Number(opt('tpm', 7000));
const TURN_ESTIMATE = 4500;
const RESULTS_DIR = path.join(__dirname, 'results');
const RESULTS_FILE = path.join(RESULTS_DIR, `${MODEL.replace(/[^a-z0-9.-]+/gi, '_')}.json`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const C = process.stdout.isTTY ? { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', d: '\x1b[2m', b: '\x1b[1m', x: '\x1b[0m' } : { g: '', r: '', y: '', d: '', b: '', x: '' };

/* ---------------- pacing ---------------- */

const window = []; // [{at, tokens}]
async function pace() {
  for (;;) {
    const now = Date.now();
    while (window.length && now - window[0].at > 60_000) window.shift();
    const used = window.reduce((n, w) => n + w.tokens, 0);
    if (used + TURN_ESTIMATE <= TPM_BUDGET || !window.length) return;
    const wait = 60_000 - (now - window[0].at) + 250;
    process.stdout.write(`${C.d}  … pacing ${Math.ceil(wait / 1000)}s (≈${used} tokens in the last minute)${C.x}\n`);
    await sleep(wait);
  }
}

/* ---------------- case loading ---------------- */

function loadCases() {
  const file = JSON.parse(fs.readFileSync(path.join(__dirname, 'cases.json'), 'utf8'));
  const ref = (v, table) => (typeof v === 'string' && v.startsWith('@') ? JSON.parse(JSON.stringify(table[v.slice(1)])) : v);
  return file.cases.map((c) => {
    const appState = { ...(c.appState || {}) };
    if (appState.lastShortlist) appState.lastShortlist = ref(appState.lastShortlist, file.shortlists);
    return { ...c, appState, history: ref(c.history, file.histories) || [] };
  });
}

/* ---------------- one turn ---------------- */

async function runTurn({ query, appState, history, session, authenticated, language }) {
  const input = { query, appState, history, session, authenticated: Boolean(authenticated), ...(language ? { language } : {}) };
  const traces = [];
  turnLog = { drafts: [], drops: [] };
  let streamed = '';
  let final = null;
  const started = Date.now();
  for await (const ev of agent.runAgent(input, { stream: true, onTrace: (r) => traces.push(r) })) {
    if (ev.type === 'token') streamed += ev.text;
    else if (ev.type === 'final') final = ev.payload;
  }
  const derived = deriveAppState(input, memoryService.normalizeMemory(session || {}));
  return {
    final,
    streamed,
    traces,
    appStateDerived: derived,
    evidence: agent.evidenceText({ traces, appState: derived, q: query }),
    log: turnLog,
    ms: Date.now() - started,
  };
}

function isDailyQuota(err) {
  return err?.code === 'LLM_QUOTA_EXHAUSTED' || /per day|RPD|TPD/i.test(String(err?.message || ''));
}
function retryAfterMs(err) {
  const m = String(err?.message || '').match(/try again in ([\d.]+)(ms|s|m)/i);
  if (!m) return 30_000;
  const n = Number(m[1]);
  return Math.ceil(m[2] === 'ms' ? n : m[2] === 'm' ? n * 60_000 : n * 1000) + 500;
}

async function runCase(c) {
  const appState = JSON.parse(JSON.stringify(c.appState || {}));
  const history = JSON.parse(JSON.stringify(c.history || []));
  let session = {};
  let prevAnswer = history.filter((h) => h.role === 'assistant').pop()?.content || null;
  const turns = [];
  for (const turn of c.turns) {
    let out = null;
    for (let attempt = 1; attempt <= 4 && !out; attempt += 1) {
      await pace();
      try {
        out = await runTurn({ query: turn.user, appState, history, session, authenticated: c.authenticated, language: c.input?.language });
      } catch (err) {
        if (isDailyQuota(err)) throw Object.assign(new Error(`daily quota exhausted for ${MODEL}`), { quota: true });
        if (err?.status === 429 || /429|rate limit/i.test(err?.message)) {
          const wait = retryAfterMs(err);
          process.stdout.write(`${C.y}  429 — waiting ${Math.ceil(wait / 1000)}s${C.x}\n`);
          window.push({ at: Date.now(), tokens: TPM_BUDGET });
          await sleep(wait);
          continue;
        }
        out = { error: err.message || String(err) };
      }
    }
    if (!out) out = { error: 'gave up after repeated 429s' };

    if (out.error) {
      turns.push({ user: turn.user, error: out.error, checks: [{ name: 'ran', pass: false, detail: out.error }] });
      break;
    }
    const tokens = out.final?.usage?.total_tokens || TURN_ESTIMATE;
    window.push({ at: Date.now(), tokens });
    const t = {
      answer: out.final?.answer || '',
      final: out.final || {},
      traces: out.traces,
      evidence: out.evidence,
      appState: out.appStateDerived,
      prevAnswer,
      query: turn.user,
    };
    const checks = runChecks(t, turn.expect || {});
    checks.push({ name: 'streamEqualsFinal', pass: out.streamed === t.answer, detail: out.streamed === t.answer ? '' : 'streamed text differs from final.answer' });
    if (/quota/i.test(String(t.final.method || '')) || t.final.method === 'rule_based_quota') {
      throw Object.assign(new Error(`daily quota exhausted for ${MODEL}`), { quota: true });
    }
    turns.push({
      user: turn.user,
      answer: t.answer,
      // Kept so --rescore can re-run every check without calling the model again.
      evidence: t.evidence,
      traceResults: out.traces.map((x) => ({ name: x.name, args: x.args, ok: x.ok, result: x.result })),
      appStateUsed: t.appState,
      prevAnswer,
      suggestions: t.final.suggestions || [],
      method: t.final.method,
      model: t.final.model,
      tools: out.traces.map((x) => ({ name: x.name, args: x.args, ok: x.ok })),
      uiActions: (t.final.uiActions || []).map((a) => ({ type: a.type, ids: a.ids, auto: Boolean(a.auto) })),
      proposals: (t.final.actionProposals || []).map((p) => p.type),
      rounds: t.final.grounding?.rounds,
      tokens,
      ms: out.ms,
      drafts: out.log?.drafts || [],
      drops: out.log?.drops || [],
      checks,
    });

    // Carry the conversation forward exactly as the widget would.
    history.push({ role: 'user', content: turn.user }, { role: 'assistant', content: t.answer });
    session = t.final.session || session;
    if (Array.isArray(t.final.shortlist) && t.final.shortlist.length) {
      appState.lastShortlist = t.final.shortlist.map((r) => ({ rank: r.rank, id: r.id, name: r.name }));
    }
    prevAnswer = t.answer;
  }
  const pass = turns.length === c.turns.length && turns.every((t) => t.checks.every((k) => k.pass));
  return { id: c.id, title: c.title, pass, turns };
}

/* ---------------- scorecard ---------------- */

function scorecard(results, total) {
  const rows = Object.values(results);
  const casePass = rows.filter((r) => r.pass).length;
  const checks = rows.flatMap((r) => r.turns.flatMap((t) => t.checks));
  const checkPass = checks.filter((k) => k.pass).length;
  const byName = {};
  for (const k of checks) {
    byName[k.name] = byName[k.name] || { pass: 0, total: 0 };
    byName[k.name].total += 1;
    if (k.pass) byName[k.name].pass += 1;
  }
  const turns = rows.flatMap((r) => r.turns).filter((t) => !t.error);
  const avg = (f) => (turns.length ? Math.round(turns.reduce((n, t) => n + (f(t) || 0), 0) / turns.length) : 0);
  const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) : '0.0');

  console.log(`\n${C.b}Ask LOCATIUM agent eval — ${MODEL}${C.x}`);
  console.log(`${'─'.repeat(64)}`);
  for (const r of rows) {
    console.log(`${r.pass ? `${C.g}PASS` : `${C.r}FAIL`}${C.x}  ${r.id}`);
    if (!r.pass) {
      for (const t of r.turns) {
        for (const k of t.checks.filter((x) => !x.pass)) console.log(`${C.d}      [${t.user.slice(0, 40)}] ${k.name}: ${k.detail}${C.x}`);
      }
    }
  }
  console.log(`${'─'.repeat(64)}`);
  console.log('Per check:');
  for (const [name, v] of Object.entries(byName).sort((a, b) => a[1].pass / a[1].total - b[1].pass / b[1].total)) {
    console.log(`  ${name.padEnd(20)} ${String(v.pass).padStart(3)}/${String(v.total).padEnd(3)} ${pct(v.pass, v.total).padStart(5)}%`);
  }
  console.log(`${'─'.repeat(64)}`);
  console.log(`${C.b}Cases:  ${casePass}/${rows.length} passed (${pct(casePass, rows.length)}%)${rows.length < total ? `  — ${total - rows.length} not run` : ''}${C.x}`);
  console.log(`${C.b}Checks: ${checkPass}/${checks.length} passed (${pct(checkPass, checks.length)}%)${C.x}`);
  console.log(`Per turn: ~${avg((t) => t.tokens)} tokens, ~${(avg((t) => t.rounds) || 0)} model rounds, ~${avg((t) => t.ms)} ms`);
  console.log(`Results: ${path.relative(process.cwd(), RESULTS_FILE)}\n`);
}

/* ---------------- main ---------------- */

async function probe() {
  const cfg = llmAdapter.getConfig ? llmAdapter.getConfig() : { baseUrl: process.env.LLM_BASE_URL || 'https://api.groq.com/openai/v1', apiKey: process.env.LLM_API_KEY || process.env.GROQ_API_KEY };
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 }),
  });
  const h = (k) => res.headers.get(k);
  console.log(`${MODEL}: HTTP ${res.status}; requests left today ${h('x-ratelimit-remaining-requests')}/${h('x-ratelimit-limit-requests')}, tokens/min left ${h('x-ratelimit-remaining-tokens')}/${h('x-ratelimit-limit-tokens')}, resets in ${h('x-ratelimit-reset-requests')}`);
}

/**
 * Re-run the checks on saved answers (after a check is fixed), without calling the model.
 * Turns saved before evidence was stored keep their old grounding results.
 */
function rescore(results) {
  const byId = Object.fromEntries(loadCases().map((c) => [c.id, c]));
  for (const r of Object.values(results)) {
    const c = byId[r.id];
    if (!c) continue;
    let prev = (c.history || []).filter((h) => h.role === 'assistant').pop()?.content || null;
    r.turns.forEach((t, i) => {
      if (t.error) return;
      const expect = c.turns[i]?.expect || {};
      const final = {
        answer: t.answer,
        method: t.method,
        suggestions: t.suggestions || [],
        uiActions: t.uiActions || [],
        actionProposals: (t.proposals || []).map((type) => ({ type })),
      };
      const traces = t.traceResults || (t.tools || []).map((x) => ({ ...x, result: null }));
      const turn = { answer: t.answer, final, traces, evidence: t.evidence || '', appState: t.appStateUsed || { lastShortlist: c.appState?.lastShortlist || [] }, prevAnswer: t.prevAnswer ?? prev, query: t.user };
      const old = Object.fromEntries((t.checks || []).map((k) => [k.name, k]));
      const fresh = runChecks(turn, expect);
      t.checks = fresh.map((k) => (!t.evidence && ['noInventedNumbers', 'noUnknownSites'].includes(k.name) && old[k.name] ? old[k.name] : k));
      if (old.streamEqualsFinal) t.checks.push(old.streamEqualsFinal);
      prev = t.answer;
    });
    r.pass = r.turns.length === c.turns.length && r.turns.every((t) => t.checks.every((k) => k.pass));
  }
  return results;
}

async function main() {
  if (!llmAdapter.isEnabled()) {
    console.error('LLM is not configured (set GROQ_API_KEY / LLM_API_KEY in backend/.env).');
    process.exit(2);
  }
  if (flag('probe')) return probe();
  if (flag('rescore')) {
    const saved = JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf8'));
    const results = rescore(saved.results || {});
    fs.writeFileSync(RESULTS_FILE, JSON.stringify({ ...saved, rescoredAt: new Date().toISOString(), results }, null, 2));
    scorecard(results, loadCases().length);
    return;
  }
  if (!flag('live-data')) setBackend(fixtureBackend);

  let cases = loadCases();
  const total = cases.length;
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const previous = fs.existsSync(RESULTS_FILE) ? JSON.parse(fs.readFileSync(RESULTS_FILE, 'utf8')).results || {} : {};
  const results = flag('resume') || flag('rerun-failed') ? { ...previous } : {};

  if (opt('only')) {
    const ids = opt('only').split(',');
    cases = cases.filter((c) => ids.includes(c.id));
  }
  if (flag('rerun-failed')) cases = cases.filter((c) => !previous[c.id] || !previous[c.id].pass);
  else if (flag('resume')) cases = cases.filter((c) => !previous[c.id]);
  if (opt('limit')) cases = cases.slice(0, Number(opt('limit')));

  console.log(`${C.b}Running ${cases.length} case(s) on ${MODEL}${C.x} (${flag('live-data') ? 'live DB' : 'fixture data'}, ≤${TPM_BUDGET} tokens/min)\n`);
  const save = () => fs.writeFileSync(RESULTS_FILE, JSON.stringify({ model: MODEL, updatedAt: new Date().toISOString(), results }, null, 2));

  let stopped = null;
  for (const c of cases) {
    process.stdout.write(`${c.id} … `);
    try {
      const r = await runCase(c);
      results[c.id] = r;
      save();
      const failed = r.turns.flatMap((t) => t.checks.filter((k) => !k.pass).map((k) => k.name));
      console.log(r.pass ? `${C.g}pass${C.x}` : `${C.r}fail${C.x} ${C.d}(${failed.join(', ')})${C.x}`);
    } catch (err) {
      if (err.quota) {
        stopped = err.message;
        console.log(`${C.y}stopped: ${err.message}${C.x}`);
        break;
      }
      throw err;
    }
  }
  if (stopped) console.log(`${C.y}Partial run — continue later with: npm run eval:agent -- --resume${opt('model') ? ` --model ${MODEL}` : ''}${C.x}`);
  scorecard(results, total);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
