import { useT } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, ListTree } from 'lucide-react';
import { DATA_LAYERS } from '../config/layers';
import { colors } from '../design-system/tokens';

function LegendSwatch({ color, shape = 'line' }) {
  if (shape === 'point' || shape === 'icon') {
    return (
      <span
        className="inline-block h-3.5 w-3.5 shrink-0 rounded-full border-2 border-white shadow-sm ring-1 ring-black/15"
        style={{ backgroundColor: color }}
        aria-hidden
      />
    );
  }
  if (shape === 'bus') {
    return (
      <span
        className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border border-white shadow-sm ring-1 ring-black/15"
        style={{ backgroundColor: color || colors.accent.default }}
        aria-hidden
      >
        <span className="h-1.5 w-2 rounded-[1px] bg-white/90" />
      </span>
    );
  }
  if (shape === 'fill') {
    return (
      <span
        className="inline-block h-3.5 w-4 shrink-0 rounded-sm border-2 shadow-sm"
        style={{ backgroundColor: `${color}66`, borderColor: color }}
        aria-hidden
      />
    );
  }
  const dash = shape === 'dash';
  return (
    <span className="inline-flex h-3 w-5 shrink-0 items-center" aria-hidden>
      <span
        className="h-0 w-full border-t-2"
        style={{
          borderColor: color,
          borderTopStyle: dash ? 'dashed' : 'solid',
        }}
      />
    </span>
  );
}

const COLLAPSE_KEY = 'locatium.legend.collapsed';

/** Saved choice first; with none, phones start collapsed because the legend would cover the map. */
function initialCollapsed() {
  if (typeof window === 'undefined') return false;
  try {
    const saved = window.localStorage.getItem(COLLAPSE_KEY);
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch {
    /* storage unavailable */
  }
  return window.matchMedia('(max-width: 639px)').matches;
}

export function MapLegend({ visibility, identifyOpen = false, panelOpen = false }) {
  const t = useT();
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  /** Set when the user toggles, so focus follows the control that replaced the one they pressed. */
  const moveFocusRef = useRef(false);
  const showButtonRef = useRef(null);
  const hideButtonRef = useRef(null);

  useEffect(() => {
    if (!moveFocusRef.current) return;
    moveFocusRef.current = false;
    (collapsed ? showButtonRef : hideButtonRef).current?.focus();
  }, [collapsed]);

  const setAndRemember = (next) => {
    moveFocusRef.current = true;
    setCollapsed(next);
    try {
      window.localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0');
    } catch {
      /* storage unavailable: choice lasts this visit */
    }
  };

  const visibleLayers = DATA_LAYERS.filter((layer) => {
    const state = visibility[layer.id];
    return state?.visible && (state.opacity ?? 0) > 0 && Array.isArray(layer.legend) && layer.legend.length > 0;
  });

  if (visibleLayers.length === 0) return null;

  const hiddenByOverlay = identifyOpen || panelOpen;
  const position = `pointer-events-auto absolute bottom-ds-3 left-ds-3 z-ds-floating-panel transition-opacity duration-ds-base sm:bottom-ds-4 sm:left-ds-4 ${
    hiddenByOverlay ? 'pointer-events-none opacity-0' : 'opacity-100'
  }`;

  if (collapsed) {
    return (
      <div className={position} aria-hidden={hiddenByOverlay || undefined}>
        <button
          ref={showButtonRef}
          type="button"
          onClick={() => setAndRemember(false)}
          aria-expanded={false}
          aria-label={t('legend.show')}
          title={t('legend.show')}
          tabIndex={hiddenByOverlay ? -1 : undefined}
          className="flex h-9 items-center gap-ds-1.5 rounded-ds-md border border-ds-border bg-ds-surface-raised px-ds-2.5 text-ds-body-med text-ds-text-primary shadow-ds-sm transition hover:bg-ds-surface-sunken focus-visible:outline-none focus-visible:shadow-ds-focus"
        >
          <ListTree size={16} className="text-ds-text-secondary" aria-hidden />
          <span>{t('legend.chip')}</span>
          <span className="rounded-full bg-ds-surface-sunken px-1.5 text-ds-caption text-ds-text-secondary">
            {visibleLayers.length}
          </span>
          <ChevronUp size={14} className="text-ds-text-tertiary" aria-hidden />
        </button>
      </div>
    );
  }

  return (
    <div
      className={`${position} w-[min(calc(100%-9.5rem),280px)] sm:w-[min(calc(100%-16rem),300px)]`}
      role="region"
      aria-label={t('legend.title')}
      aria-hidden={hiddenByOverlay || undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          setAndRemember(true);
        }
      }}
    >
      <div className="overflow-hidden rounded-ds-md border border-ds-border bg-ds-surface-raised shadow-ds-sm">
        <div className="flex items-center justify-between gap-ds-2 px-ds-2 py-ds-2 sm:px-ds-3">
          <span className="min-w-0">
            <span className="text-ds-caption uppercase tracking-wide text-ds-text-tertiary">{t('legend.title')}</span>
            <span className="mt-0.5 block text-ds-body-med text-ds-text-primary">
              {visibleLayers.length} {t('legend.active')}
            </span>
          </span>
          <button
            ref={hideButtonRef}
            type="button"
            onClick={() => setAndRemember(true)}
            aria-expanded
            aria-controls="map-legend-body"
            aria-label={t('legend.hide')}
            title={t('legend.hide')}
            tabIndex={hiddenByOverlay ? -1 : undefined}
            className="flex h-8 shrink-0 items-center gap-ds-1 rounded-ds-sm px-ds-2 text-ds-caption text-ds-text-secondary transition hover:bg-ds-surface-sunken hover:text-ds-text-primary focus-visible:outline-none focus-visible:shadow-ds-focus"
          >
            <span>{t('map.Hide')}</span>
            <ChevronDown size={14} aria-hidden />
          </button>
        </div>

        <div
          id="map-legend-body"
          className="scrollbar-thin max-h-[min(38vh,280px)] overflow-y-auto border-t border-ds-border-subtle px-ds-3 pb-ds-3 pt-ds-2"
        >
          {visibleLayers.map((layer) => (
            <section key={layer.id} className="mb-ds-3 last:mb-0">
              <p className="text-ds-caption uppercase tracking-wide text-ds-text-tertiary">{layer.label}</p>
              <ul className="mt-ds-1.5 space-y-ds-1">
                {layer.legend.map((item) => (
                  <li key={`${layer.id}-${item.tableId || item.label}`} className="flex items-center gap-ds-2.5">
                    <LegendSwatch color={item.color} shape={item.shape} />
                    <span className="text-ds-small leading-snug text-ds-text-secondary">
                      {item.label}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <p className="mt-ds-2 border-t border-ds-border-subtle pt-ds-2 text-ds-caption leading-relaxed text-ds-text-tertiary">
            {t('legend.sourceLanguage')}
          </p>
        </div>
      </div>
    </div>
  );
}
