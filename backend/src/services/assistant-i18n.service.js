/**
 * Hindi labels for everything the copilot shows besides its answer: action buttons,
 * confirm prompts, follow-up chips and the disclaimer.
 *
 * Follow-up chips keep their English text as the query that is sent back (the intent
 * matcher is tuned on it); only the visible label is translated, via `followUpLabels`.
 */

const ACTION_HI = {
  flyTo: { label: 'नक्शे पर दिखाएँ' },
  highlightOpportunities: { label: 'सबसे अच्छे विकल्प नक्शे पर दिखाएँ' },
  toggleLayer: { label: 'नक्शे की परत दिखाएँ' },
  openInvestor: { label: 'ज़मीन खोज खोलें' },
  openAnalysis: { label: 'विश्लेषण खोलें' },
  applyFilters: { label: 'ये फ़िल्टर लगाएँ' },
  compareZones: { label: 'साथ-साथ तुलना करें' },
  explainTerm: { label: 'इस शब्द का मतलब' },
  explainScore: { label: 'स्कोर कैसे बना?' },
  tour: { label: 'घुमाकर दिखाएँ' },
  downloadCsv: { label: 'सूची डाउनलोड करें (CSV)' },
  overlayFacilityGap: { label: 'अस्पताल/स्कूल की कमी दिखाएँ' },
  showLandBand: { label: 'ज़मीन की कीमत का दायरा दिखाएँ' },
  openFacilities: { label: 'पास की सुविधाएँ खोजें' },
  copyEmbed: { label: 'एम्बेड लिंक कॉपी करें' },
  openReports: { label: 'रिपोर्ट खोलें' },
  addToPipeline: { label: 'मेरी सूची में जोड़ें', confirm: 'यह जगह अपनी डील सूची में जोड़ें?' },
  addToPortfolio: { label: 'पोर्टफ़ोलियो में सेव करें', confirm: 'यह जगह अपने पोर्टफ़ोलियो में सेव करें?' },
  saveSearch: { label: 'यह खोज सेव करें', confirm: 'इन फ़िल्टर को नाम देकर सेव करें?' },
  createAlert: { label: 'बदलाव पर सूचना दें', confirm: 'मिलती-जुलती जगहें बदलने पर आपको ईमेल करें?' },
  generateReport: { label: 'PDF रिपोर्ट बनाएँ', confirm: 'इस जगह की PDF रिपोर्ट बनाएँ?' },
  emailReport: { label: 'यह रिपोर्ट मुझे ईमेल करें', confirm: 'यह रिपोर्ट आपके ईमेल पर भेजें?' },
};

const FOLLOW_UP_HI = {
  'What are the risks on #1?': '#1 के जोखिम क्या हैं?',
  'What are the risks here?': 'यहाँ जोखिम क्या हैं?',
  'Too expensive — show cheaper': 'बहुत महँगा — सस्ते विकल्प दिखाएँ',
  'Walk me through diligence': 'जाँच-पड़ताल के कदम बताइए',
  'Add #1 to pipeline': '#1 को सूची में जोड़ें',
  'Land price band here': 'यहाँ ज़मीन की कीमत का दायरा',
  'What is missing nearby — hospitals and schools?': 'पास में क्या कमी है — अस्पताल और स्कूल?',
  'Generate a PDF for #1': '#1 की PDF बनाएँ',
  'Score this site for industry': 'इस जगह को उद्योग के लिए स्कोर करें',
  'Best industrial in Gurugram under 5 crore': 'गुरुग्राम में 5 करोड़ से कम में सबसे अच्छी औद्योगिक जगह',
  'I am new — how does this work?': 'मैं नया हूँ — यह कैसे काम करता है?',
  'What should I do after I like a zone?': 'कोई इलाका पसंद आने के बाद क्या करूँ?',
};

const DISCLAIMER = {
  en: 'Based on LOCATIUM’s data — please verify with official records before you decide.',
  hi: 'LOCATIUM के डेटा पर आधारित — फ़ैसले से पहले सरकारी रिकॉर्ड से ज़रूर जाँचें।',
  hinglish: 'LOCATIUM ke data par based — decide karne se pehle sarkari records se zaroor check karein.',
};

/** Hinglish button labels; zone names are kept as the data spells them. */
const ACTION_HINGLISH = {
  flyTo: { label: 'Map par dikhao' },
  highlightOpportunities: { label: 'Top options map par dikhao' },
  openInvestor: { label: 'Land search kholo' },
  openAnalysis: { label: 'Poori details kholo' },
  addToPipeline: { label: 'Meri list mein jodo', confirm: 'Ye jagah apni list mein jodein?' },
  saveSearch: { label: 'Ye search save karo', confirm: 'In filters ko save karein?' },
  createAlert: { label: 'Badlav par alert do', confirm: 'Milti-julti jagah badalne par email karein?' },
  generateReport: { label: 'PDF report banao', confirm: 'Is jagah ki PDF report banayein?' },
  emailReport: { label: 'Report email karo', confirm: 'Ye report aapke email par bhejein?' },
};

const FOLLOW_UP_HINGLISH = {
  'What are the risks on #1?': '#1 ke risks kya hain?',
  'What are the risks here?': 'Yahan risks kya hain?',
  'Too expensive — show cheaper': 'Bahut mehenga — saste options dikhao',
  'Walk me through diligence': 'Jaanch ke steps batao',
  'Add #1 to pipeline': '#1 ko list mein jodo',
  'Land price band here': 'Yahan land price band',
  'What is missing nearby — hospitals and schools?': 'Paas mein kya kami hai — hospital aur school?',
  'Generate a PDF for #1': '#1 ki PDF banao',
  'Score this site for industry': 'Is jagah ko industry ke liye score karo',
  'Best industrial in Gurugram under 5 crore': 'Gurugram mein 5 crore ke andar best industrial',
  'I am new — how does this work?': 'Main naya hoon — ye kaise kaam karta hai?',
  'What should I do after I like a zone?': 'Koi area pasand aaye toh aage kya karun?',
};

function localizeAction(action, lang) {
  if (!action) return action;
  if (lang === 'hinglish') {
    const hl = ACTION_HINGLISH[action.type];
    if (!hl) return action;
    const name = action.params?.name || action.name;
    const label = action.type === 'flyTo' && name && !/^(Selected site|Scored location)$/.test(name) ? `${name} map par dikhao` : hl.label;
    return { ...action, label, confirm: action.confirm ? hl.confirm || action.confirm : action.confirm };
  }
  if (lang !== 'hi') return action;
  const hi = ACTION_HI[action.type];
  if (!hi) return action;
  const name = action.params?.name;
  const label = action.type === 'flyTo' && name && name !== 'Selected site' ? `${name} नक्शे पर दिखाएँ` : hi.label;
  return { ...action, label, confirm: action.confirm ? hi.confirm || action.confirm : action.confirm, confirmLabel: 'पक्का करें' };
}

/** Adds Hindi display text to a copilot turn without changing what the chips send. */
function localizeTurn(envelope, lang) {
  if (!envelope) return envelope;
  const followUps = Array.isArray(envelope.followUps) ? envelope.followUps : [];
  // The disclaimer is shown once per session; the envelope decides whether it is due.
  const disclaimer = envelope.disclaimer ? DISCLAIMER[lang] || DISCLAIMER.en : null;
  if (lang !== 'hi' && lang !== 'hinglish') {
    return { ...envelope, disclaimer, followUpLabels: followUps };
  }
  const chipMap = lang === 'hi' ? FOLLOW_UP_HI : FOLLOW_UP_HINGLISH;
  return {
    ...envelope,
    disclaimer,
    mapActions: (envelope.mapActions || []).map((a) => localizeAction(a, lang)),
    actionProposals: (envelope.actionProposals || []).map((a) => localizeAction(a, lang)),
    followUpLabels: followUps.map((f) => chipMap[f] || f),
  };
}

module.exports = { localizeTurn, localizeAction, DISCLAIMER, ACTION_HI, ACTION_HINGLISH, FOLLOW_UP_HI, FOLLOW_UP_HINGLISH };
