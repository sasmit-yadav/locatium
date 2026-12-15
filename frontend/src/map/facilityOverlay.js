/**
 * Nearest-facility map overlay: buffer rings around the search point, a marker for every
 * facility found, and a small catchment ring around the facility the user picked.
 * One GeoJSON source; layers filter on `role`.
 */
import { colors } from '../design-system/tokens';

export const FACILITY_OVERLAY_SOURCE = 'nearest-facility-overlay';
export const FACILITY_MARKER_LAYER = 'nearest-facility-markers';
const RING_FILL_LAYER = 'nearest-facility-ring-fill';
const RING_LINE_LAYER = 'nearest-facility-ring-line';
const RING_LABEL_LAYER = 'nearest-facility-ring-label';
const FOCUS_RING_LAYER = 'nearest-facility-focus-ring';
const MARKER_LABEL_LAYER = 'nearest-facility-marker-label';
const FOCUS_LABEL_LAYER = 'nearest-facility-focus-label';
/** Facility names appear from this zoom; the focused facility is always named. */
const LABEL_MINZOOM = 12.5;
const CENTER_LAYER = 'nearest-facility-center';

const OVERLAY_LAYERS = [
  FOCUS_LABEL_LAYER,
  CENTER_LAYER,
  MARKER_LABEL_LAYER,
  FACILITY_MARKER_LAYER,
  FOCUS_RING_LAYER,
  RING_LABEL_LAYER,
  RING_LINE_LAYER,
  RING_FILL_LAYER,
];

/** Standard walk / cycle / short-drive bands, plus the search radius itself when it differs. */
const STANDARD_RINGS_KM = [1, 2, 5];
/** Catchment drawn around the facility the user focuses in the list. */
export const FOCUS_RING_KM = 1;

export function ringsForRadius(radiusKm) {
  const r = Number(radiusKm);
  if (!Number.isFinite(r) || r <= 0) return [];
  const rings = STANDARD_RINGS_KM.filter((km) => km < r);
  rings.push(+r.toFixed(2));
  return rings;
}

const EARTH_RADIUS_KM = 6371.0088;

/** Geodesic circle as a closed polygon ring (no turf dependency). */
export function circlePolygon([lng, lat], radiusKm, steps = 96) {
  const d = radiusKm / EARTH_RADIUS_KM;
  const lat1 = (lat * Math.PI) / 180;
  const lng1 = (lng * Math.PI) / 180;
  const ring = [];
  for (let i = 0; i <= steps; i += 1) {
    const bearing = ((i % steps) / steps) * 2 * Math.PI;
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(bearing));
    const lng2 =
      lng1 + Math.atan2(Math.sin(bearing) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
    ring.push([(lng2 * 180) / Math.PI, (lat2 * 180) / Math.PI]);
  }
  return ring;
}

/** Point due north of the centre on the ring: where its "2 km" label sits. */
function ringTop([lng, lat], radiusKm) {
  return [lng, lat + (radiusKm / EARTH_RADIUS_KM) * (180 / Math.PI)];
}

function kmLabel(km) {
  return `${Number.isInteger(km) ? km : km.toFixed(1)} km`;
}

/** Distance to a facility: metres under 1 km ("40 m"), else one decimal ("2.3 km"). */
function distanceLabel(km) {
  return km < 1 ? `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m` : `${km.toFixed(1)} km`;
}

/** Stable key for one facility across renders: table + id, or table + coordinates. */
export function facilityKey(f) {
  return `${f.tableId || f.type}:${f.id ?? (f.coordinates || []).join(',')}`;
}

export function buildFacilityOverlayGeoJson(overlay) {
  const features = [];
  if (!overlay?.center) return { type: 'FeatureCollection', features };
  const center = [overlay.center.lng, overlay.center.lat];
  const rings = overlay.rings || ringsForRadius(overlay.radiusKm);
  const outer = rings[rings.length - 1];

  // Largest first so smaller rings draw on top and the fills stack toward the centre.
  [...rings].reverse().forEach((km) => {
    features.push({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [circlePolygon(center, km)] },
      properties: { role: 'ring', km, outer: km === outer },
    });
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: ringTop(center, km) },
      properties: { role: 'ringLabel', label: kmLabel(km) },
    });
  });

  for (const f of overlay.facilities || []) {
    if (!Array.isArray(f.coordinates) || f.coordinates.length < 2) continue;
    const key = facilityKey(f);
    const focused = key === overlay.focusedKey;
    if (focused) {
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [circlePolygon(f.coordinates, FOCUS_RING_KM, 64)] },
        properties: { role: 'focusRing', color: f.color },
      });
    }
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: f.coordinates.slice(0, 2) },
      properties: {
        role: 'facility',
        key,
        color: f.color || colors.accent.default,
        focused,
        label: `${f.name}\n${distanceLabel(Number(f.distanceKm) || 0)}`,
      },
    });
  }

  features.push({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: center },
    properties: { role: 'center' },
  });

  return { type: 'FeatureCollection', features };
}

export function clearFacilityOverlay(map) {
  for (const id of OVERLAY_LAYERS) {
    if (map.getLayer(id)) map.removeLayer(id);
  }
  if (map.getSource(FACILITY_OVERLAY_SOURCE)) map.removeSource(FACILITY_OVERLAY_SOURCE);
}

const roleIs = (role) => ['==', ['get', 'role'], role];

export function renderFacilityOverlay(map, overlay) {
  const geojson = buildFacilityOverlayGeoJson(overlay);
  if (!geojson.features.length) {
    clearFacilityOverlay(map);
    return;
  }
  const source = map.getSource(FACILITY_OVERLAY_SOURCE);
  if (source) source.setData(geojson);
  else map.addSource(FACILITY_OVERLAY_SOURCE, { type: 'geojson', data: geojson });

  const accent = colors.accent.default;
  const add = (layer) => {
    if (!map.getLayer(layer.id)) map.addLayer(layer);
  };

  add({
    id: RING_FILL_LAYER,
    type: 'fill',
    source: FACILITY_OVERLAY_SOURCE,
    filter: roleIs('ring'),
    paint: { 'fill-color': accent, 'fill-opacity': 0.05 },
  });
  add({
    id: RING_LINE_LAYER,
    type: 'line',
    source: FACILITY_OVERLAY_SOURCE,
    filter: roleIs('ring'),
    paint: {
      'line-color': accent,
      'line-width': ['case', ['get', 'outer'], 2, 1.4],
      'line-opacity': 0.85,
      'line-dasharray': [3, 2],
    },
  });
  add({
    id: FOCUS_RING_LAYER,
    type: 'line',
    source: FACILITY_OVERLAY_SOURCE,
    filter: roleIs('focusRing'),
    paint: { 'line-color': ['get', 'color'], 'line-width': 1.6, 'line-dasharray': [1, 1.5] },
  });
  add({
    id: RING_LABEL_LAYER,
    type: 'symbol',
    source: FACILITY_OVERLAY_SOURCE,
    filter: roleIs('ringLabel'),
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Noto Sans Bold'],
      'text-size': 11,
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': accent, 'text-halo-color': '#FFFFFF', 'text-halo-width': 2 },
  });
  add({
    id: FACILITY_MARKER_LAYER,
    type: 'circle',
    source: FACILITY_OVERLAY_SOURCE,
    filter: roleIs('facility'),
    paint: {
      'circle-color': ['get', 'color'],
      // `zoom` must be the top-level input, so the focused size is chosen inside each stop.
      'circle-radius': [
        'interpolate',
        ['linear'],
        ['zoom'],
        9,
        ['case', ['get', 'focused'], 8, 4],
        14,
        ['case', ['get', 'focused'], 10, 6.5],
      ],
      'circle-stroke-width': ['case', ['get', 'focused'], 3, 1.5],
      'circle-stroke-color': '#FFFFFF',
    },
  });
  const labelLayout = {
    'text-field': ['get', 'label'],
    'text-font': ['Noto Sans Bold'],
    'text-offset': [0, 0.9],
    'text-anchor': 'top',
    'text-max-width': 12,
  };
  const labelPaint = {
    'text-color': colors.text.primary,
    'text-halo-color': '#FFFFFF',
    'text-halo-width': 1.6,
  };
  add({
    id: MARKER_LABEL_LAYER,
    type: 'symbol',
    source: FACILITY_OVERLAY_SOURCE,
    minzoom: LABEL_MINZOOM,
    filter: ['all', roleIs('facility'), ['!', ['get', 'focused']]],
    layout: { ...labelLayout, 'text-size': 10.5 },
    paint: labelPaint,
  });
  add({
    id: CENTER_LAYER,
    type: 'circle',
    source: FACILITY_OVERLAY_SOURCE,
    filter: roleIs('center'),
    paint: {
      'circle-color': accent,
      'circle-radius': 7,
      'circle-stroke-width': 3,
      'circle-stroke-color': '#FFFFFF',
    },
  });
  add({
    id: FOCUS_LABEL_LAYER,
    type: 'symbol',
    source: FACILITY_OVERLAY_SOURCE,
    filter: ['all', roleIs('facility'), ['get', 'focused']],
    layout: { ...labelLayout, 'text-size': 12, 'text-allow-overlap': true },
    paint: labelPaint,
  });
}
