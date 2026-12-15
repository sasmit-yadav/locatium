/**
 * UI tools: the model asks, the browser acts.
 *
 * `ui_action` queues a read-only map/panel change (pan, highlight, open compare or a site card)
 * that the widget runs when the reply arrives. `propose_action` only *proposes* a side effect —
 * save, PDF, email, pipeline, alert — as a Confirm card, validated against the action catalog.
 * Nothing here persists or sends anything: execution happens in POST /api/assistant/action after
 * the user taps Confirm.
 */

const actions = require('../assistant-actions.service');
const { SITE_ID_RE } = require('../assistant-appstate.service');

const UI_TYPES = new Set(['show_on_map', 'pin_matches', 'open_compare', 'open_site_card', 'fit_bounds']);

/** Model-facing proposal names → catalog types + how payload maps to catalog params. */
const PROPOSALS = {
  save_search: {
    type: 'saveSearch',
    params: (p, ctx) => ({
      sector: p.purpose || ctx.appState?.filters?.purpose || undefined,
      district: p.district || ctx.appState?.filters?.district || undefined,
      budgetInr: Number(p.budget_inr) > 0 ? Math.round(Number(p.budget_inr)) : ctx.appState?.filters?.budgetInr || undefined,
      risk: p.risk || undefined,
    }),
  },
  create_alert: {
    type: 'createAlert',
    params: (p, ctx) => ({
      sector: p.purpose || ctx.appState?.filters?.purpose || undefined,
      district: p.district || ctx.appState?.filters?.district || undefined,
      budgetInr: Number(p.budget_inr) > 0 ? Math.round(Number(p.budget_inr)) : undefined,
    }),
  },
  pdf_report: { type: 'generateReport', needsSite: true, params: (p) => ({ zoneId: p.site_id }) },
  email_report: { type: 'emailReport', needsSite: true, params: (p) => ({ zoneId: p.site_id }) },
  add_to_pipeline: { type: 'addToPipeline', needsSite: true, params: (p) => ({ zoneId: p.site_id, stage: 'shortlisted' }) },
};

function stripUndefined(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== ''));
}

function uiAction(args, ctx) {
  const type = String(args.type || '');
  if (!UI_TYPES.has(type)) {
    return { ok: false, error: `type must be one of ${[...UI_TYPES].join(', ')}` };
  }
  const ids = [...new Set((Array.isArray(args.ids) ? args.ids : args.id ? [args.id] : []).map(String))].filter((id) => SITE_ID_RE.test(id)).slice(0, 6);
  const points = ids.map((id) => ctx.knownSite?.(id)).filter(Boolean).map((s) => ({ id: s.id, name: s.name, lat: s.lat, lng: s.lng }));
  const unknown = ids.filter((id) => !ctx.knownSite?.(id));
  let lat = Number(args.lat);
  let lng = Number(args.lng);
  const hasPoint = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  if (!hasPoint) {
    lat = undefined;
    lng = undefined;
  }
  if (!ids.length && !hasPoint) {
    return { ok: false, error: 'give ids (from a tool result or APP STATE) or lat/lng' };
  }
  if (type === 'open_compare' && ids.length < 2) return { ok: false, error: 'open_compare needs 2 to 4 ids' };
  const zoom = Number(args.zoom) >= 3 && Number(args.zoom) <= 18 ? Math.round(Number(args.zoom)) : undefined;
  const action = stripUndefined({ type, ids: ids.length ? ids : undefined, points: points.length ? points : undefined, lat, lng, zoom });
  // One of each type per turn is enough; the last request wins.
  ctx.uiActions = (ctx.uiActions || []).filter((a) => a.type !== type);
  ctx.uiActions.push(action);
  return { ok: true, queued: type, ...(unknown.length ? { note: `no coordinates known yet for ${unknown.join(', ')}; the app will look them up` } : {}) };
}

function proposeAction(args, ctx) {
  const kind = String(args.type || '');
  const spec = PROPOSALS[kind];
  if (!spec) return { ok: false, error: `type must be one of ${Object.keys(PROPOSALS).join(', ')}` };
  const payload = args.payload && typeof args.payload === 'object' ? args.payload : {};
  if (spec.needsSite) {
    const id = String(payload.site_id || '');
    if (!SITE_ID_RE.test(id)) return { ok: false, error: 'payload.site_id must be a site id from a tool result or APP STATE' };
  }
  const params = stripUndefined(spec.params(payload, ctx));
  const verdict = actions.validateAction({ type: spec.type, params });
  if (!verdict.ok) return { ok: false, error: verdict.error };
  if (verdict.spec.requiresAuth && !ctx.authenticated) {
    return { ok: false, error: 'needs_sign_in', message: 'The user must sign in before this can be saved or emailed.' };
  }
  const site = params.zoneId ? ctx.knownSite?.(params.zoneId) : null;
  const entry = {
    ...actions.describe(spec.type),
    type: spec.type,
    params,
    ...(site?.name ? { label: `${actions.describe(spec.type).label}: ${site.name}` } : {}),
  };
  ctx.proposals = (ctx.proposals || []).filter((p) => p.type !== spec.type);
  ctx.proposals.push(entry);
  return {
    ok: true,
    proposed: kind,
    status: 'waiting_for_user_confirm',
    confirm_text: entry.confirm,
    note: 'Nothing has happened yet. Tell the user to tap Confirm.',
  };
}

module.exports = { uiAction, proposeAction, UI_TYPES, PROPOSALS };
