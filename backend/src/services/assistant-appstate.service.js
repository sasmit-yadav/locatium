/**
 * App state for Ask LOCATIUM: what the user is looking at when they type.
 *
 * The widget sends it with every message (pin, viewport, open site card, the last ranked list the
 * bot showed, active filters, UI language). The agent sees it as a short APP STATE block, which is
 * how "yahan", "this place", "#2" and "jaha maine pin lagayi" resolve to something real.
 *
 * It comes from the browser, so it is validated and clamped here and never trusted for auth:
 * coordinates must be numbers in range, ids must look like our zone ids, every string is
 * single-line and short (a site name is data in the prompt, not a place to smuggle instructions).
 */

const LANGS = new Set(['en', 'hi', 'hinglish', 'auto']);
const PURPOSES = new Set(['industrial', 'residential', 'commercial', 'warehouse', 'agricultural', 'institutional']);
const RISKS = new Set(['low', 'medium', 'high', 'any']);
const SITE_ID_RE = /^[a-z][a-z0-9_]{1,40}:\d{1,12}$/i;
const MAX_SHORTLIST = 10;

function num(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function cleanText(v, max = 80) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[<>{}`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
  return s || null;
}

function cleanId(v) {
  const s = cleanText(v, 60);
  return s && SITE_ID_RE.test(s) ? s : null;
}

function point(lat, lng) {
  const a = num(lat);
  const b = num(lng);
  if (a == null || b == null) return null;
  if (a < -90 || a > 90 || b < -180 || b > 180) return null;
  if (a === 0 && b === 0) return null; // an unset map, not a place
  return { lat: Math.round(a * 1e6) / 1e6, lng: Math.round(b * 1e6) / 1e6 };
}

function placedAt(v) {
  const n = num(v);
  if (n != null && n > 1e12 && n < 1e13) return Math.round(n);
  if (typeof v === 'string') {
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return null;
}

/**
 * Validate a raw appState object from the client.
 * @returns {{pin, viewport, selectedSite, lastShortlist, filters, uiLanguage}} always fully shaped
 */
function validateAppState(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};

  let pin = null;
  if (src.pin && typeof src.pin === 'object') {
    const p = point(src.pin.lat, src.pin.lng);
    if (p) pin = { ...p, placedAt: placedAt(src.pin.placedAt), label: cleanText(src.pin.label, 60) };
  }

  let viewport = null;
  if (src.viewport && typeof src.viewport === 'object') {
    const c = src.viewport.center || src.viewport;
    const center = point(c.lat, c.lng);
    const zoomRaw = num(src.viewport.zoom);
    const zoom = zoomRaw == null ? null : Math.max(0, Math.min(22, Math.round(zoomRaw * 10) / 10));
    let bbox = null;
    if (Array.isArray(src.viewport.bbox) && src.viewport.bbox.length === 4) {
      const [w, s, e, n] = src.viewport.bbox.map(num);
      if ([w, s, e, n].every((v) => v != null) && s >= -90 && n <= 90 && s < n && w >= -180 && e <= 180) {
        bbox = [w, s, e, n].map((v) => Math.round(v * 1e4) / 1e4);
      }
    }
    if (center) viewport = { center, zoom, bbox };
  }

  let selectedSite = null;
  if (src.selectedSite && typeof src.selectedSite === 'object') {
    const id = cleanId(src.selectedSite.id);
    const name = cleanText(src.selectedSite.name, 80);
    if (id || name) selectedSite = { id, name };
  }

  const lastShortlist = [];
  const seen = new Set();
  for (const row of Array.isArray(src.lastShortlist) ? src.lastShortlist.slice(0, MAX_SHORTLIST * 2) : []) {
    if (!row || typeof row !== 'object') continue;
    const id = cleanId(row.id);
    const name = cleanText(row.name, 80);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const rankRaw = num(row.rank);
    lastShortlist.push({ rank: rankRaw && rankRaw >= 1 && rankRaw <= 50 ? Math.round(rankRaw) : lastShortlist.length + 1, id, name });
    if (lastShortlist.length >= MAX_SHORTLIST) break;
  }
  lastShortlist.sort((a, b) => a.rank - b.rank);

  const f = src.filters && typeof src.filters === 'object' ? src.filters : {};
  const purpose = cleanText(f.purpose || f.sector, 20)?.toLowerCase() || null;
  const risk = cleanText(f.risk, 10)?.toLowerCase() || null;
  const budget = num(f.budgetInr);
  const filters = {
    purpose: purpose && PURPOSES.has(purpose) ? purpose : null,
    district: cleanText(f.district, 40),
    budgetInr: budget && budget > 0 && budget < 1e12 ? Math.round(budget) : null,
    risk: risk && RISKS.has(risk) ? risk : null,
  };

  const lang = cleanText(src.uiLanguage, 10)?.toLowerCase();
  return {
    pin,
    viewport,
    selectedSite,
    lastShortlist,
    filters,
    uiLanguage: lang && LANGS.has(lang) ? lang : 'auto',
  };
}

/**
 * Old clients send lat/lng, viewLat/viewLng and a session; build the same shape from those, and
 * fill gaps in a new client's appState from the session the server handed back last turn.
 */
function deriveAppState(input = {}, memory = {}) {
  const fromClient = input.appState && typeof input.appState === 'object' ? input.appState : null;
  const raw = fromClient ? { ...fromClient } : {};
  if (!fromClient) {
    if (input.lat != null && input.lng != null) raw.pin = { lat: input.lat, lng: input.lng };
    if (input.viewLat != null && input.viewLng != null) raw.viewport = { center: { lat: input.viewLat, lng: input.viewLng } };
    raw.filters = { purpose: input.sector, district: input.district };
    raw.uiLanguage = input.language || 'auto';
  }
  if (!Array.isArray(raw.lastShortlist) || !raw.lastShortlist.length) {
    raw.lastShortlist = (memory.lastResults || []).map((r, i) => ({ rank: i + 1, id: r.id, name: r.name }));
  }
  return validateAppState(raw);
}

function ago(ms, now) {
  if (!ms) return null;
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

/** The short APP STATE system block. Every number here may be quoted back to the user. */
function renderAppState(state, { now = Date.now() } = {}) {
  const s = state || validateAppState({});
  const lines = ['APP STATE (what the user sees right now; client-supplied):'];
  if (s.pin) {
    const when = ago(s.pin.placedAt, now);
    lines.push(`- pin: ${s.pin.lat}, ${s.pin.lng}${s.pin.label ? ` "${s.pin.label}"` : ''}${when ? ` (placed ${when})` : ''} ← "here" / "my pin" / "yahan" means this point: use score_location`);
  } else {
    lines.push('- pin: none');
  }
  lines.push(s.selectedSite ? `- open site card: ${s.selectedSite.name ? `"${s.selectedSite.name}"` : ''}${s.selectedSite.id ? ` id=${s.selectedSite.id}` : ''}` : '- open site card: none');
  if (s.viewport) {
    lines.push(`- map view centre: ${s.viewport.center.lat}, ${s.viewport.center.lng}${s.viewport.zoom != null ? ` zoom ${s.viewport.zoom}` : ''}`);
  }
  if (s.lastShortlist.length) {
    lines.push(`- last list shown: ${s.lastShortlist.map((r) => `#${r.rank} "${r.name}" id=${r.id}`).join('; ')}`);
  } else {
    lines.push('- last list shown: none');
  }
  const f = s.filters;
  const fl = [
    f.purpose ? `purpose ${f.purpose}` : null,
    f.district ? `district ${f.district}` : null,
    f.budgetInr ? `budget Rs ${f.budgetInr}` : null,
    f.risk ? `risk ${f.risk}` : null,
  ].filter(Boolean);
  if (fl.length) lines.push(`- active filters: ${fl.join(', ')}`);
  return lines.join('\n');
}

module.exports = { validateAppState, deriveAppState, renderAppState, SITE_ID_RE };
