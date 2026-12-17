import { useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  FileCheck2,
  HelpCircle,
  Info,
  MessageCircle,
  Mountain,
} from 'lucide-react';
import { useLang, useT } from '../../i18n';

const TONE = {
  good: { icon: CheckCircle2, cls: 'text-ds-success', pill: 'bg-ds-success-subtle text-ds-success' },
  watch: { icon: AlertTriangle, cls: 'text-ds-warning', pill: 'bg-ds-warning-subtle text-ds-warning' },
  info: { icon: Info, cls: 'text-ds-accent', pill: 'bg-ds-accent-subtle text-ds-accent' },
};

/** Fact keys → the buyer question they answer. */
const GROUPS = [
  { key: 'legal', icon: FileCheck2, facts: ['licence', 'regularised'] },
  { key: 'developer', icon: Building2, facts: ['insolvency', 'rera'] },
  { key: 'ground', icon: Mountain, facts: ['groundwater', 'seismic'] },
];

function checkedOn(iso, lang) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "Source · checked 16 Dec 2026"; amber when the feed is older than its refresh cycle. */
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
          {who}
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

function FactRow({ f }) {
  const t = useT();
  const tone = TONE[f.tone] || TONE.info;
  const Icon = tone.icon;
  return (
    <li className="flex gap-2 text-[13px] leading-5 text-ds-text-primary">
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
          <a href={f.link} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-[11.5px] font-semibold text-ds-accent underline">
            {t('trust.open')} <ExternalLink size={11} aria-hidden />
          </a>
        ) : null}
      </div>
    </li>
  );
}

/** One collapsible group: icon, question, a status pill, then its facts. */
function Group({ group, facts }) {
  const t = useT();
  const watch = facts.filter((f) => f.tone === 'watch').length;
  const good = facts.filter((f) => f.tone === 'good').length;
  const [open, setOpen] = useState(watch > 0);
  const Icon = group.icon;
  const pill = watch
    ? { cls: TONE.watch.pill, text: t('trust.groupWatch', { n: watch }) }
    : good
      ? { cls: TONE.good.pill, text: t('trust.groupGood') }
      : { cls: TONE.info.pill, text: t('trust.groupInfo') };
  return (
    <div className="rounded-lg border border-ds-border-subtle">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left"
      >
        <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${watch ? 'bg-ds-warning-subtle text-ds-warning' : 'bg-ds-surface-sunken text-ds-text-secondary'}`}>
          <Icon size={16} aria-hidden />
        </span>
        <span className="min-w-0 flex-1 text-[13px] font-bold text-ds-text-primary">{t(`trust.group.${group.key}`)}</span>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-bold ${pill.cls}`}>{pill.text}</span>
        <ChevronDown size={15} className={`shrink-0 text-ds-text-tertiary transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open ? (
        <ul className="space-y-2.5 border-t border-ds-border-subtle px-3 pb-3 pt-2.5">
          {facts.map((f) => (
            <FactRow key={`${f.key}-${f.text}`} f={f} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Questions to put to the seller, from what the registers flagged. */
function sellerQuestions(facts, t) {
  const has = (key, pred = () => true) => facts.some((f) => f.key === key && pred(f));
  const q = [];
  if (has('licence', (f) => f.tone === 'watch')) q.push(t('trust.ask.licenceRenewal'));
  else if (has('licence', (f) => f.tone === 'info' && f.source)) q.push(t('trust.ask.licenceNo'));
  if (has('insolvency')) q.push(t('trust.ask.insolvency'));
  if (has('regularised')) q.push(t('trust.ask.regularised'));
  q.push(t('trust.ask.jamabandi'));
  q.push(t('trust.ask.noLoan'));
  if (has('groundwater', (f) => f.tone === 'watch')) q.push(t('trust.ask.water'));
  return q;
}

function AskSeller({ facts }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const questions = sellerQuestions(facts, t);
  const text = `${t('trust.ask.title')}\n${questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}\n— LOCATIUM`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="rounded-lg border border-dashed border-ds-accent/40 bg-ds-accent-subtle/40 p-3">
      <div className="flex items-center gap-2 text-[13px] font-bold text-ds-text-primary">
        <MessageCircle size={15} className="text-ds-accent" aria-hidden /> {t('trust.ask.title')}
      </div>
      <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-[12.5px] leading-5 text-ds-text-primary">
        {questions.map((q) => (
          <li key={q}>{q}</li>
        ))}
      </ol>
      <div className="mt-2.5 flex flex-wrap gap-2">
        <a
          href={`https://wa.me/?text=${encodeURIComponent(text)}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ds-success px-3 text-[12px] font-bold text-white hover:opacity-95"
        >
          <MessageCircle size={14} aria-hidden /> {t('trust.ask.whatsapp')}
        </a>
        <button
          type="button"
          onClick={copy}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ds-border-subtle bg-ds-surface-raised px-3 text-[12px] font-semibold text-ds-text-secondary hover:border-ds-accent/50"
        >
          {copied ? <Check size={14} className="text-ds-success" aria-hidden /> : <Copy size={14} aria-hidden />}
          {copied ? t('trust.ask.copied') : t('trust.ask.copy')}
        </button>
      </div>
    </div>
  );
}

/**
 * "Official records checked": a three-number summary, the register facts grouped by the
 * buyer's question (each with source and date), questions for the seller, and what no
 * public register can tell us.
 */
export function OfficialChecks({ facts, unknowns }) {
  const t = useT();
  if (!facts?.length && !unknowns?.length) return null;
  const list = facts || [];
  const good = list.filter((f) => f.tone === 'good').length;
  const watch = list.filter((f) => f.tone === 'watch').length;
  const grouped = GROUPS.map((g) => ({ group: g, facts: list.filter((f) => g.facts.includes(f.key)) })).filter((g) => g.facts.length);
  const other = list.filter((f) => !GROUPS.some((g) => g.facts.includes(f.key)));

  const stats = [
    { key: 'good', n: good, cls: 'bg-ds-success-subtle text-ds-success', label: t('trust.sum.good') },
    { key: 'watch', n: watch, cls: 'bg-ds-warning-subtle text-ds-warning', label: t('trust.sum.watch') },
    { key: 'self', n: unknowns?.length || 0, cls: 'bg-ds-surface-sunken text-ds-text-primary', label: t('trust.sum.self') },
  ];

  return (
    <div className="mt-4 space-y-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-[13px] font-bold text-ds-text-primary">{t('trust.title')}</div>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {stats.map((s) => (
          <div key={s.key} className={`rounded-lg px-2.5 py-2 ${s.n ? s.cls : 'bg-ds-surface-sunken text-ds-text-tertiary'}`}>
            <div className="text-xl font-black tabular-nums leading-6">{s.n}</div>
            <div className="text-[10.5px] font-semibold leading-tight opacity-90">{s.label}</div>
          </div>
        ))}
      </div>

      {grouped.map(({ group, facts: gf }) => (
        <Group key={group.key} group={group} facts={gf} />
      ))}
      {other.length ? (
        <ul className="space-y-2.5 rounded-lg border border-ds-border-subtle p-3">
          {other.map((f) => (
            <FactRow key={`${f.key}-${f.text}`} f={f} />
          ))}
        </ul>
      ) : null}

      {list.length ? <AskSeller facts={list} /> : null}

      {unknowns?.length ? (
        <details className="group rounded-lg border border-ds-border-subtle px-3 py-2.5">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-[13px] font-bold text-ds-text-secondary">
            <HelpCircle size={15} className="text-ds-text-tertiary" aria-hidden />
            <span className="flex-1">{t('trust.unknownTitle')}</span>
            <span className="rounded-full bg-ds-surface-sunken px-2 py-0.5 text-[10.5px]">{unknowns.length}</span>
            <ChevronDown size={15} className="text-ds-text-tertiary transition-transform group-open:rotate-180" aria-hidden />
          </summary>
          <ul className="mt-2 space-y-1">
            {unknowns.map((u) => (
              <li key={u} className="flex gap-2 text-[12px] leading-[18px] text-ds-text-secondary">
                <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-ds-text-tertiary" aria-hidden />
                <span>{u}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
