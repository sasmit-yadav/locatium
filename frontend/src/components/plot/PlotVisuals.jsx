import {
  Building2,
  Droplets,
  Factory,
  Hospital,
  Mountain,
  Plane,
  Route,
  School,
  TrainFront,
  Trees,
  Waves,
} from 'lucide-react';
import { useLang, useT } from '../../i18n';

/** Score colour bands match ScoreWord: ≥75 good, ≥55 average, else weak. */
const band = (v) => (v >= 75 ? 'good' : v >= 55 ? 'average' : 'weak');
const STROKE = { good: 'var(--ds-success)', average: 'var(--ds-warning)', weak: 'var(--ds-danger)' };
const BAR = { good: 'bg-ds-success', average: 'bg-ds-warning', weak: 'bg-ds-danger' };

/** "350 m" / "2.1 km" in the reader's language. */
function fmtDistance(km, lang) {
  if (km == null || !Number.isFinite(km)) return '—';
  if (km < 1) {
    const m = Math.max(10, Math.round((km * 1000) / 10) * 10);
    return lang === 'hi' ? `${m} मीटर` : `${m} m`;
  }
  const k = km >= 10 ? Math.round(km) : Math.round(km * 10) / 10;
  return lang === 'hi' ? `${k} किमी` : `${k} km`;
}

/** Overall score as a ring, with the four parts as bars beside it. */
export function ScoreOverview({ score, headline, scores }) {
  const t = useT();
  const value = Math.max(0, Math.min(100, Number(score) || 0));
  const r = 40;
  const c = 2 * Math.PI * r;
  const tone = band(value);
  return (
    <div className="mt-4 flex items-center gap-4">
      <svg width="104" height="104" viewBox="0 0 104 104" role="img" aria-label={`${t('vis.score')} ${value}/100`} className="shrink-0">
        <circle cx="52" cy="52" r={r} fill="none" stroke="var(--ds-border-subtle)" strokeWidth="10" />
        <circle
          cx="52"
          cy="52"
          r={r}
          fill="none"
          stroke={STROKE[tone]}
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={`${(value / 100) * c} ${c}`}
          transform="rotate(-90 52 52)"
          className="transition-[stroke-dasharray] duration-700"
        />
        <text x="52" y="54" textAnchor="middle" className="fill-ds-text-primary" style={{ fontSize: 28, fontWeight: 800 }}>
          {value}
        </text>
        <text x="52" y="72" textAnchor="middle" className="fill-ds-text-tertiary" style={{ fontSize: 11, fontWeight: 600 }}>
          /100
        </text>
      </svg>
      <div className="min-w-0 flex-1">
        {headline ? <h3 className="text-[15px] font-bold leading-5 text-ds-text-primary">{headline}</h3> : null}
        <div className="mt-2 space-y-1.5">
          {(scores || []).map((s) => (
            <div key={s.key} className="grid grid-cols-[86px_1fr_24px] items-center gap-2 text-[11.5px]">
              <span className="truncate text-ds-text-secondary">{t(`vis.part.${s.key}`)}</span>
              <div className="h-1.5 overflow-hidden rounded-full bg-ds-surface-sunken">
                <div className={`h-full rounded-full ${BAR[band(s.value)]}`} style={{ width: `${Math.max(3, s.value)}%` }} />
              </div>
              <span className="text-right font-semibold tabular-nums text-ds-text-primary">{s.value}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const PLACE_ICON = {
  road: Route,
  metro: TrainFront,
  rail: TrainFront,
  town: Building2,
  estate: Factory,
  airport: Plane,
  forest: Trees,
  water: Waves,
  lowLying: Mountain,
};

/**
 * Distances as a ladder: one row per place, the bar grows on a log scale (80 m and 25 km
 * both stay readable), hazards that are close turn amber.
 */
export function DistanceLadder({ distances }) {
  const t = useT();
  const lang = useLang();
  if (!distances?.length) return null;
  const pos = (km) => {
    const min = Math.log10(0.05);
    const max = Math.log10(60);
    const v = Math.log10(Math.max(0.05, Math.min(60, km)));
    return 6 + ((v - min) / (max - min)) * 94;
  };
  return (
    <div className="mt-4 rounded-lg bg-ds-surface-sunken p-3">
      <div className="text-xs font-bold text-ds-text-primary">{t('vis.howFar')}</div>
      <ul className="mt-2 space-y-1.5">
        {distances.slice(0, 8).map((d) => {
          const Icon = PLACE_ICON[d.key] || Route;
          const watch = d.tone === 'watch';
          return (
            <li key={d.key} className="grid grid-cols-[18px_96px_1fr_auto] items-center gap-2 text-[12px]">
              <Icon size={15} className={watch ? 'text-ds-warning' : 'text-ds-text-secondary'} aria-hidden />
              <span className={`truncate ${watch ? 'font-semibold text-ds-warning' : 'text-ds-text-primary'}`}>{t(`vis.place.${d.key}`)}</span>
              <div className="relative h-1.5 rounded-full bg-ds-border-subtle">
                <div
                  className={`absolute inset-y-0 left-0 rounded-full ${watch ? 'bg-ds-warning' : 'bg-ds-accent/70'}`}
                  style={{ width: `${pos(d.km)}%` }}
                />
              </div>
              <span className={`text-right tabular-nums ${watch ? 'font-semibold text-ds-warning' : 'text-ds-text-secondary'}`}>
                {fmtDistance(d.km, lang)}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-[10.5px] text-ds-text-tertiary">{t('vis.howFarNote')}</p>
    </div>
  );
}

/** Big-number tiles: hospitals, schools, groundwater. */
export function FactTiles({ counts, groundwater }) {
  const t = useT();
  const tiles = [];
  if (counts?.hospitals != null) tiles.push({ key: 'h', icon: Hospital, value: counts.hospitals, label: t('vis.hospitals') });
  if (counts?.schools != null) tiles.push({ key: 's', icon: School, value: counts.schools, label: t('vis.schools') });
  if (groundwater?.category) {
    const hard = groundwater.category === 'over_exploited' || groundwater.category === 'critical';
    tiles.push({
      key: 'gw',
      icon: Droplets,
      value: t(`vis.gw.${groundwater.category}`),
      label: t('vis.groundwater'),
      tone: hard ? 'warn' : groundwater.category === 'safe' ? 'good' : null,
      small: true,
    });
  }
  if (!tiles.length) return null;
  const toneCls = { warn: 'bg-ds-warning-subtle text-ds-warning', good: 'bg-ds-success-subtle text-ds-success' };
  return (
    <div className="mt-3 grid grid-cols-3 gap-2">
      {tiles.map((x) => {
        const Icon = x.icon;
        return (
          <div key={x.key} className={`rounded-lg p-2.5 ${toneCls[x.tone] || 'bg-ds-surface-sunken text-ds-text-primary'}`}>
            <Icon size={16} className="opacity-80" aria-hidden />
            <div className={`mt-1 font-black tabular-nums leading-tight ${x.small ? 'text-[13px]' : 'text-xl'}`}>{x.value}</div>
            <div className="text-[10.5px] leading-tight opacity-80">{x.label}</div>
          </div>
        );
      })}
    </div>
  );
}

const inr = (v) => `₹${Math.round(v).toLocaleString('en-IN')}`;

/**
 * Price per sq yd on one line: the government floor (circle rate), our estimate band and,
 * once typed in the cost calculator, the price the buyer was offered.
 */
export function PriceBar({ circle, estimate, low, high, offered }) {
  const t = useT();
  const values = [circle, estimate, low, high, offered].filter((v) => Number.isFinite(v) && v > 0);
  if (!values.length) return null;
  // Headroom so a quoted price above the government rate still fits on the line.
  const max = Math.max(...values) * (offered ? 1.15 : 1.6);
  const pct = (v) => Math.min(97, Math.max(3, (v / max) * 100));
  const at = (v) => `${pct(v)}%`;
  const showBand = low > 0 && high > low;
  return (
    <div className="mt-3">
      <div className="relative h-12">
        <div className="absolute inset-x-0 top-4 h-2 rounded-full bg-ds-border-subtle" />
        {circle ? <div className="absolute left-0 top-4 h-2 rounded-l-full bg-ds-success-subtle" style={{ width: at(circle) }} /> : null}
        {showBand ? (
          <div className="absolute top-4 h-2 bg-ds-accent/30" style={{ left: at(low), width: `calc(${at(high)} - ${at(low)})` }} />
        ) : null}
        {circle ? <Marker pos={pct(circle)} cls="bg-ds-text-primary" label={`${t('vis.govtRate')} ${inr(circle)}`} align="top" /> : null}
        {estimate && estimate !== circle ? <Marker pos={pct(estimate)} cls="bg-ds-accent" label={`${t('vis.estimate')} ${inr(estimate)}`} align="bottom" /> : null}
        {offered ? <Marker pos={pct(offered)} cls="bg-ds-warning" label={`${t('vis.offered')} ${inr(offered)}`} align="bottom" /> : null}
      </div>
      {!offered ? <p className="mt-3 text-[10.5px] text-ds-text-tertiary">{t('vis.offeredHint')}</p> : null}
    </div>
  );
}

/** A tick on the price line; near an edge its label turns inward so it never leaves the card. */
function Marker({ pos, cls, label, align }) {
  const labelPos = pos > 70 ? 'right-0' : pos < 30 ? 'left-0' : 'left-1/2 -translate-x-1/2';
  return (
    <div className="absolute top-2 -translate-x-1/2" style={{ left: `${pos}%` }}>
      <div className={`mx-auto h-6 w-[3px] rounded-full ${cls}`} />
      <div
        className={`absolute ${labelPos} whitespace-nowrap text-[10.5px] font-semibold text-ds-text-secondary ${
          align === 'top' ? '-top-3.5' : 'top-6'
        }`}
      >
        {label}
      </div>
    </div>
  );
}
