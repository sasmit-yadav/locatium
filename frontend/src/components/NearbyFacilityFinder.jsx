/* Opening, closing and a moved pin intentionally reset the transient search state. */
/* eslint-disable react-hooks/set-state-in-effect */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Hospital, LocateFixed, MapPin, Navigation, TrainFront, Zap } from 'lucide-react';
import { Panel } from './ui/Panel';
import { Slider } from './ui/Slider';
import { getMapsApiOrigin } from '../config/api';
import { TABLE_LABEL_BY_ID, buildAllLegendEntries } from '../config/layer-legend';
import { useT } from '../i18n';
import { useDashboardStore } from '../stores/useDashboardStore';
import { FOCUS_RING_KM, circlePolygon, facilityKey, ringsForRadius } from '../map/facilityOverlay';

const FACILITY_TYPES = [
  { id: 'social-infrastructure', labelKey: 'facility.typeSocial', icon: Hospital },
  { id: 'transportation', labelKey: 'facility.typeTransport', icon: TrainFront },
  { id: 'utilities', labelKey: 'facility.typeUtilities', icon: Zap },
  { id: 'all', labelKey: 'facility.typeAll', icon: MapPin },
];

/** Rows shown per type before "show all"; the map always shows every one returned. */
const ROWS_PER_GROUP = 5;

/** Source rows with no real name ("N.A.", "-") are listed by their type instead. */
const PLACEHOLDER_NAME = /^(n\.?\s?a\.?|null|none|-+|—|#n\/a)?$/i;

const TABLE_COLORS = Object.fromEntries(buildAllLegendEntries().map((e) => [e.tableId, e.color]));

function tableLabel(tableId) {
  return (TABLE_LABEL_BY_ID[tableId] || tableId.replace(/_/g, ' ')).replace(/\s*\(.*\)$/, '');
}

/** "40 m" under 1 km, else "2.35 km" — "0.00 km" reads as an error. */
function formatDistance(t, km) {
  const n = Number(km);
  if (!Number.isFinite(n)) return '—';
  if (n < 1) return t('facility.awayM', { m: Math.max(10, Math.round((n * 1000) / 10) * 10) });
  return t('facility.away', { km: n < 10 ? n.toFixed(2) : n.toFixed(1) });
}

function normalizeFacility(raw, tableId) {
  const coordinates =
    raw.geometry?.type === 'Point'
      ? raw.geometry.coordinates
      : Array.isArray(raw.coordinates) && typeof raw.coordinates[0] === 'number'
        ? raw.coordinates
        : null;
  const table = raw.tableId || tableId;
  return {
    id: raw.id,
    tableId: table,
    name: raw.name && !PLACEHOLDER_NAME.test(raw.name.trim()) ? raw.name : tableLabel(table),
    distanceKm: Number(raw.distanceKm),
    coordinates,
    color: TABLE_COLORS[table] || '#2563eb',
  };
}

/** Frame the search radius so every ring and marker is in view. */
function radiusBounds(center, radiusKm) {
  const ring = circlePolygon([center.lng, center.lat], radiusKm, 32);
  const lngs = ring.map((p) => p[0]);
  const lats = ring.map((p) => p[1]);
  return [
    [Math.min(...lngs), Math.min(...lats)],
    [Math.max(...lngs), Math.max(...lats)],
  ];
}

/**
 * Side panel (bottom sheet on phones): every facility of each type within the radius,
 * nearest first, drawn on the map with 1 / 2 / 5 km buffer rings around the search point.
 * Searches from the user's pin when there is one, else from the map centre at open time.
 */
export function NearbyFacilityFinder({ open, onClose, currentView, pin }) {
  const t = useT();
  const setFacilityOverlay = useDashboardStore((s) => s.setFacilityOverlay);
  const focusedKey = useDashboardStore((s) => s.facilityOverlay?.focusedKey || null);
  const panTo = useDashboardStore((s) => s.panTo);

  const [selectedType, setSelectedType] = useState('social-infrastructure');
  const [maxDistance, setMaxDistance] = useState(5);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [expanded, setExpanded] = useState({});
  const [sheetCollapsed, setSheetCollapsed] = useState(false);
  /** Map centre captured on open, so panning does not move the search point. */
  const [centerAnchor, setCenterAnchor] = useState(null);
  const listRef = useRef(null);
  const requestRef = useRef(0);
  const viewRef = useRef(currentView);

  useEffect(() => {
    viewRef.current = currentView;
  }, [currentView]);

  const pinLng = pin?.lng;
  const pinLat = pin?.lat;
  const hasPin = Number.isFinite(pinLng) && Number.isFinite(pinLat);
  const origin = useMemo(
    () => (hasPin ? { lng: pinLng, lat: pinLat } : centerAnchor),
    [hasPin, pinLng, pinLat, centerAnchor]
  );

  useEffect(() => {
    if (open) {
      const v = viewRef.current;
      setCenterAnchor({ lng: v?.lng ?? 76.98, lat: v?.lat ?? 28.48 });
      setSheetCollapsed(false);
      return;
    }
    requestRef.current += 1;
    setResult(null);
    setError(null);
    setLoading(false);
    setExpanded({});
    setFacilityOverlay(null);
  }, [open, setFacilityOverlay]);

  const runSearch = useCallback(
    async (from, type, radiusKm) => {
      const requestId = ++requestRef.current;
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(`${getMapsApiOrigin()}/api/features/nearest-facility`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            lat: from.lat,
            lng: from.lng,
            facility_type: type === 'all' ? null : type,
            max_distance_km: radiusKm,
            per_type: 25,
          }),
        });
        const data = await response.json().catch(() => ({}));
        if (requestId !== requestRef.current) return;
        if (!response.ok) throw new Error(data.message || data.error || t('facility.failed'));

        const groups = (data.groups || []).map((g) => ({
          tableId: g.tableId,
          count: g.count,
          totalInRange: g.totalInRange,
          facilities: (g.facilities || []).map((f) => normalizeFacility(f, g.tableId)),
        }));
        const onMap = (data.facilities || []).map((f) => normalizeFacility(f, f.tableId));
        const radius = Number(data.radiusKm) || radiusKm;
        setResult({
          center: from,
          radiusKm: radius,
          groups,
          count: data.count ?? onMap.length,
          totalInRange: data.totalInRange ?? onMap.length,
        });
        setExpanded({});
        setFacilityOverlay({
          center: from,
          radiusKm: radius,
          rings: ringsForRadius(radius),
          facilities: onMap,
          focusedKey: null,
        });
        panTo({ bounds: radiusBounds(from, radius) });
      } catch (err) {
        if (requestId !== requestRef.current) return;
        setResult(null);
        setFacilityOverlay(null);
        setError(err?.message || t('facility.failed'));
      } finally {
        if (requestId === requestRef.current) setLoading(false);
      }
    },
    [panTo, setFacilityOverlay, t]
  );

  // Search on open and whenever the pin, type or radius changes (debounced for the slider).
  useEffect(() => {
    if (!open || !origin) return undefined;
    const timer = setTimeout(() => runSearch(origin, selectedType, maxDistance), 300);
    return () => clearTimeout(timer);
  }, [open, origin, selectedType, maxDistance, runSearch]);

  // A marker clicked on the map: open its group and bring its row into view.
  useEffect(() => {
    if (!focusedKey || !result) return;
    const group = result.groups.find((g) => g.facilities.some((f) => facilityKey(f) === focusedKey));
    if (group) setExpanded((prev) => ({ ...prev, [group.tableId]: true }));
    setSheetCollapsed(false);
    requestAnimationFrame(() => {
      const row = listRef.current?.querySelector(`[data-facility-key="${CSS.escape(focusedKey)}"]`);
      row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }, [focusedKey, result]);

  const focusFacility = (facility) => {
    const key = facilityKey(facility);
    const overlay = useDashboardStore.getState().facilityOverlay;
    if (overlay) setFacilityOverlay({ ...overlay, focusedKey: key });
    if (Array.isArray(facility.coordinates)) {
      const [lng, lat] = facility.coordinates;
      // Frame the facility with its catchment ring, leaving the user's pin where it is.
      panTo({ bounds: radiusBounds({ lng, lat }, FOCUS_RING_KM * 1.3) });
    }
  };

  const reanchorToMapCenter = () => {
    const v = viewRef.current;
    if (v?.lng != null && v?.lat != null) setCenterAnchor({ lng: v.lng, lat: v.lat });
  };

  if (!open) return null;

  const rings = result ? ringsForRadius(result.radiusKm) : ringsForRadius(maxDistance);
  const capped = result && result.totalInRange > result.count;

  return (
    <div
      className={`fixed inset-x-0 bottom-0 z-ds-toolbar md:inset-x-auto md:right-0 md:top-[52px] md:h-auto md:w-ds-panel ${
        sheetCollapsed ? 'h-auto' : 'h-[58dvh]'
      }`}
    >
      <Panel
        title={t('facility.title')}
        icon={Navigation}
        onClose={onClose}
        collapsible
        collapsed={sheetCollapsed}
        onCollapsedChange={setSheetCollapsed}
        anchor="point"
        className="h-full rounded-b-none rounded-t-ds-lg border-ds-border md:rounded-none md:border-l"
        style={{ width: '100%', maxHeight: 'none' }}
      >
        <div ref={listRef} className="space-y-ds-4 px-ds-4 py-ds-3">
          <div className="flex items-start justify-between gap-ds-2 rounded-ds-sm bg-ds-surface-sunken px-ds-3 py-ds-2">
            <div className="min-w-0">
              <p className="text-ds-caption uppercase tracking-wide text-ds-text-tertiary">{t('facility.searchFrom')}</p>
              <p className="font-mono text-ds-small text-ds-text-primary">
                {origin ? `${origin.lat.toFixed(5)}°, ${origin.lng.toFixed(5)}°` : '—'}
              </p>
              <p className="text-ds-caption text-ds-text-secondary">
                {hasPin ? t('facility.fromPin') : t('facility.fromCenter')}
              </p>
            </div>
            {!hasPin ? (
              <button
                type="button"
                onClick={reanchorToMapCenter}
                title={t('facility.useCenter')}
                aria-label={t('facility.useCenter')}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-ds-sm text-ds-text-secondary transition hover:bg-ds-surface-raised hover:text-ds-text-primary focus-visible:outline-none focus-visible:shadow-ds-focus"
              >
                <LocateFixed size={16} aria-hidden />
              </button>
            ) : null}
          </div>

          <fieldset>
            <legend className="mb-ds-2 text-ds-caption uppercase tracking-wide text-ds-text-tertiary">{t('facility.type')}</legend>
            <div className="flex flex-wrap gap-ds-1.5" role="radiogroup" aria-label={t('facility.type')}>
              {FACILITY_TYPES.map((type) => {
                const Icon = type.icon;
                const selected = selectedType === type.id;
                return (
                  <button
                    key={type.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setSelectedType(type.id)}
                    className={`flex h-8 items-center gap-ds-1.5 rounded-full border px-ds-2.5 text-ds-small transition focus-visible:outline-none focus-visible:shadow-ds-focus ${
                      selected
                        ? 'border-ds-accent bg-ds-accent-subtle text-ds-accent-text'
                        : 'border-ds-border text-ds-text-secondary hover:bg-ds-surface-sunken'
                    }`}
                  >
                    <Icon size={14} aria-hidden />
                    {t(type.labelKey)}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <Slider
            label={t('facility.radius', { km: maxDistance })}
            min={1}
            max={20}
            value={maxDistance}
            onChange={setMaxDistance}
          />

          <div className="flex flex-wrap items-center gap-ds-1.5 text-ds-caption text-ds-text-secondary">
            <span className="uppercase tracking-wide text-ds-text-tertiary">{t('facility.rings')}</span>
            {rings.map((km) => (
              <span key={km} className="rounded-full border border-dashed border-ds-accent px-ds-2 text-ds-accent-text">
                {km} km
              </span>
            ))}
          </div>

          <div aria-live="polite" className="text-ds-small text-ds-text-secondary">
            {loading ? t('facility.searching') : null}
            {!loading && result
              ? capped
                ? t('facility.summaryCapped', { count: result.count, total: result.totalInRange, km: result.radiusKm })
                : t('facility.summary', { count: result.count, km: result.radiusKm })
              : null}
          </div>

          {error ? (
            <div className="rounded-ds-sm border border-ds-danger/30 bg-ds-danger-subtle p-ds-3 text-ds-body text-ds-danger">
              {error}
            </div>
          ) : null}

          {result && !loading && result.groups.length === 0 ? (
            <p className="rounded-ds-sm bg-ds-surface-sunken p-ds-3 text-ds-body text-ds-text-secondary">
              {t('facility.none', { km: result.radiusKm })}
            </p>
          ) : null}

          {result?.groups.map((group) => {
            const isExpanded = Boolean(expanded[group.tableId]);
            const rows = isExpanded ? group.facilities : group.facilities.slice(0, ROWS_PER_GROUP);
            const color = group.facilities[0]?.color;
            return (
              <section key={group.tableId} aria-label={tableLabel(group.tableId)}>
                <header className="mb-ds-1.5 flex items-center gap-ds-2">
                  <span className="h-3 w-3 shrink-0 rounded-full ring-2 ring-white" style={{ backgroundColor: color }} aria-hidden />
                  <h3 className="min-w-0 flex-1 truncate text-ds-body-med text-ds-text-primary">{tableLabel(group.tableId)}</h3>
                  <span className="shrink-0 rounded-full bg-ds-surface-sunken px-ds-2 text-ds-caption text-ds-text-secondary">
                    {group.totalInRange}
                  </span>
                </header>
                <ol className="space-y-ds-1">
                  {rows.map((facility) => {
                    const key = facilityKey(facility);
                    const focused = key === focusedKey;
                    return (
                      <li key={key} data-facility-key={key}>
                        <div
                          className={`flex items-center gap-ds-2 rounded-ds-sm border px-ds-2 py-ds-1.5 ${
                            focused ? 'border-ds-accent bg-ds-accent-subtle' : 'border-transparent hover:bg-ds-surface-sunken'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => focusFacility(facility)}
                            aria-pressed={focused}
                            title={t('facility.showOnMap')}
                            className="min-w-0 flex-1 rounded-ds-sm text-left focus-visible:outline-none focus-visible:shadow-ds-focus"
                          >
                            <span className="block truncate text-ds-small text-ds-text-primary">{facility.name}</span>
                            <span className="block text-ds-caption text-ds-text-secondary">
                              {formatDistance(t, facility.distanceKm)}
                            </span>
                          </button>
                          {Array.isArray(facility.coordinates) ? (
                            <a
                              className="shrink-0 rounded-ds-sm px-ds-1.5 py-ds-1 text-ds-caption text-ds-accent-text hover:underline focus-visible:outline-none focus-visible:shadow-ds-focus"
                              href={`https://www.google.com/maps/dir/?api=1&destination=${facility.coordinates[1]},${facility.coordinates[0]}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {t('facility.directions')}
                            </a>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ol>
                {group.facilities.length > ROWS_PER_GROUP ? (
                  <button
                    type="button"
                    onClick={() => setExpanded((prev) => ({ ...prev, [group.tableId]: !isExpanded }))}
                    aria-expanded={isExpanded}
                    className="mt-ds-1 rounded-ds-sm px-ds-2 text-ds-caption text-ds-accent-text hover:underline focus-visible:outline-none focus-visible:shadow-ds-focus"
                  >
                    {isExpanded ? t('map.Hide') : `${t('map.Show')} +${group.facilities.length - ROWS_PER_GROUP}`}
                  </button>
                ) : null}
                {group.totalInRange > group.count ? (
                  <p className="mt-ds-1 px-ds-2 text-ds-caption text-ds-text-tertiary">
                    {t('facility.groupMore', { shown: group.count, total: group.totalInRange })}
                  </p>
                ) : null}
              </section>
            );
          })}
        </div>
      </Panel>
    </div>
  );
}
