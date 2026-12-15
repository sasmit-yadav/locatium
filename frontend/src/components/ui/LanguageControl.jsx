import { useLangStore, useT } from '../../i18n';

export function LanguageControl() {
  const lang = useLangStore((state) => state.lang);
  const setLang = useLangStore((state) => state.setLang);
  const t = useT();
  return (
    <div role="group" aria-label={t('nav.languageTitle')} className="inline-flex shrink-0 rounded-xl border border-ds-border p-1">
      {[['en', 'English'], ['hi', 'हिंदी']].map(([value, label]) => (
        <button key={value} type="button" lang={value} onClick={() => setLang(value)} aria-pressed={lang === value}
          className={`min-h-11 rounded-lg px-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-accent ${lang === value ? 'bg-ds-accent text-white' : 'text-ds-text-primary hover:bg-ds-surface-sunken'}`}>
          {label}
        </button>
      ))}
    </div>
  );
}
