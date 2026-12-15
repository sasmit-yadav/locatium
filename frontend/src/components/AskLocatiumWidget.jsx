import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useFloatingPanel } from './copilot/useFloatingPanel';
import { useLangStore, useT } from '../i18n';
import { usePrefersReducedMotion } from '../design-system/usePrefersReducedMotion';
import {
  MessageCircle,
  Send,
  X,
  MapPin,
  Sparkles,
  Loader2,
  RotateCcw,
  Maximize2,
  Minimize2,
  Mic,
  Square,
  Volume2,
  VolumeX,
  Languages,
  BookOpen,
  Check,
} from 'lucide-react';
import { askLocatiumStream, confirmAssistantAction, clearAssistantMemory, getAssistantMemory } from '../services/assistant';
import { getFacilityGap, getLandForecast } from '../services/analysis';
import {
  startRecording,
  transcribeAudio,
  isRecordingSupported,
  speak,
  stopSpeaking,
  isSpeechSupported,
} from '../services/voice';
import { useDashboardStore } from '../stores/useDashboardStore';
import { InlineMarkdown } from './ui/InlineMarkdown';
import { downloadInvestorReportById } from '../services/investor';

// Ordered for a first-time visitor: orientation, then budget, then vocabulary, then analysis.
const GREETING = {
  en: 'Hi! Are you checking a particular plot, or looking for land within a budget?',
  hi: 'नमस्ते! कोई खास प्लॉट देख रहे हैं, या अपने बजट के हिसाब से ज़मीन ढूँढनी है?',
};
const FRESH_START = {
  en: 'Fresh start. What should we look at — a pin on the map, a district shortlist, or land ₹?',
  hi: 'नई शुरुआत। क्या देखें — नक्शे पर कोई जगह, किसी ज़िले के विकल्प, या ज़मीन की कीमत?',
};
/** Hindi display text for the starter chips; the English text is what gets sent. */
const STARTER_LABELS_HI = {
  'I am new — how does this work?': 'मैं नया हूँ — यह कैसे काम करता है?',
  'I have ₹2 crore, where should I look?': 'मेरे पास ₹2 करोड़ हैं, कहाँ देखूँ?',
  'What is a circle rate?': 'सर्कल रेट क्या होता है?',
  'ye jagah industrial ke liye kaisi hai?': 'ये जगह फैक्ट्री के लिए कैसी है?',
  'What should I do after I like a zone?': 'कोई इलाका पसंद आने के बाद क्या करूँ?',
  'gurgaon me best warehouse under 5 cr': 'गुड़गाँव में 5 करोड़ से कम में सबसे अच्छा गोदाम',
};
const starterLabels = (lang, chips) => (lang === 'hi' ? chips.map((c) => STARTER_LABELS_HI[c] || c) : null);

const STARTER_CHIPS = [
  'I am new — how does this work?',
  'I have ₹2 crore, where should I look?',
  'What is a circle rate?',
  'ye jagah industrial ke liye kaisi hai?',
  'What should I do after I like a zone?',
  'सर्कल रेट क्या होता है?',
  'gurgaon me best warehouse under 5 cr',
];

function ScoreCard({ scored }) {
  const t = useT();
  if (!scored?.overallScore && scored?.overallScore !== 0) return null;
  return (
    <div className="mt-2 grid grid-cols-2 gap-1.5 rounded-xl border border-ds-border-subtle bg-ds-surface-raised p-2 text-[11px]">
      <div>
        <div className="text-ds-text-tertiary">{t('ui.Score')}</div>
        <div className="text-base font-semibold text-ds-accent">{scored.overallScore}/100</div>
      </div>
      <div>
        <div className="text-ds-text-tertiary">{t('ui.Verdict')}</div>
        <div className="font-medium text-ds-text-primary">{scored.verdict || '—'}</div>
      </div>
      {scored.landValue?.estimatedPerSqYardInr ? (
        <div className="col-span-2">
          <div className="text-ds-text-tertiary">{t('ui.EstLand')}</div>
          <div className="font-medium">
            ₹{Number(scored.landValue.estimatedPerSqYardInr).toLocaleString('en-IN')}/sq yd
            {scored.landValue.circleRatePerSqYardInr
              ? ` · floor ₹${Number(scored.landValue.circleRatePerSqYardInr).toLocaleString('en-IN')}`
              : ''}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function OppList({ opportunities, onFly }) {
  if (!opportunities?.length) return null;
  return (
    <div className="mt-2 space-y-1">
      {opportunities.slice(0, 4).map((z, i) => (
        <button
          key={z.id || i}
          type="button"
          onClick={() =>
            onFly?.({
              type: 'flyTo',
              lng: z.center?.lng,
              lat: z.center?.lat,
              zoom: 12,
              name: z.name,
              zoneId: z.id,
              label: z.name,
            })
          }
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-ds-border-subtle bg-ds-surface-raised px-2 py-1.5 text-left text-[11px] hover:border-ds-accent"
        >
          <span className="min-w-0 truncate font-medium text-ds-text-primary">
            {i + 1}. {z.name}
            <span className="font-normal text-ds-text-tertiary"> · {z.district}</span>
          </span>
          <span className="shrink-0 tabular-nums text-ds-accent">{z.opportunityScore}</span>
        </button>
      ))}
    </div>
  );
}

/** "tool:get_site_details:risks,utilities" → the friendliest matching status string. */
function phaseLabel(phase, t) {
  if (!phase) return t('voice.Working');
  if (phase.startsWith('tool:')) {
    const [name, aspects = ''] = phase.slice(5).split(':');
    const aspect = ['risks', 'utilities'].some((a) => aspects.includes(a)) ? 'risks' : aspects.includes('price') ? 'price' : null;
    const specific = aspect ? `copilot.tool.${name}.${aspect}` : null;
    if (specific && t(specific) !== specific) return t(specific);
    const generic = `copilot.tool.${name}`;
    return t(generic) !== generic ? t(generic) : t('voice.Working');
  }
  const key = `copilot.phase.${phase}`;
  return t(key) !== key ? t(key) : t('voice.Working');
}

export function AskLocatiumWidget() {
  const [open, setOpen] = useState(false);
  useEffect(() => useDashboardStore.subscribe((state, previous) => {
    if (window.innerWidth < 1280 && !state.rightCollapsed &&
        (previous.rightCollapsed || previous.selectedLocation !== state.selectedLocation || previous.activeInspectorTab !== state.activeInspectorTab)) {
      setOpen(false);
    }
  }), []);
  const [expanded, setExpanded] = useState(false);
  const reduceMotion = usePrefersReducedMotion();
  const t = useT();
  const leftCollapsedForLayout = useDashboardStore((s) => s.leftCollapsed);
  const rightCollapsedForLayout = useDashboardStore((s) => s.rightCollapsed);
  // Re-measure the map area whenever a side panel opens or closes.
  const panel = useFloatingPanel({ open, deps: [leftCollapsedForLayout, rightCollapsedForLayout, expanded] });
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState('');
  const [session, setSession] = useState({});
  // The ranked list the copilot showed last, so "#2" means the same site to the user and the bot.
  const [lastShortlist, setLastShortlist] = useState([]);
  const siteLang = useLangStore((state) => state.lang);
  const [messages, setMessages] = useState(() => [
    {
      role: 'assistant',
      greeting: true,
      text: GREETING[siteLang] || GREETING.en,
      method: null,
      actions: [],
      followUps: STARTER_CHIPS.slice(0, 4),
      followUpLabels: starterLabels(siteLang, STARTER_CHIPS.slice(0, 4)),
    },
  ]);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const abortRef = useRef(null);
  const recorderRef = useRef(null);

  // Voice + language state
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const [speakingNow, setSpeakingNow] = useState(false);
  // Follows the site language when Hindi is chosen; "auto" otherwise mirrors how you write.
  const [langPref, setLangPref] = useState('auto'); // auto | en | hi
  const [voiceError, setVoiceError] = useState('');
  const canRecord = isRecordingSupported();
  const canSpeak = isSpeechSupported();

  const selectedLocation = useDashboardStore((s) => s.selectedLocation);
  const selectionIsExplicit = useDashboardStore((s) => s.selectionIsExplicit);
  const view = useDashboardStore((s) => s.view);
  const flyTo = useDashboardStore((s) => s.flyTo);
  const panTo = useDashboardStore((s) => s.panTo);
  const selectedFeature = useDashboardStore((s) => s.selectedFeature);
  const setInvestorHighlights = useDashboardStore((s) => s.setInvestorHighlights);
  const setActiveInspectorTab = useDashboardStore((s) => s.setActiveInspectorTab);
  const setActiveLeftTab = useDashboardStore((s) => s.setActiveLeftTab);
  const setCommandPaletteOpen = useDashboardStore((s) => s.setCommandPaletteOpen);
  const toggleLayer = useDashboardStore((s) => s.toggleLayer);
  const toggleRight = useDashboardStore((s) => s.toggleRight);
  const rightCollapsed = useDashboardStore((s) => s.rightCollapsed);
  const setAnalysisOverlay = useDashboardStore((s) => s.setAnalysisOverlay);
  const activateWorkspace = useDashboardStore((s) => s.activateWorkspace);

  useEffect(() => {
    function onOpen() {
      setOpen(true);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
    window.addEventListener('locatium:open-assistant', onOpen);
    return () => window.removeEventListener('locatium:open-assistant', onOpen);
  }, []);

  useEffect(() => {
    getAssistantMemory()
      .then((data) => {
        if (data?.session && Object.keys(data.session).length) setSession(data.session);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, open, busy]);

  // When did the user drop the current pin? A copilot "show on map" is not a pin the user placed.
  const pinRef = useRef(null);
  useEffect(() => {
    const userPin = selectionIsExplicit && selectedLocation && selectedLocation.landType !== 'Ask LOCATIUM';
    if (!userPin) {
      if (!selectionIsExplicit) pinRef.current = null;
      return;
    }
    const prev = pinRef.current;
    if (!prev || prev.lat !== selectedLocation.lat || prev.lng !== selectedLocation.lng) {
      pinRef.current = { lat: selectedLocation.lat, lng: selectedLocation.lng, placedAt: Date.now(), label: selectedLocation.name };
    }
  }, [selectionIsExplicit, selectedLocation]);

  /** What the user is looking at, sent with every message (validated again on the server). */
  function buildAppState() {
    const st = session?.state || {};
    const siteId = selectedFeature?.investorZoneId || null;
    return {
      pin: pinRef.current,
      viewport: view ? { center: { lat: view.lat, lng: view.lng }, zoom: view.zoom, bbox: view.bbox || null } : null,
      selectedSite: siteId ? { id: siteId, name: selectedFeature?.name || selectedLocation?.name || null } : null,
      lastShortlist,
      filters: { purpose: st.purpose || st.sector || null, district: st.district || null, budgetInr: st.budgetInr || null, risk: st.risk || null },
      uiLanguage: langPref === 'auto' ? 'auto' : langPref,
    };
  }

  /** Run the map/panel changes the copilot asked for. Read-only: nothing is saved or sent. */
  function runUiActions(uiActions = [], opportunities = []) {
    const coordsFor = (id) => {
      const z = opportunities.find((o) => o.id === id);
      return z?.center?.lat != null ? { id, name: z.name, lat: z.center.lat, lng: z.center.lng } : null;
    };
    for (const a of uiActions || []) {
      const points = [
        ...(a.points || []).filter((p) => p.lat != null && p.lng != null),
        ...(a.ids || []).filter((id) => !(a.points || []).some((p) => p.id === id && p.lat != null)).map(coordsFor).filter(Boolean),
      ];
      const first = points[0] || (a.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng } : null);
      const frame = () => {
        const all = [...points, ...(a.lat != null && a.lng != null ? [{ lat: a.lat, lng: a.lng }] : [])];
        if (all.length > 1) {
          const lngs = all.map((p) => p.lng);
          const lats = all.map((p) => p.lat);
          panTo({ bounds: [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]] });
        } else if (all[0]) {
          panTo({ lng: all[0].lng, lat: all[0].lat, zoom: a.zoom || 12 });
        }
      };
      if (a.type === 'show_on_map' && first) panTo({ lng: first.lng, lat: first.lat, zoom: a.zoom || 12 });
      if (a.type === 'open_site_card' && first) {
        flyTo({
          lng: first.lng,
          lat: first.lat,
          zoom: a.zoom || 12,
          name: first.name || 'Site',
          type: 'Ask LOCATIUM',
          feature: first.id ? { investorZoneId: first.id, id: first.id, name: first.name } : null,
        });
        if (rightCollapsed) toggleRight();
        setActiveInspectorTab('investor');
      }
      if (a.type === 'pin_matches' && points.length) {
        setInvestorHighlights(points.map((p, i) => ({ id: p.id, rank: i + 1, name: p.name, center: { lat: p.lat, lng: p.lng } })));
        frame();
      }
      if (a.type === 'fit_bounds') frame();
      if (a.type === 'open_compare' && (a.ids || []).length >= 2) {
        window.dispatchEvent(new CustomEvent('locatium:compare-zones', { detail: a.ids.slice(0, 4) }));
        if (rightCollapsed) toggleRight();
        setActiveInspectorTab('investor');
      }
    }
  }

  function runAction(action) {
    if (!action) return;
    const params = action.params || action;
    if (action.type === 'flyTo' && params.lng != null && params.lat != null) {
      flyTo({
        lng: params.lng,
        lat: params.lat,
        zoom: params.zoom || 12,
        name: params.name || 'Copilot suggestion',
        type: 'Ask LOCATIUM',
        feature: params.zoneId ? { investorZoneId: params.zoneId, id: params.zoneId } : null,
      });
    }
    if (action.type === 'highlightOpportunities' && params.highlights?.length) {
      setInvestorHighlights(params.highlights);
    }
    if (action.type === 'openInvestor' || action.type === 'openAnalysis') {
      if (rightCollapsed) toggleRight();
      setActiveInspectorTab(action.type === 'openInvestor' ? 'investor' : 'analysis');
    }
    if (action.type === 'toggleLayer' && params.layerId) {
      toggleLayer(params.layerId, params.visible !== false);
      setActiveLeftTab('layers');
    }
    if (action.type === 'applyFilters') {
      window.dispatchEvent(new CustomEvent('locatium:apply-investor-filters', { detail: params }));
      if (rightCollapsed) toggleRight();
      setActiveInspectorTab('investor');
    }
    if (action.type === 'compareZones') {
      window.dispatchEvent(new CustomEvent('locatium:compare-zones', { detail: params.zoneIds || [] }));
      if (rightCollapsed) toggleRight();
      setActiveInspectorTab('investor');
    }
    if (action.type === 'explainTerm' && params.term) submit(`Explain ${params.term} in simple words.`);
    if (action.type === 'explainScore') {
      if (rightCollapsed) toggleRight();
      setActiveInspectorTab('analysis');
    }
    if (action.type === 'startTour') {
      setOpen(false);
      setActiveLeftTab('layers');
      setCommandPaletteOpen(true);
    }
    if (action.type === 'downloadCsv') {
      const ids = new Set(params.zoneIds || []);
      const rows = messages
        .flatMap((message) => message.opportunities || [])
        .filter((zone) => !ids.size || ids.has(zone.id));
      const csvRows = [
        [t('detail.Zone'), 'District', 'Opportunity score', 'Zone ID'],
        ...rows.map((zone) => [zone.name, zone.district, zone.opportunityScore, zone.id]),
      ];
      const csv = csvRows
        .map((row) => row.map((value) => `"${String(value ?? '').replaceAll('"', '""')}"`).join(','))
        .join('\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'locatium-shortlist.csv';
      link.click();
      URL.revokeObjectURL(url);
    }
    if (action.type === 'overlayFacilityGap') {
      getFacilityGap({ district: params.district, limit: 400 })
        .then((data) => {
          setAnalysisOverlay(data);
          toggleLayer('hospitals', true);
          setActiveLeftTab('layers');
        })
        .catch(() => {});
    }
    if (action.type === 'showLandBand') {
      if (params.lng != null && params.lat != null) {
        flyTo({
          lng: params.lng,
          lat: params.lat,
          zoom: params.zoom || 13,
          name: t('detail.LandPriceBand'),
          type: 'Ask LOCATIUM',
          feature: params.zoneId ? { investorZoneId: params.zoneId, id: params.zoneId } : null,
        });
      }
      getLandForecast({
        lat: params.lat,
        lng: params.lng,
        sector: params.sector || 'industrial',
        zoneId: params.zoneId,
      })
        .then((band) => {
          window.dispatchEvent(new CustomEvent('locatium:land-forecast', { detail: band }));
          if (rightCollapsed) toggleRight();
          setActiveInspectorTab('analysis');
        })
        .catch(() => {
          if (rightCollapsed) toggleRight();
          setActiveInspectorTab('analysis');
        });
    }
    if (action.type === 'openFacilities') {
      window.dispatchEvent(new CustomEvent('locatium:open-facility-finder'));
    }
    if (action.type === 'copyEmbed' && params.zoneId) {
      const url = `${window.location.origin}/embed/${encodeURIComponent(params.zoneId)}`;
      navigator.clipboard?.writeText(url).catch(() => {});
    }
    if (action.type === 'openReports') {
      activateWorkspace('reports');
    }
  }

  /**
   * Mutating actions run only after this click. The server still requires `confirmed: true`.
   */
  /** Fetches a generated report with the visitor's token and hands it to the browser as a file. */
  async function downloadReport(reportId, msgIdx) {
    try {
      const { blob, filename } = await downloadInvestorReportById(reportId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      setMessages((prev) => {
        const next = [...prev];
        const m = next[msgIdx];
        if (!m) return prev;
        next[msgIdx] = { ...m, actionNote: `Download failed: ${err.message}. Try Reports in the top bar.` };
        return next;
      });
    }
  }

  async function runProposal(proposal, msgIdx) {
    setMessages((prev) => {
      const next = [...prev];
      const m = next[msgIdx];
      if (!m) return prev;
      next[msgIdx] = { ...m, actionNote: t('voice.Working') };
      return next;
    });

    try {
      const result = await confirmAssistantAction(proposal);
      if (proposal.type === 'generateReport' || proposal.type === 'emailReport' || proposal.type === 'addToPipeline') {
        if (rightCollapsed) toggleRight();
        setActiveInspectorTab('investor');
      }
      setMessages((prev) => {
        const next = [...prev];
        const m = next[msgIdx];
        if (!m) return prev;
        next[msgIdx] = {
          ...m,
          proposals: (m.proposals || []).filter((p) => p.type !== proposal.type),
          actionNote: result.message || 'Done.',
          actionReport:
            proposal.type === 'generateReport' && result.result?.reportId
              ? { id: result.result.reportId, filename: result.result.filename }
              : m.actionReport,
        };
        return next;
      });
      // A generated report downloads straight away; the button below lets the visitor fetch it again.
      if (proposal.type === 'generateReport' && result.result?.reportId) {
        downloadReport(result.result.reportId, msgIdx);
      }
    } catch (err) {
      setMessages((prev) => {
        const next = [...prev];
        const m = next[msgIdx];
        if (!m) return prev;
        next[msgIdx] = { ...m, actionNote: err.message || 'Could not complete that action.' };
        return next;
      });
    }
  }

  // Stop any narration when the widget closes or unmounts — audio must never outlive the UI.
  useEffect(() => {
    if (!open) stopSpeaking();
  }, [open]);
  useEffect(() => () => stopSpeaking(), []);

  async function toggleRecording() {
    setVoiceError('');
    if (recording) {
      const rec = recorderRef.current;
      recorderRef.current = null;
      setRecording(false);
      if (!rec) return;
      setTranscribing(true);
      try {
        const blob = await rec.stop();
        const result = await transcribeAudio(blob, {
          language: langPref === 'auto' ? undefined : langPref,
        });
        const text = String(result.text || '').trim();
        if (!text) {
          setVoiceError(t('voice.DidNotCatchThatTryAgain'));
          return;
        }
        // Send straight through: for a voice user, transcribe-then-ask should feel like one action.
        submit(text);
      } catch (err) {
        setVoiceError(err.message);
      } finally {
        setTranscribing(false);
      }
      return;
    }

    try {
      stopSpeaking();
      recorderRef.current = await startRecording();
      setRecording(true);
    } catch (err) {
      setVoiceError(err.message);
      setRecording(false);
    }
  }

  function narrate(text, locale) {
    if (!speakReplies || !canSpeak || !text) return;
    speak(text, {
      locale: locale || 'en-IN',
      onStart: () => setSpeakingNow(true),
      onEnd: () => setSpeakingNow(false),
      onError: (e) => {
        setSpeakingNow(false);
        setVoiceError(e.message);
      },
    });
  }

  function resetChat() {
    stopSpeaking();
    setSession({});
    setLastShortlist([]);
    clearAssistantMemory().catch(() => {});
    setMessages([
      {
        role: 'assistant',
        text: FRESH_START[useLangStore.getState().lang] || FRESH_START.en,
        method: null,
        actions: [],
        followUps: STARTER_CHIPS.slice(0, 4),
        followUpLabels: starterLabels(useLangStore.getState().lang, STARTER_CHIPS.slice(0, 4)),
      },
    ]);
  }



  async function submit(text) {
    const query = String(text || input).trim();
    if (!query || busy) return;

    // A typed "yes" goes to the copilot like any other message: it re-offers the action and the
    // user still taps Confirm. Side effects never run from typed text.
    setInput('');
    const history = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.text }));

    // Append the user turn plus an empty assistant turn that tokens stream into.
    setMessages((prev) => [
      ...prev,
      { role: 'user', text: query },
      { role: 'assistant', text: '', streaming: true, actions: [], followUps: [] },
    ]);
    setBusy(true);
    setPhase('understanding');

    if (abortRef.current) abortRef.current.abort();
    abortRef.current = new AbortController();

    // Update the trailing assistant message in place as the stream arrives.
    const patchLast = (patch) => {
      setMessages((prev) => {
        const next = [...prev];
        for (let i = next.length - 1; i >= 0; i -= 1) {
          if (next[i].role === 'assistant') {
            next[i] = { ...next[i], ...(typeof patch === 'function' ? patch(next[i]) : patch) };
            break;
          }
        }
        return next;
      });
    };

    try {
      const lat = selectionIsExplicit ? selectedLocation?.lat : undefined;
      const lng = selectionIsExplicit ? selectedLocation?.lng : undefined;

      await askLocatiumStream(
        {
          query,
          lat,
          lng,
          // The map centre is sent separately and is never scored unless the user explicitly
          // asks about "this place" — a budget or a greeting must not produce a site report.
          viewLat: selectionIsExplicit ? undefined : view?.lat,
          viewLng: selectionIsExplicit ? undefined : view?.lng,
          sector: session?.state?.sector || 'industrial',
          district: session?.state?.district,
          history,
          session,
          language: langPref === 'auto' ? undefined : langPref,
          appState: buildAppState(),
        },
        {
          signal: abortRef.current.signal,
          onStatus: (phase, detail) => setPhase(phase === 'tool' && detail ? `tool:${detail}` : phase),
          onMeta: (meta) => {
            // Cards, map actions and chips can render before the prose finishes.
            patchLast({
              method: meta.method,
              disclaimer: meta.disclaimer,
              actions: meta.mapActions || [],
              opportunities: meta.opportunities || [],
              scoredLocation: meta.scoredLocation,
              intents: meta.intents,
              resolvedReferences: meta.resolvedReferences,
            });
            const hl = meta.mapActions?.find((a) => a.type === 'highlightOpportunities');
            if (hl?.params?.highlights?.length) setInvestorHighlights(hl.params.highlights);
          },
          onToken: (chunk) => {
            setPhase('');
            patchLast((cur) => ({ text: (cur.text || '') + chunk }));
          },
          // Replies are verified sentence by sentence on the server before they are sent, so
          // there is never a second "verified version" to swap in.
          onGuardrail: () => {},
          onFinal: (final) => {
            if (final.session) setSession(final.session);
            if (Array.isArray(final.shortlist) && final.shortlist.length) {
              setLastShortlist(final.shortlist.map((r) => ({ rank: r.rank, id: r.id, name: r.name })));
            }
            if (final.uiActions?.length) runUiActions(final.uiActions, final.opportunities || []);
            // Chips come from the reply itself (written for this answer, in the user's language).
            const chips = Array.isArray(final.suggestions) ? final.suggestions : final.followUps || [];
            patchLast({
              text: final.answer,
              method: final.method,
              disclaimer: final.disclaimer,
              actions: final.mapActions || [],
              proposals: final.actionProposals || [],
              followUps: chips.slice(0, 3),
              followUpLabels: Array.isArray(final.suggestions) ? null : final.followUpLabels || null,
              opportunities: final.opportunities || [],
              scoredLocation: final.scoredLocation,
              intents: final.intents,
              terms: final.beginner?.terms || [],
              streaming: false,
              partial: final.contextSummary?.partial,
              elapsedMs: final.elapsedMs,
            });
            narrate(final.answer, final.language?.speechLocale);
          },
        }
      );
    } catch (err) {
      if (err.name === 'AbortError') {
        patchLast({ streaming: false });
        return;
      }
      if (err.code === 'DAILY_LIMIT') {
        patchLast({
          text: (useLangStore.getState().lang === 'hi' && err.messageHi) || err.message,
          method: 'limit',
          streaming: false,
        });
        return;
      }
      patchLast({
        text: `Couldn’t reach the copilot — ${err.message}. Try again, or use Investor filters on the right.`,
        method: 'error',
        streaming: false,
        followUps: [],
      });
    } finally {
      setBusy(false);
      setPhase('');
    }
  }

  const pinLabel =
    selectionIsExplicit && selectedLocation?.name
      ? selectedLocation.name
      : t('copilot.noPin');

  const shellBase =
    'pointer-events-auto fixed flex flex-col overflow-hidden border border-ds-border-default bg-ds-surface-raised shadow-2xl shadow-black/20';
  const sheetVisible = (panel.viewportWidth < 1280 && !rightCollapsedForLayout) ||
    (panel.viewportWidth < 1024 && !leftCollapsedForLayout);
  let shellClass;
  let shellStyle;
  if (expanded) {
    shellClass = `${shellBase} inset-3 z-[1200] rounded-2xl`;
    shellStyle = undefined;
  } else if (panel.compact) {
    // Phones: a bottom sheet that leaves the top of the map visible.
    shellClass = `${shellBase} inset-x-0 bottom-0 z-[1200] h-[78vh] rounded-t-2xl`;
    shellStyle = undefined;
  } else {
    shellClass = `${shellBase} z-[1100] rounded-2xl`;
    shellStyle = panel.style;
  }

  const motionProps = reduceMotion
    ? { initial: false, animate: { opacity: 1 }, exit: { opacity: 0 } }
    : {
        initial: { opacity: 0, y: 24, scale: 0.96 },
        animate: { opacity: 1, y: 0, scale: 1 },
        exit: { opacity: 0, y: 16, scale: 0.97 },
        transition: { type: 'spring', stiffness: 420, damping: 34, mass: 0.8 },
      };

  return (
    <>
      <AnimatePresence>
        {!open && !sheetVisible && (
          <motion.button
            key="launcher"
            type="button"
            onClick={() => setOpen(true)}
            style={panel.launcherStyle || undefined}
            initial={reduceMotion ? false : { opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.9 }}
            whileHover={reduceMotion ? undefined : { y: -2 }}
            whileTap={reduceMotion ? undefined : { scale: 0.96 }}
            className={`pointer-events-auto fixed z-[1100] flex items-center gap-2 rounded-full border border-ds-border-default bg-ds-surface-raised text-sm font-medium text-ds-text-primary shadow-lg shadow-black/15 transition-colors hover:border-ds-accent hover:text-ds-accent ${
              panel.launcherStyle ? 'px-4 py-2.5' : 'bottom-8 right-[72px] h-14 w-14 justify-center'
            }`}
            aria-label="Ask LOCATIUM copilot"
          >
            <Sparkles size={panel.compact ? 22 : 18} className="text-ds-accent" />
            {panel.compact ? <span className="sr-only">{t('copilot.launcher')}</span> : t('copilot.launcher')}
          </motion.button>
        )}
      </AnimatePresence>

      <AnimatePresence>
      {open && (
        <motion.div
          key="panel"
          role="dialog"
          aria-label="Ask LOCATIUM copilot"
          className={`${shellClass} ${panel.dragging ? 'select-none' : ''}`}
          style={{ ...(shellStyle || {}), transformOrigin: 'bottom right' }}
          {...motionProps}
        >
          {!expanded && !panel.compact ? (
            <div
              onPointerDown={panel.onResizeStart}
              className="absolute left-0 top-0 z-10 h-4 w-4 cursor-nwse-resize rounded-tl-2xl"
              title="Drag to resize"
              aria-hidden
            >
              <span className="absolute left-1 top-1 h-2 w-2 rounded-tl-sm border-l-2 border-t-2 border-ds-text-tertiary/50" />
            </div>
          ) : null}
          <header
            onPointerDown={expanded ? undefined : panel.onDragStart}
            onDoubleClick={expanded || panel.compact ? undefined : panel.redock}
            title={expanded || panel.compact ? undefined : t('copilot.dragHint')}
            className={`flex items-start justify-between gap-2 border-b border-ds-border-subtle bg-gradient-to-r from-ds-accent-subtle to-transparent px-4 py-3 ${
              expanded || panel.compact ? '' : panel.dragging ? 'cursor-grabbing' : 'cursor-grab'
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Sparkles size={16} className="text-ds-accent" />
                <div className="whitespace-nowrap text-sm font-semibold text-ds-text-primary">{t('copilot.launcher')}</div>
              </div>
              <div className="mt-1 flex items-center gap-1 text-[11px] text-ds-text-tertiary">
                <MapPin size={11} />
                <span className="truncate">{t('copilot.pin')}: {pinLabel}</span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  const next = langPref === 'auto' ? 'en' : langPref === 'en' ? 'hi' : 'auto';
                  setLangPref(next);
                }}
                className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1.5 text-[10px] font-semibold uppercase text-ds-text-tertiary hover:bg-ds-surface-sunken hover:text-ds-text-primary"
                title="Answer language — Auto matches how you write"
              >
                <Languages size={14} />
                {langPref === 'auto' ? (siteLang === 'hi' ? 'ऑटो' : 'Auto') : langPref === 'hi' ? 'हिंदी' : 'English'}
              </button>
              {canSpeak ? (
                <button
                  type="button"
                  onClick={() => {
                    if (speakReplies) stopSpeaking();
                    setSpeakingNow(false);
                    setSpeakReplies((v) => !v);
                  }}
                  className={`rounded-lg p-1.5 hover:bg-ds-surface-sunken ${
                    speakReplies ? 'text-ds-accent' : 'text-ds-text-tertiary hover:text-ds-text-primary'
                  }`}
                  title={speakReplies ? 'Read answers aloud: on' : 'Read answers aloud: off'}
                >
                  {speakReplies ? <Volume2 size={15} /> : <VolumeX size={15} />}
                </button>
              ) : null}
              <button
                type="button"
                onClick={resetChat}
                className="rounded-lg p-1.5 text-ds-text-tertiary hover:bg-ds-surface-sunken hover:text-ds-text-primary"
                title={t('copilot.newChat')}
                aria-label={t('copilot.newChat')}
              >
                <RotateCcw size={15} />
              </button>
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="rounded-lg p-1.5 text-ds-text-tertiary hover:bg-ds-surface-sunken hover:text-ds-text-primary"
                title={expanded ? t('copilot.shrink') : t('copilot.expand')}
                aria-label={expanded ? t('copilot.shrink') : t('copilot.expand')}
              >
                {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg p-1.5 text-ds-text-tertiary hover:bg-ds-surface-sunken hover:text-ds-text-primary"
                aria-label={t('copilot.close')}
                title={t('copilot.close')}
              >
                <X size={16} />
              </button>
            </div>
          </header>

          <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {messages.map((m, idx) => (
              <div
                key={`${m.role}-${idx}`}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[94%] rounded-2xl px-3 py-2 text-sm leading-6 ${
                    m.role === 'user'
                      ? 'bg-ds-accent text-white'
                      : 'bg-ds-surface-sunken text-ds-text-primary'
                  }`}
                >
                  <p className="whitespace-pre-wrap">
                    <InlineMarkdown text={m.greeting ? GREETING[siteLang] || GREETING.en : m.text} />
                    {m.streaming ? (
                      <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-ds-accent align-middle" />
                    ) : null}
                  </p>
                  {m.guardrailNote ? (
                    <p className="mt-1.5 rounded-lg bg-amber-500/10 px-2 py-1 text-[10px] leading-4 text-amber-700 dark:text-amber-400">
                      {m.guardrailNote}
                    </p>
                  ) : null}
                  {m.partial ? (
                    <p className="mt-1.5 text-[10px] leading-4 text-ds-text-tertiary">{t('detail.SomeLookupsWereStillRunningAskAgainForTheFullerPicture')}</p>
                  ) : null}
                  {m.role === 'assistant' && m.scoredLocation ? (
                    <details className="mt-2 text-xs">
                      <summary className="cursor-pointer font-semibold text-ds-accent">{t('copilot.evidence')}</summary>
                      <ScoreCard scored={m.scoredLocation} />
                    </details>
                  ) : null}
                  {m.role === 'assistant' && m.opportunities?.length ? (
                    <details className="mt-2 text-xs">
                      <summary className="cursor-pointer font-semibold text-ds-accent">{t('copilot.evidence')}</summary>
                      <OppList opportunities={m.opportunities} onFly={runAction} />
                    </details>
                  ) : null}
                  {m.terms?.length ? (
                    <div className="mt-2 space-y-1.5">
                      {m.terms.slice(0, 2).map((t) => (
                        <div
                          key={t.term}
                          className="rounded-lg border border-ds-border-subtle bg-ds-surface-raised p-2 text-[11px]"
                        >
                          <div className="flex items-center gap-1 font-semibold text-ds-text-primary">
                            <BookOpen size={11} className="text-ds-accent" />
                            {t.term}
                          </div>
                          <p className="mt-0.5 text-ds-text-secondary">{t.explanation}</p>
                          {t.why ? (
                            <p className="mt-0.5 text-ds-text-tertiary">{t.why}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {m.actions?.length ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {m.actions.slice(0, 3).map((a) => (
                        <button
                          key={`${a.type}-${a.label}`}
                          type="button"
                          onClick={() => runAction(a)}
                          title={a.hint || undefined}
                          className="inline-flex items-center gap-1 rounded-lg border border-ds-border-default bg-ds-surface-raised px-2 py-1 text-[11px] font-medium text-ds-accent hover:border-ds-accent"
                        >
                          <MapPin size={12} />
                          {a.label}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {m.proposals?.length ? (
                    <div className="mt-2 space-y-1">
                      {m.proposals.slice(0, 3).map((p) => (
                        <button
                          key={p.type}
                          type="button"
                          onClick={() => runProposal(p, idx)}
                          title={p.hint || undefined}
                          className="flex w-full items-center gap-1.5 rounded-lg border border-dashed border-ds-border-default bg-ds-surface-raised px-2 py-1.5 text-left text-[11px] font-medium text-ds-text-secondary hover:border-ds-accent hover:text-ds-accent"
                        >
                          <Check size={12} />
                          <span className="min-w-0 flex-1 truncate">
                            {p.confirm || p.label}
                          </span>
                          <span className="shrink-0 text-[9px] uppercase tracking-wide text-ds-text-tertiary">
                            {p.confirmLabel || t('copilot.confirm')}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {m.followUps?.length && idx === messages.length - 1 && !busy ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {m.followUps.map((s, i) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => submit(s)}
                          className="rounded-full border border-ds-border-subtle bg-ds-surface-raised px-2.5 py-1 text-[11px] text-ds-text-secondary hover:border-ds-accent hover:text-ds-accent"
                        >
                          {m.greeting ? starterLabels(siteLang, [s])?.[0] || s : m.followUpLabels?.[i] || s}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {m.actionNote ? (
                    <p className="mt-1.5 rounded-lg bg-ds-accent/10 px-2 py-1 text-[10px] leading-4 text-ds-accent">
                      {m.actionNote}
                    </p>
                  ) : null}
                  {m.actionReport ? (
                    <button
                      type="button"
                      onClick={() => downloadReport(m.actionReport.id, idx)}
                      className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-ds-accent px-3 py-1 text-[11px] font-semibold text-ds-accent hover:bg-ds-accent/10"
                    >
                      {t('copilot.downloadPdf')}
                    </button>
                  ) : null}
                  {m.disclaimer ? (
                    <p className="mt-2 text-[10px] leading-4 text-ds-text-tertiary">{m.disclaimer}</p>
                  ) : null}
                </div>
              </div>
            ))}
            {busy ? (
              <div className="flex items-center gap-2 text-xs text-ds-text-tertiary">
                <Loader2 size={14} className="animate-spin text-ds-accent" />
                {phaseLabel(phase, t)}
              </div>
            ) : null}
          </div>

          <form
            className="border-t border-ds-border-subtle px-3 py-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              submit(input);
            }}
          >
            <div className="flex items-end gap-2">
              <textarea
                ref={inputRef}
                value={input}
                rows={expanded ? 3 : 2}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    submit(input);
                  }
                }}
                placeholder={
                  recording
                    ? t('voice.ListeningTapTheSquareToFinish')
                    : t('copilot.placeholder')
                }
                className="min-w-0 flex-1 resize-none rounded-xl border border-ds-border-default bg-ds-surface-base px-3 py-2 text-sm text-ds-text-primary outline-none placeholder:text-ds-text-tertiary focus:border-ds-accent"
                disabled={busy || recording}
              />
              {canRecord ? (
                <button
                  type="button"
                  onClick={toggleRecording}
                  disabled={busy || transcribing}
                  className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition disabled:opacity-40 ${
                    recording
                      ? 'animate-pulse border-red-500 bg-red-500 text-white'
                      : 'border-ds-border-default bg-ds-surface-raised text-ds-accent hover:border-ds-accent'
                  }`}
                  aria-label={recording ? t('voice.StopRecording') : t('voice.AskWithYourVoice')}
                  title={recording ? t('voice.StopAndSend') : t('voice.AskWithYourVoice')}
                >
                  {transcribing ? (
                    <Loader2 size={16} className="animate-spin" />
                  ) : recording ? (
                    <Square size={14} />
                  ) : (
                    <Mic size={16} />
                  )}
                </button>
              ) : null}
              <button
                type="submit"
                disabled={busy || recording || !input.trim()}
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-ds-accent text-white disabled:opacity-40"
                aria-label="Send"
              >
                <Send size={16} />
              </button>
            </div>
            {voiceError ? (
              <p className="mt-1.5 text-[10px] leading-4 text-red-500">{voiceError}</p>
            ) : null}
            <div className="mt-1.5 flex items-center gap-2 text-[10px] text-ds-text-tertiary">
              <MessageCircle size={11} />
              {recording
                ? t('detail.RecordingSpeakNaturally')
                : transcribing
                  ? t('detail.ConvertingSpeechToText')
                  : speakingNow
                    ? t('detail.ReadingTheAnswerAloud')
                    : t('copilot.enterHint')}
            </div>
          </form>
        </motion.div>
      )}
      </AnimatePresence>
    </>
  );
}
