/**
 * Deterministic replies for Ask LOCATIUM, written the way a person at a property counter talks.
 *
 * Used for conversational turns (greeting, small talk, slot questions, definitions) where no
 * model is needed, and as the fallback whenever the model's narration is unavailable or fails
 * verification. Every string exists in English, Hindi (Devanagari) and Hinglish (Roman), and
 * every number comes from the grounding context — rounded the way people say it.
 *
 * Style: answer first, 2–5 short sentences, at most ~3 numbers, end with one question.
 */

const { HI_DISTRICTS } = require('./assistant-language.service');
const { affordableArea } = require('./assistant-budget.service');

const L = (lang, en, hi, hinglish) => (lang === 'hi' ? hi : lang === 'hinglish' ? hinglish : en);

const DISTRICT_HI = (() => {
  const map = {};
  for (const [hi, en] of HI_DISTRICTS) if (!map[en]) map[en] = hi;
  return map;
})();

function placeName(district, lang) {
  if (!district) return null;
  return lang === 'hi' ? DISTRICT_HI[district] || district : district;
}

/* ---------------- numbers, said out loud ---------------- */

function trimDecimal(n) {
  return String(Math.round(n * 10) / 10).replace(/\.0$/, '');
}

/** ₹2,00,00,000 → "₹2 crore" / "₹2 करोड़"; 14,730 → "₹15,000". */
function speakInr(value, lang) {
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) return null;
  if (v >= 1e7) return `₹${trimDecimal(v / 1e7)} ${L(lang, 'crore', 'करोड़', 'crore')}`;
  if (v >= 1e5) return `₹${trimDecimal(v / 1e5)} ${L(lang, 'lakh', 'लाख', 'lakh')}`;
  const rounded = v >= 10000 ? Number(v.toPrecision(2)) : v >= 1000 ? Math.round(v / 100) * 100 : Math.round(v);
  return `₹${rounded.toLocaleString('en-IN')}`;
}

function speakNumber(value) {
  const v = Number(value);
  if (!Number.isFinite(v)) return null;
  return Math.round(v).toLocaleString('en-IN');
}

function perSqYd(lang) {
  return L(lang, 'per sq yd', 'प्रति वर्ग गज', 'per gaj');
}

function sqYdWord(lang) {
  return L(lang, 'sq yd', 'वर्ग गज', 'gaj');
}

/* ---------------- purpose words ---------------- */

const PURPOSE_WORDS = {
  warehouse: { en: 'a warehouse', hi: 'गोदाम', hinglish: 'godown' },
  factory: { en: 'a factory', hi: 'फैक्ट्री', hinglish: 'factory' },
  shop: { en: 'a shop or office', hi: 'दुकान/ऑफिस', hinglish: 'shop/office' },
  home: { en: 'a home', hi: 'घर', hinglish: 'ghar' },
  farm: { en: 'farming', hi: 'खेती', hinglish: 'kheti' },
};

function purposeWord(purpose, lang) {
  const p = PURPOSE_WORDS[purpose];
  return p ? p[lang] || p.en : null;
}

/* ---------------- greeting & small talk ---------------- */

function greeting(state = {}, lang, casual) {
  const remembered = state.budgetInr || state.purpose;
  if (remembered) {
    const bits = [purposeWord(state.purpose, lang), state.budgetInr ? speakInr(state.budgetInr, lang) : null].filter(Boolean).join(', ');
    return L(lang,
      `Welcome back! We were looking at ${bits}. Shall we pick up from there?`,
      `फिर से स्वागत है! हम ${bits} के हिसाब से ज़मीन देख रहे थे। वहीं से आगे बढ़ें?`,
      `Welcome back! Hum ${bits} ke hisaab se zameen dekh rahe the. Wahin se aage badhein?`);
  }
  if (casual) {
    return L(lang,
      'Hey! I help people find and check land in Haryana. What are you after — a plot to check, or options within a budget?',
      'अरे, नमस्ते! मैं हरियाणा में ज़मीन ढूँढने और परखने में मदद करता हूँ। कोई प्लॉट देखना है, या बजट के हिसाब से विकल्प चाहिए?',
      'Hey! Main Haryana mein zameen dhoondhne aur check karne mein help karta hoon. Koi plot dekhna hai, ya budget ke hisaab se options chahiye?');
  }
  return L(lang,
    'Hi! I can help you find land in Haryana or check a plot you have in mind. Are you looking at a specific place, or exploring options within a budget?',
    'नमस्ते! मैं हरियाणा में ज़मीन ढूँढने या किसी प्लॉट को परखने में मदद कर सकता हूँ। कोई खास जगह देख रहे हैं, या बजट के हिसाब से विकल्प चाहिए?',
    'Namaste! Main Haryana mein zameen dhoondhne ya kisi plot ko check karne mein help kar sakta hoon. Koi khaas jagah dekh rahe ho, ya budget ke hisaab se options chahiye?');
}

function smalltalk(kind, lang, casual) {
  switch (kind) {
    case 'thanks':
      return casual
        ? L(lang, 'Anytime! Want to look at anything else?', 'कोई बात नहीं! और कुछ देखना है?', 'Koi baat nahi bhai! Aur kuch dekhna hai?')
        : L(lang, 'You’re welcome! Is there anything else you’d like to check?', 'आपका स्वागत है! कुछ और देखना चाहेंगे?', 'Welcome! Kuch aur check karna hai?');
    case 'how_are_you':
      return casual
        ? L(lang, 'All good! Ready when you are — shall we look at some land?', 'सब बढ़िया! बताइए, कुछ ज़मीन देखें?', 'Sab badhiya bro! Chalo, kuch zameen dekhein?')
        : L(lang, 'I’m doing well, thank you! Shall we look at some land for you?', 'मैं ठीक हूँ, धन्यवाद! आपके लिए कुछ ज़मीन देखें?', 'Main theek hoon, thanks! Aapke liye kuch zameen dekhein?');
    case 'who':
      return L(lang,
        'I’m Locatium’s land assistant: I check places and find options in Haryana using our map data. What are you looking for?',
        'मैं Locatium का ज़मीन सहायक हूँ — हमारे नक्शे के डेटा से हरियाणा में जगहें परखता और विकल्प ढूँढता हूँ। आप क्या ढूँढ रहे हैं?',
        'Main Locatium ka land assistant hoon — hamare map data se Haryana mein jagah check karta hoon aur options dhoondhta hoon. Aap kya dhoondh rahe ho?');
    case 'bye':
      return L(lang, 'Take care! Come back anytime you want to check a plot.', 'ध्यान रखिए! जब भी कोई प्लॉट देखना हो, आ जाइए।', 'Take care! Jab bhi koi plot check karna ho, aa jana.');
    case 'ack':
      return L(lang, 'Great. What would you like to do next?', 'ठीक है। आगे क्या देखें?', 'Theek hai. Aage kya dekhein?');
    default:
      return casual
        ? L(lang, 'Ha, that’s outside my lane — I only know land in Haryana. Want to look at some plots or prices?', 'हा, यह मेरे बस का नहीं — मैं सिर्फ़ हरियाणा की ज़मीन जानता हूँ। कुछ प्लॉट या भाव देखें?', 'Haha, ye mera area nahi hai bro — main sirf Haryana ki zameen jaanta hoon. Kuch plots ya rates dekhein?')
        : L(lang, 'That’s outside what I can help with — I focus on land in Haryana. Would you like to check a place or see options for your budget?', 'इसमें मैं मदद नहीं कर पाऊँगा — मैं हरियाणा में ज़मीन से जुड़ी बातों में मदद करता हूँ। कोई जगह परखें या बजट के हिसाब से विकल्प देखें?', 'Isme main help nahi kar paunga — main Haryana mein zameen ke baare mein help karta hoon. Koi jagah check karein ya budget ke hisaab se options dekhein?');
  }
}

/* ---------------- slot questions ---------------- */

function askSlot(slot, state = {}, lang) {
  const budget = state.budgetInr ? speakInr(state.budgetInr, lang) : null;
  const place = placeName(state.district, lang);
  const purpose = purposeWord(state.purpose, lang);
  if (slot === 'purpose') {
    const ack = budget
      ? L(lang, `Got it, a budget of ${budget}.`, `ठीक है, ${budget} का बजट है।`, `Theek hai, ${budget} ka budget hai.`)
      : place
        ? L(lang, `Sure, ${place}.`, `ठीक है, ${place}।`, `Theek hai, ${place}.`)
        : L(lang, 'Sure.', 'ठीक है।', 'Theek hai.');
    const q = place
      ? L(lang, 'What do you need the land for — a home plot, a shop or office, or a factory or warehouse?', 'ज़मीन किस काम के लिए चाहिए — रहने के लिए प्लॉट, दुकान/ऑफिस, या फैक्ट्री/गोदाम?', 'Zameen kis kaam ke liye chahiye — rehne ke liye plot, shop/office, ya factory/godown?')
      : L(lang, 'What do you need the land for — a home plot, a shop or office, or a factory or warehouse — and is there a city you prefer?', 'ज़मीन किस काम के लिए चाहिए — रहने के लिए प्लॉट, दुकान/ऑफिस, या फैक्ट्री/गोदाम — और कोई शहर पसंद है?', 'Zameen kis kaam ke liye chahiye — rehne ke liye plot, shop/office, ya factory/godown — aur koi shehar pasand hai?');
    return `${ack} ${q}`;
  }
  if (slot === 'budget') {
    const what = [purpose, place ? L(lang, `near ${place}`, `${place} के पास`, `${place} ke paas`) : null].filter(Boolean).join(' ');
    const ack = what
      ? L(lang, `Sounds good — ${what}.`, `बढ़िया — ${what}।`, `Badhiya — ${what}.`)
      : L(lang, 'Sounds good.', 'बढ़िया।', 'Badhiya.');
    return `${ack} ${L(lang, 'Roughly what budget do you have in mind?', 'आपका बजट लगभग कितना है?', 'Aapka budget lagbhag kitna hai?')}`;
  }
  // pin
  return L(lang,
    'Which place should I check? Drop a pin on the map, or tell me the village, sector or district name.',
    'किस जगह की बात कर रहे हैं? नक्शे पर पिन लगा दें, या गाँव, सेक्टर या ज़िले का नाम बता दें।',
    'Kaunsi jagah check karun? Map par pin laga do, ya gaon, sector ya district ka naam bata do.');
}

/* ---------------- definitions ---------------- */

function explainTerms(terms = [], lang) {
  const t = terms[0];
  if (!t) return null;
  const name = L(lang, t.term, t.termHi || t.term, t.term);
  const body = L(lang, `${t.en} ${t.why}`, t.hi, t.hl || t.en);
  const q = L(lang,
    'Would you like me to show it for a place you’re considering?',
    'क्या किसी जगह के लिए यह देखकर बताऊँ?',
    'Kisi jagah ke liye ye dekh ke batau?');
  const means = L(lang, ' is ', ' का मतलब है — ', ' ka matlab hai — ');
  const lead = lang === 'en' ? body.charAt(0).toLowerCase() + body.slice(1) : body;
  return `${name}${means}${lead} ${q}`;
}

/* ---------------- options ---------------- */

/** One short reason per option, in words, from fields the data actually has. */
function optionReason(zone, index, lang) {
  const reasons = [];
  if (index === 0) reasons.push(L(lang, 'the top score in our ranking', 'हमारी रैंकिंग में सबसे ऊपर', 'hamari ranking mein sabse upar'));
  if (zone.zoneType === 'government') reasons.push(L(lang, 'a government industrial estate, so paperwork is usually cleaner', 'सरकारी औद्योगिक इलाका, तो कागज़ आमतौर पर साफ़ रहते हैं', 'sarkari industrial estate, toh kaagaz usually saaf rehte hain'));
  else if (zone.availability === 'available') reasons.push(L(lang, 'plots are marked available', 'प्लॉट उपलब्ध दिख रहे हैं', 'plots available dikh rahe hain'));
  else if (Number(zone.utilityReadiness) >= 70) reasons.push(L(lang, 'power and water look ready', 'बिजली-पानी तैयार दिखते हैं', 'bijli-paani ready dikhte hain'));
  return reasons.slice(0, 1)[0] || L(lang, 'a reasonable match for your needs', 'आपकी ज़रूरत से ठीक मेल', 'aapki zaroorat se theek match');
}

function optionPrice(zone, lang) {
  const lv = zone.landValue || {};
  const rate = lv.estimatedPerSqYardInr || lv.circleRatePerSqYardInr;
  if (!rate) return L(lang, 'we don’t have a firm price here yet', 'यहाँ का पक्का भाव अभी हमारे पास नहीं है', 'yahan ka pakka rate abhi nahi hai');
  const said = `${L(lang, 'around', 'करीब', 'karib')} ${speakInr(rate, lang)} ${perSqYd(lang)}`;
  const weak = !lv.estimatedPerSqYardInr || /low/i.test(String(lv.confidence || ''));
  return weak ? `${said} ${L(lang, '(rough estimate)', '(मोटा अंदाज़ा)', '(rough andaaza)')}` : said;
}

function options(context, lang) {
  const zones = (context.opportunities || []).slice(0, 3);
  if (!zones.length) return null;
  const budget = context.budgetInr ? speakInr(context.budgetInr, lang) : null;
  const purpose = purposeWord(context.purpose, lang);
  const place = placeName(context.district, lang);
  const where = place ? L(lang, ` near ${place}`, ` ${place} के पास`, ` ${place} ke paas`) : '';
  const forWhat = purpose ? L(lang, ` for ${purpose}`, ` ${purpose} के लिए`, ` ${purpose} ke liye`) : '';

  let intro;
  if (context.budgetRelaxed && budget) {
    intro = L(lang,
      `Nothing in our records fits within ${budget}${where}, so here are the closest options:`,
      `${budget} के अंदर${where} हमारे रिकॉर्ड में कुछ पक्का नहीं मिला, तो ये सबसे करीबी विकल्प हैं:`,
      `${budget} ke andar${where} records mein kuch pakka nahi mila, toh ye sabse kareeb options hain:`);
  } else {
    intro = L(lang,
      `${budget ? `With ${budget}, here` : 'Here'} are ${zones.length} options${forWhat}${where} from our data:`,
      `${budget ? `${budget} में` : ''}${forWhat}${where} हमारे डेटा में ये ${zones.length} विकल्प ठीक लगते हैं:`.trim(),
      `${budget ? `${budget} mein` : ''}${forWhat}${where} hamare data mein ye ${zones.length} options theek lagte hain:`.trim());
  }

  const stop = lang === 'hi' ? '।' : '.';
  const lines = zones.map((z, i) => `${i + 1}. ${z.name} — ${optionReason(z, i, lang)}, ${optionPrice(z, lang)}${stop}`);

  const parts = [intro, ...lines];
  const top = zones[0];
  const afford = context.budgetInr && !context.budgetRelaxed ? affordableArea(context.budgetInr, top.landValue) : null;
  if (afford) {
    const area = afford.max
      ? `${speakNumber(afford.min.spokenSqYd)}–${speakNumber(afford.max.spokenSqYd)}`
      : speakNumber(afford.min.spokenSqYd);
    parts.push(L(lang,
      `At #1’s rate, after stamp duty (the government tax paid at registry) and fees, your budget gets roughly ${area} ${sqYdWord(lang)}.`,
      `#1 के भाव पर, स्टांप ड्यूटी (रजिस्ट्री पर लगने वाला सरकारी टैक्स) और फ़ीस जोड़कर, इस बजट में लगभग ${area} ${sqYdWord(lang)} मिल सकता है।`,
      `#1 ke rate par, stamp duty (registry par lagne wala sarkari tax) aur fees jodke, is budget mein lagbhag ${area} ${sqYdWord(lang)} mil sakta hai.`));
  }
  parts.push(L(lang,
    'Shall I show #1 on the map, or look at its risks first?',
    'क्या #1 को नक्शे पर दिखाऊँ, या पहले उसके जोखिम देखें?',
    '#1 ko map par dikhaun, ya pehle uske risks dekhein?'));
  return parts.join('\n');
}

function noOptions(context, lang) {
  if (context.partial) {
    return L(lang,
      'The search is taking longer than usual and nothing verified has come back yet. Shall I try again with the same details?',
      'खोज में सामान्य से ज़्यादा समय लग रहा है और अभी कोई पक्का विकल्प नहीं मिला। इन्हीं बातों के साथ फिर से देखूँ?',
      'Search mein zyada time lag raha hai aur abhi koi pakka option nahi mila. Same details ke saath phir try karun?');
  }
  return L(lang,
    'I couldn’t find anything in our records that matches all of that. Would you like to widen the area or adjust the budget?',
    'इन सब शर्तों से मेल खाता कुछ हमारे रिकॉर्ड में नहीं मिला। इलाका थोड़ा बढ़ाएँ या बजट बदलें?',
    'In sab conditions se match karta kuch records mein nahi mila. Area thoda badhayein ya budget badlein?');
}

/* ---------------- a pinned place ---------------- */

const COMPONENT_WORDS = {
  infrastructure: {
    good: { en: 'roads and basic infrastructure nearby are good', hi: 'आसपास सड़क और बुनियादी सुविधाएँ अच्छी हैं', hinglish: 'aas-paas road aur basic suvidhayein achhi hain' },
    bad: { en: 'infrastructure around it is thin', hi: 'आसपास बुनियादी सुविधाएँ कम हैं', hinglish: 'aas-paas suvidhayein kam hain' },
  },
  accessibility: {
    good: { en: 'it is well connected', hi: 'यहाँ पहुँचना आसान है', hinglish: 'yahan pahunchna aasaan hai' },
    bad: { en: 'getting there is not easy', hi: 'यहाँ तक पहुँच थोड़ी मुश्किल है', hinglish: 'yahan tak pahunch thodi mushkil hai' },
  },
  environmentalRisk: {
    good: { en: 'there are few environmental red flags', hi: 'पर्यावरण से जुड़ी अड़चनें कम दिखती हैं', hinglish: 'environment wali dikkatein kam dikhti hain' },
    bad: { en: 'there may be environmental issues (flood, forest or air) to check', hi: 'बाढ़, जंगल या हवा जैसी पर्यावरणीय अड़चनें जाँचनी होंगी', hinglish: 'flood, jungle ya hawa jaisi environment dikkatein check karni hongi' },
  },
  zoneCompatibility: {
    good: { en: 'the zoning fits this use', hi: 'ज़मीन का ज़ोन इस काम के लिए ठीक है', hinglish: 'zoning is kaam ke liye theek hai' },
    bad: { en: 'the zoning may not allow this use without permission', hi: 'इस काम के लिए ज़ोन बदलवाने की अनुमति लग सकती है', hinglish: 'is kaam ke liye zone change ki permission lag sakti hai' },
  },
};

function verdictWord(score, lang) {
  if (score >= 70) return L(lang, 'a good spot', 'अच्छी जगह', 'achhi jagah');
  if (score >= 50) return L(lang, 'a decent spot, with some trade-offs', 'ठीक-ठाक जगह', 'theek-thaak jagah');
  return L(lang, 'a weak spot for this use', 'इस काम के लिए कमज़ोर जगह', 'is kaam ke liye kamzor jagah');
}

function pinVerdict(context, lang) {
  const s = context.scoredLocation;
  if (!s || s.overallScore == null) return null;
  const score = Math.round(Number(s.overallScore));
  const first = L(lang,
    `It’s ${verdictWord(score, lang)} — it scores ${score}/100 in our check.`,
    `यह ${verdictWord(score, lang)} है — हमारी जाँच में इसका स्कोर ${score}/100 है।`,
    `Ye ${verdictWord(score, lang)} hai — hamari jaanch mein iska score ${score}/100 hai.`);
  const parts = [first];

  const comps = Object.entries(s.scores || {})
    .filter(([k, v]) => COMPONENT_WORDS[k === 'zoneSuitability' ? 'zoneCompatibility' : k] && Number.isFinite(Number(v)))
    .map(([k, v]) => [k === 'zoneSuitability' ? 'zoneCompatibility' : k, Number(v)])
    .sort((a, b) => b[1] - a[1]);
  const highway = s.distancesKm?.highway;
  const reasons = [];
  if (highway != null) {
    const km = Number(highway) < 10 ? trimDecimal(Number(highway)) : String(Math.round(Number(highway)));
    if (Number(highway) < 0.5) reasons.push(L(lang, 'it sits right next to a highway', 'यह हाईवे के बिल्कुल पास है', 'ye highway ke bilkul paas hai'));
    else reasons.push(L(lang, `the highway is about ${km} km away`, `हाईवे करीब ${km} किमी दूर है`, `highway karib ${km} km door hai`));
  } else if (comps[0] && comps[0][1] >= 60) {
    reasons.push(COMPONENT_WORDS[comps[0][0]].good[lang] || COMPONENT_WORDS[comps[0][0]].good.en);
  }
  const weakest = comps[comps.length - 1];
  if (weakest && weakest[1] < 60) reasons.push(COMPONENT_WORDS[weakest[0]].bad[lang] || COMPONENT_WORDS[weakest[0]].bad.en);
  if (reasons.length === 2) {
    parts.push(L(lang, `On the plus side ${reasons[0]}, but ${reasons[1]}.`, `अच्छी बात यह कि ${reasons[0]}, पर ${reasons[1]}।`, `Achhi baat ye ki ${reasons[0]}, par ${reasons[1]}.`));
  } else if (reasons.length === 1) {
    parts.push(L(lang, `${capitalize(reasons[0])}.`, `${reasons[0]}।`, `${capitalize(reasons[0])}.`));
  }

  const lv = s.landValue || {};
  const rate = lv.estimatedPerSqYardInr;
  if (rate) {
    const weak = /low/i.test(String(lv.confidence || ''));
    parts.push(weak
      ? L(lang, `We don’t have a firm recent price for this area; our rough estimate is ${speakInr(rate, lang)} ${perSqYd(lang)}.`, `इस इलाके का ताज़ा भाव हमारे पास पक्का नहीं है, अंदाज़ा ${speakInr(rate, lang)} ${perSqYd(lang)} है।`, `Is area ka taaza rate pakka nahi hai, andaaza ${speakInr(rate, lang)} ${perSqYd(lang)} hai.`)
      : L(lang, `Land here is around ${speakInr(rate, lang)} ${perSqYd(lang)}.`, `यहाँ ज़मीन करीब ${speakInr(rate, lang)} ${perSqYd(lang)} है।`, `Yahan zameen karib ${speakInr(rate, lang)} ${perSqYd(lang)} hai.`));
  }
  parts.push(L(lang, 'Want to see the risks, or the full cost of buying here?', 'अब जोखिम देखें या यहाँ खरीदने का पूरा खर्च?', 'Ab risks dekhein ya yahan khareedne ka poora kharcha?'));
  return parts.join(' ');
}

function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** The question a reply should end on when the narration forgot one. */
function closingQuestion(context, lang) {
  if (context.opportunities?.length) return L(lang, 'Shall I show #1 on the map?', 'क्या #1 को नक्शे पर दिखाऊँ?', '#1 ko map par dikhaun?');
  if (context.scoredLocation) return L(lang, 'Want to see the risks or the full cost next?', 'अब जोखिम देखें या पूरा खर्च?', 'Ab risks dekhein ya poora kharcha?');
  return L(lang, 'What would you like to look at next?', 'आगे क्या देखना चाहेंगे?', 'Aage kya dekhna chahoge?');
}

/**
 * The conversational reply for this turn, or null when the legacy long-form fallback should
 * handle it (diligence, policy, compare and other data-heavy answers).
 */
function compose(context = {}) {
  const lang = context.replyLanguage || 'en';
  const d = context.dialogue || {};
  const state = d.state || {};
  if (d.act === 'greeting') return greeting(state, lang, d.casual);
  if (d.act === 'smalltalk') return smalltalk(d.smalltalk, lang, d.casual);
  if (d.act === 'explain_term' && context.glossary?.length) return explainTerms(context.glossary, lang);
  if (d.ask) return askSlot(d.ask, state, lang);
  if (context.primaryIntent === 'diligence' || context.primaryIntent === 'compare' || context.primaryIntent === 'policy') return null;
  if (context.opportunities?.length && (d.route === 'search' || context.intents?.includes('opportunities'))) {
    return options({ ...context, purpose: state.purpose }, lang);
  }
  if (d.route === 'search' || (context.intents?.includes('opportunities') && !context.scoredLocation)) {
    if (!context.opportunities?.length) return noOptions(context, lang);
  }
  if (context.scoredLocation && (d.route === 'score' || ['score', 'nearby', 'land'].includes(context.primaryIntent))) {
    return pinVerdict(context, lang);
  }
  return null;
}

/** Up to three chips for the current step, written in the reply language (they are sent back as-is). */
function chips(context = {}) {
  const lang = context.replyLanguage || 'en';
  const d = context.dialogue || {};
  if (d.ask === 'purpose') {
    return [
      L(lang, 'A plot for a home', 'रहने के लिए प्लॉट', 'Ghar ke liye plot'),
      L(lang, 'A shop or office', 'दुकान या ऑफिस', 'Shop ya office'),
      L(lang, 'A factory or warehouse', 'फैक्ट्री या गोदाम', 'Factory ya godown'),
    ];
  }
  if (d.ask === 'budget') {
    return [
      L(lang, 'Around 50 lakh', 'करीब 50 लाख', 'Karib 50 lakh'),
      L(lang, 'Around 1 crore', 'करीब 1 करोड़', 'Karib 1 crore'),
      L(lang, 'Around 5 crore', 'करीब 5 करोड़', 'Karib 5 crore'),
    ];
  }
  if (d.ask === 'pin') return [];
  if (d.act === 'greeting' || d.act === 'help') {
    return [
      L(lang, 'I have ₹2 crore — where should I look?', 'मेरे पास 2 करोड़ हैं, कहाँ देखूँ?', 'Mere paas 2 crore hain, kahan dekhun?'),
      L(lang, 'What is a circle rate?', 'सर्कल रेट क्या होता है?', 'Circle rate kya hota hai?'),
    ];
  }
  if (d.act === 'smalltalk' || d.act === 'explain_term') return [];
  if (context.opportunities?.length) {
    return [
      L(lang, 'What are the risks on #1?', '#1 के जोखिम क्या हैं?', '#1 ke risks kya hain?'),
      L(lang, 'Too expensive — show cheaper', 'बहुत महँगा — सस्ते विकल्प दिखाओ', 'Bahut mehenga — saste options dikhao'),
      L(lang, 'Compare #1 and #2', '#1 और #2 की तुलना करो', '#1 aur #2 compare karo'),
    ];
  }
  if (context.scoredLocation) {
    return [
      L(lang, 'What are the risks here?', 'यहाँ जोखिम क्या हैं?', 'Yahan risks kya hain?'),
      L(lang, 'Land price band here', 'यहाँ ज़मीन की कीमत का दायरा', 'Yahan land price band'),
    ];
  }
  return null;
}

module.exports = {
  compose,
  chips,
  closingQuestion,
  speakInr,
  speakNumber,
  askSlot,
  greeting,
  smalltalk,
  pinVerdict,
  options,
  explainTerms,
};
