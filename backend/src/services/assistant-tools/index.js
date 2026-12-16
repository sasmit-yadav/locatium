/**
 * Tool registry for the Ask LOCATIUM agent.
 *
 * Eight tools, OpenAI-style JSON-schema definitions + handlers. Descriptions are short and
 * concrete on purpose: a smaller model picks the right tool more reliably from eight crisp
 * descriptions than from twenty vague ones, and every schema token is paid on every request.
 *
 * Every call goes through runTool(): argument parse errors, unknown tools, timeouts and thrown
 * service errors all come back as `{error: {code, message}}` the model can read and react to.
 * Results are capped (~1.5 KB) and every call is logged to llm-telemetry.
 */

const telemetry = require('../llm/llm-telemetry');
const data = require('./data-tools');
const ui = require('./ui-tools');

const MAX_RESULT_CHARS = Number(process.env.ASSISTANT_TOOL_RESULT_MAX_CHARS) || 1500;
const DEFAULT_TIMEOUT_MS = Number(process.env.ASSISTANT_TOOL_TIMEOUT_MS) || 10000;

const PURPOSE = {
  type: 'string',
  description: 'What the land is for: industrial, warehouse, residential, commercial or agricultural.',
};
const SITE_ID = { type: 'string', description: 'Site id like "hsiidc_boundary:18", from a tool result or APP STATE.' };

const TOOL_DEFS = [
  {
    name: 'score_location',
    description: 'Score any map point: score /100, verdict, land price per sq yd, distances to highway/metro/rail/airport, zoning, risks, and official register checks (DTCP colony licence, regularised colonies, developer insolvency notices, groundwater block, earthquake zone, RERA link) with what public records cannot show. Use for the user\'s pin, "here", "this place".',
    parameters: {
      type: 'object',
      properties: { lat: { type: 'number' }, lng: { type: 'number' }, purpose: PURPOSE },
      required: ['lat', 'lng'],
    },
    timeoutMs: 12000,
    handler: data.scoreLocation,
  },
  {
    name: 'get_site_details',
    description: 'Facts about one known site (by id): risks (flood/low-lying land, environment, approvals), utilities, price, access, policy notes.',
    parameters: {
      type: 'object',
      properties: {
        site_id: SITE_ID,
        aspects: {
          type: 'array',
          items: { type: 'string', enum: ['risks', 'utilities', 'price', 'access', 'policy'] },
          description: 'Only what the user asked about. Default: risks, utilities, price, access.',
        },
      },
      required: ['site_id'],
    },
    handler: data.getSiteDetails,
  },
  {
    name: 'search_sites',
    description: 'Find and rank land sites. Also for "cheaper options": sort "price" and exclude_ids of sites already shown.',
    parameters: {
      type: 'object',
      properties: {
        purpose: PURPOSE,
        district: { type: 'string', description: 'Haryana district, e.g. Gurugram, Sonipat, Rewari.' },
        max_budget_inr: { type: 'number', description: 'Buyer budget in rupees (2 crore = 20000000). Results then say what plot size it buys.' },
        min_area_acres: { type: 'number' },
        risk: { type: 'string', enum: ['low', 'any'] },
        sort: { type: 'string', enum: ['score', 'price'] },
        exclude_ids: { type: 'array', items: { type: 'string' } },
        limit: { type: 'integer', description: '1-5, default 3.' },
      },
    },
    timeoutMs: 15000,
    handler: data.searchSites,
  },
  {
    name: 'compare_sites',
    description: 'Side-by-side on score, price, environment/flood, utilities, access for 2-4 site ids.',
    parameters: {
      type: 'object',
      properties: { site_ids: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4 } },
      required: ['site_ids'],
    },
    timeoutMs: 12000,
    handler: data.compareSites,
  },
  {
    name: 'cost_breakdown',
    description: 'All-in buying cost (land + stamp duty + registration + legal + brokerage) for a size, or what plot size a budget buys. Give site_id or lat/lng.',
    parameters: {
      type: 'object',
      properties: {
        site_id: SITE_ID,
        lat: { type: 'number' },
        lng: { type: 'number' },
        size_sq_yd: { type: 'number' },
        budget_inr: { type: 'number' },
      },
    },
    timeoutMs: 12000,
    handler: data.costBreakdown,
  },
  {
    name: 'explain_term',
    description: 'Plain meaning of a land/legal term (circle rate, CLU, stamp duty, EIA, jamabandi, HSIIDC, p50, …).',
    parameters: { type: 'object', properties: { term: { type: 'string' } }, required: ['term'] },
    handler: data.explainTerm,
  },
  {
    name: 'ui_action',
    description: 'Move the map or open a panel for the user. show_on_map / open_site_card: one site or lat/lng. pin_matches: mark several sites. open_compare: 2-4 ids. fit_bounds: frame sites.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['show_on_map', 'pin_matches', 'open_compare', 'open_site_card', 'fit_bounds'] },
        ids: { type: 'array', items: { type: 'string' } },
        lat: { type: 'number' },
        lng: { type: 'number' },
      },
      required: ['type'],
    },
    handler: ui.uiAction,
  },
  {
    name: 'propose_action',
    description: 'Offer a side effect as a Confirm button. It does NOT run it: the user must tap Confirm. payload: site_id for pdf_report/email_report/add_to_pipeline; purpose/district/budget_inr for save_search/create_alert.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['save_search', 'pdf_report', 'email_report', 'add_to_pipeline', 'create_alert'] },
        payload: { type: 'object' },
      },
      required: ['type'],
    },
    handler: ui.proposeAction,
  },
];

const BY_NAME = new Map(TOOL_DEFS.map((t) => [t.name, t]));

/** OpenAI-compatible `tools` array for the chat request. */
function toolSchemas(names) {
  return TOOL_DEFS.filter((t) => !names || names.includes(t.name)).map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`timed out after ${ms} ms`);
        err.code = 'TIMEOUT';
        reject(err);
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Shrink a result until it fits: long strings first, then trailing array items, deepest first.
 * Marks `truncated: true` so the model knows the list is not complete.
 */
function capResult(value, limit = MAX_RESULT_CHARS) {
  let max = limit;
  let out = value;
  const text = JSON.stringify(out);
  if (text.length <= max) return out;
  out = JSON.parse(text);
  const flag = ',"truncated":true'.length;
  max -= flag; // room for the flag added below
  const walk = (node, fn) => {
    if (Array.isArray(node)) node.forEach((v, i) => fn(node, i, v) || walk(v, fn));
    else if (node && typeof node === 'object') Object.entries(node).forEach(([k, v]) => fn(node, k, v) || walk(v, fn));
  };
  for (const limit of [100, 70, 45]) {
    walk(out, (parent, key, v) => {
      if (typeof v === 'string' && v.length > limit) parent[key] = `${v.slice(0, limit - 1)}…`;
    });
    if (JSON.stringify(out).length <= max) return { ...out, truncated: true };
  }
  for (let guard = 0; guard < 60 && JSON.stringify(out).length > max; guard += 1) {
    let longest = null;
    walk(out, (parent, key, v) => {
      if (Array.isArray(v) && v.length > 1 && (!longest || JSON.stringify(v).length > JSON.stringify(longest).length)) longest = v;
    });
    if (!longest) break;
    longest.pop();
  }
  if (JSON.stringify(out).length > max) return { error: { code: 'RESULT_TOO_LARGE', message: 'result too large; ask a narrower question' } };
  return { ...out, truncated: true };
}

/**
 * Execute one tool call. Never throws.
 * @param {{name: string, args: object|null, parseError?: string}} call
 * @param {object} ctx  per-turn tool context (createToolContext)
 * @returns {Promise<{name, args, ok, ms, result}>}
 */
async function runTool(call, ctx) {
  const started = Date.now();
  const name = call?.name;
  const tool = BY_NAME.get(name);
  let result;
  let ok = false;
  let errorText = null;
  if (!tool) {
    result = { error: { code: 'UNKNOWN_TOOL', message: `No tool named "${name}". Available: ${[...BY_NAME.keys()].join(', ')}` } };
  } else if (call.parseError || !call.args) {
    result = { error: { code: 'BAD_ARGS', message: call.parseError || 'arguments missing' } };
  } else {
    try {
      const raw = await withTimeout(Promise.resolve().then(() => tool.handler(call.args, ctx)), tool.timeoutMs || DEFAULT_TIMEOUT_MS);
      result = capResult(raw);
      ok = !(result && result.error) && result?.ok !== false;
    } catch (err) {
      errorText = err.message;
      const code = err.code === 'TIMEOUT' ? 'TIMEOUT' : err.code === 'BAD_ARGS' || err.status === 400 ? 'BAD_ARGS' : 'UNAVAILABLE';
      result = {
        error: {
          code,
          message: code === 'UNAVAILABLE' ? 'This data source is unavailable right now.' : String(err.message || 'failed').slice(0, 200),
        },
      };
    }
  }
  const ms = Date.now() - started;
  if (!ok && !errorText) errorText = result?.error?.message || result?.error || null;
  telemetry.recordTool({ name: name || 'unknown', args: call?.args || {}, ms, ok, error: errorText });
  return { id: call?.id, name, args: call?.args || null, ok, ms, result };
}

/**
 * Per-turn state the tools share: known sites (for ids → coordinates), queued UI actions,
 * proposals, and the last ranked results (so the reply can update lastShortlist).
 */
function createToolContext({ appState, authenticated = false, language = 'en' } = {}) {
  const sites = new Map();
  const ctx = {
    appState,
    authenticated: Boolean(authenticated),
    language,
    uiActions: [],
    proposals: [],
    searchRows: null,
    mapHighlights: [],
    scoredLocation: null,
    scoredPoint: null,
    compared: null,
    rememberSite(site) {
      if (!site?.id) return;
      const prev = sites.get(site.id) || {};
      const lat = Number.isFinite(Number(site.lat)) ? Number(site.lat) : prev.lat;
      const lng = Number.isFinite(Number(site.lng)) ? Number(site.lng) : prev.lng;
      sites.set(site.id, { ...prev, ...site, lat, lng });
    },
    knownSite(id) {
      return sites.get(id) || null;
    },
  };
  for (const r of appState?.lastShortlist || []) ctx.rememberSite({ id: r.id, name: r.name });
  if (appState?.selectedSite?.id) ctx.rememberSite({ id: appState.selectedSite.id, name: appState.selectedSite.name });
  return ctx;
}

module.exports = { TOOL_DEFS, toolSchemas, runTool, capResult, createToolContext, MAX_RESULT_CHARS };
