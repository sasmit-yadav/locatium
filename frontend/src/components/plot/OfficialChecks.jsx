import { AlertTriangle, CheckCircle2, ExternalLink, HelpCircle, Info } from 'lucide-react';
import { useLang, useT } from '../../i18n';

const TONE = {
  good: { icon: CheckCircle2, cls: 'text-ds-success' },
  watch: { icon: AlertTriangle, cls: 'text-ds-warning' },
  info: { icon: Info, cls: 'text-ds-accent' },
};

function checkedOn(iso, lang) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "Source · checked 16 Dec 2026" badge; amber when the feed is older than its refresh cycle. */
function SourceBadge({ source, possibleMatch }) {
  const t = useT();
  const lang = useLang();
  if (!source) return null;
  const who = source.agency || source.name;
  const when = checkedOn(source.fetchedAt, lang);
  const stale = source.freshness === 'official_stale';
  const linkOnly = source.freshness === 'link';
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] leading-4">
      {who ? (
        <span
          className={`rounded-full px-2 py-0.5 font-semibold ${stale ? 'bg-ds-warning-subtle text-ds-warning' : 'bg-ds-surface-sunken text-ds-text-secondary'}`}
          title={source.name || undefined}
        >
          {t('trust.source')}: {who}
          {linkOnly ? ` · ${t('trust.linkOnly')}` : when ? ` · ${t('trust.checked')} ${when}` : ''}
          {stale ? ` · ${t('trust.stale')}` : ''}
        </span>
      ) : null}
      {possibleMatch ? (
        <span className="rounded-full bg-ds-warning-subtle px-2 py-0.5 font-semibold text-ds-warning">{t('trust.possibleMatch')}</span>
      ) : null}
    </div>
  );
}

/**
 * "Official checks": facts read from government registers (DTCP, IBBI, CGWB, BMTPC, RERA
 * link), each with its source and the date we last read it, then an honest list of what no
 * public register can tell us.
 */
export function OfficialChecks({ facts, unknowns }) {
  const t = useT();
  if (!facts?.length && !unknowns?.length) return null;
  return (
    <div className="mt-4 rounded-lg border border-ds-border-subtle p-3">
      <div className="text-xs font-bold text-ds-text-primary">{t('trust.title')}</div>
      <ul className="mt-2 space-y-2.5">
        {(facts || []).map((f) => {
          const tone = TONE[f.tone] || TONE.info;
          const Icon = tone.icon;
          return (
            <li key={`${f.key}-${f.text}`} className="flex gap-2 text-[13px] leading-5 text-ds-text-primary">
              <Icon size={15} className={`mt-0.5 shrink-0 ${tone.cls}`} aria-hidden />
              <div className="min-w-0">
                <span>{f.text}</span>
                {f.detail ? <p className="text-[11.5px] leading-4 text-ds-text-secondary">{f.detail}</p> : null}
                {f.items?.length ? (
                  <ul className="mt-1 space-y-0.5 text-[11.5px] leading-4 text-ds-text-secondary">
                    {f.items.map((it) => (
                      <li key={it.name}>
                        {it.link ? (
                          <a href={it.link} target="_blank" rel="noreferrer" className="font-semibold text-ds-accent underline">
                            {it.name}
                          </a>
                        ) : (
                          <span className="font-semibold">{it.name}</span>
                        )}
                        {it.khasra ? ` — ${t('trust.khasra')} ${it.khasra}` : ''}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <SourceBadge source={f.source} possibleMatch={f.possibleMatch} />
                {f.link ? (
                  <a
                    href={f.link}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1 inline-flex items-center gap-1 text-[11.5px] font-semibold text-ds-accent underline"
                  >
                    {t('trust.open')} <ExternalLink size={11} aria-hidden />
                  </a>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {unknowns?.length ? (
        <div className="mt-3 border-t border-ds-border-subtle pt-2.5">
          <div className="text-xs font-bold text-ds-text-secondary">{t('trust.unknownTitle')}</div>
          <ul className="mt-1.5 space-y-1">
            {unknowns.map((u) => (
              <li key={u} className="flex gap-2 text-[12px] leading-[18px] text-ds-text-secondary">
                <HelpCircle size={14} className="mt-0.5 shrink-0 text-ds-text-tertiary" aria-hidden />
                <span>{u}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
