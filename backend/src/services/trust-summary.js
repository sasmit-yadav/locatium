/**
 * Turns gatherTrustFacts() output into short buyer-facing lines ("Official checks") plus an
 * honest "What we don't know" list, in English or Hindi. Every line names its source and
 * when we last read it. Wording stays cautious: a register match is "found on", an
 * insolvency name match is a "possible match", and an absence is never called proof.
 */
const { freshness } = require('./trust-facts.service');
const { districtKey } = require('../utils/district-names');

const GW_WORD = {
  en: { safe: 'safe', semi_critical: 'semi-critical', critical: 'critical', over_exploited: 'over-exploited', saline: 'saline' },
  hi: { safe: 'सुरक्षित', semi_critical: 'अर्ध-गंभीर', critical: 'गंभीर', over_exploited: 'अति-दोहित', saline: 'खारा' },
};

const fmtDate = (iso, L) => {
  if (!iso) return '';
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(L === 'hi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

const T = {
  en: {
    licValid: (no, d) => `Inside a DTCP-licensed colony (licence ${no}), licence valid till ${d}`,
    licCompleted: (no) => `Inside a DTCP-licensed colony (licence ${no}) that has a completion certificate`,
    licLapsed: (no, d) => `Colony licence ${no} validity ended on ${d} — ask the developer for the renewal letter`,
    licNoDate: (no) => `Inside a DTCP-licensed colony (licence ${no}); validity date not shown on the register`,
    licMissing: (no) => `Colony licence ${no} was not found on the DTCP register — verify it with DTCP before paying`,
    licNone: 'Not inside any DTCP-licensed colony on our map. If a dealer calls it a colony, ask for the licence number.',
    licUnchecked: (no) => `Our map shows a DTCP colony licence here (${no}). Check its validity on the DTCP licence register.`,
    licOc: 'Occupation certificate (OC) issued for part of the colony',
    ibbi: (c, type, d) =>
      `Possible match: the developer name matches “${c}”, which has an IBBI ${type === 'liquidation' ? 'liquidation' : 'insolvency'} notice (${d}). Check on IBBI before paying.`,
    regFound: (n, v) => `${n} ${n === 1 ? 'colony' : 'colonies'} in ${v} ${n === 1 ? 'was' : 'were'} regularised by DTCP — check that your khasra number is in the list`,
    regNone: (v) => `No DTCP-regularised colony found for ${v}. An unlicensed colony here may be unauthorised.`,
    regApprox: 'Village matched by similar spelling',
    gw: (b, c) => `Groundwater: ${b} block is ${c} (CGWB 2025)`,
    gwHard: 'A new borewell may need permission and water may be deep',
    seis: (z) => `Earthquake zone ${z} (BMTPC hazard map)`,
    seisNote: 'Buildings should follow the IS 1893 earthquake code for this zone',
    rera: 'Buying in a project or plotted colony? Check that it is registered with Haryana RERA',
    reraDetail: 'Search the project name on the RERA list. If it is not there, ask why.',
    src: 'Source',
    checked: 'checked',
    unknown: {
      owner: 'Who owns this land and whether the seller is the recorded owner — check the Jamabandi (nakal) and mutation',
      loans: 'Loans or mortgages on the land — check registration records and ask the bank',
      court: 'Court cases or stays on this khasra — check the court-case search on Jamabandi',
      acquisition: 'Government acquisition notices for this exact khasra — ask the Tehsil / Revenue office',
      zoning: 'The exact land use of this plot in the Development Plan — check the DTCP plan',
      lic: 'Whether this plot is inside a licensed colony — our colony map may be incomplete',
      licReg: 'Whether this colony licence is still valid — the DTCP register is not loaded yet',
      ibbi: 'Whether the developer faces insolvency — search the developer name on IBBI',
      gw: 'Groundwater status for this block',
      seis: 'Earthquake zone for this district (not yet verified)',
    },
  },
  hi: {
    licValid: (no, d) => `DTCP से लाइसेंस वाली कॉलोनी के अंदर (लाइसेंस ${no}), लाइसेंस ${d} तक मान्य`,
    licCompleted: (no) => `DTCP से लाइसेंस वाली कॉलोनी के अंदर (लाइसेंस ${no}), जिसे कम्प्लीशन सर्टिफ़िकेट मिल चुका है`,
    licLapsed: (no, d) => `कॉलोनी लाइसेंस ${no} की वैधता ${d} को ख़त्म हो गई — डेवलपर से नवीनीकरण पत्र माँगें`,
    licNoDate: (no) => `DTCP से लाइसेंस वाली कॉलोनी के अंदर (लाइसेंस ${no}); रजिस्टर में वैधता तारीख़ नहीं है`,
    licMissing: (no) => `कॉलोनी लाइसेंस ${no} DTCP रजिस्टर में नहीं मिला — पैसे देने से पहले DTCP से जाँचें`,
    licNone: 'हमारे नक्शे में यह किसी DTCP लाइसेंस वाली कॉलोनी के अंदर नहीं है। डीलर इसे कॉलोनी बताए तो लाइसेंस नंबर माँगें।',
    licUnchecked: (no) => `हमारे नक्शे में यहाँ DTCP कॉलोनी लाइसेंस (${no}) दिखता है। इसकी वैधता DTCP लाइसेंस रजिस्टर पर जाँचें।`,
    licOc: 'कॉलोनी के कुछ हिस्से का ऑक्यूपेशन सर्टिफ़िकेट (OC) जारी हुआ है',
    ibbi: (c, type, d) =>
      `संभावित मिलान: डेवलपर का नाम “${c}” से मिलता है, जिस पर IBBI का ${type === 'liquidation' ? 'परिसमापन (liquidation)' : 'दिवाला (insolvency)'} नोटिस है (${d})। पैसे देने से पहले IBBI पर जाँचें।`,
    regFound: (n, v) => `${v} में ${n} कॉलोनी DTCP द्वारा नियमित (regularise) की गई हैं — जाँचें कि आपका खसरा नंबर सूची में है`,
    regNone: (v) => `${v} के लिए कोई DTCP-नियमित कॉलोनी नहीं मिली। यहाँ बिना लाइसेंस की कॉलोनी अवैध हो सकती है।`,
    regApprox: 'गाँव का नाम मिलती-जुलती वर्तनी से मिलाया गया',
    gw: (b, c) => `भूजल: ${b} ब्लॉक ${c} श्रेणी में है (CGWB 2025)`,
    gwHard: 'नए बोरवेल के लिए अनुमति लग सकती है और पानी गहरा हो सकता है',
    seis: (z) => `भूकंप ज़ोन ${z} (BMTPC खतरा नक्शा)`,
    seisNote: 'इस ज़ोन में इमारतें IS 1893 भूकंप कोड के हिसाब से बननी चाहिए',
    rera: 'किसी प्रोजेक्ट या प्लॉटेड कॉलोनी में ख़रीद रहे हैं? जाँचें कि वह हरियाणा RERA में रजिस्टर्ड है',
    reraDetail: 'RERA सूची में प्रोजेक्ट का नाम खोजें। न मिले तो कारण पूछें।',
    src: 'स्रोत',
    checked: 'जाँचा',
    unknown: {
      owner: 'ज़मीन का मालिक कौन है और क्या बेचने वाला ही दर्ज मालिक है — जमाबंदी (नकल) और इंतकाल जाँचें',
      loans: 'ज़मीन पर कर्ज़ या गिरवी — रजिस्ट्री रिकॉर्ड जाँचें और बैंक से पूछें',
      court: 'इस खसरे पर कोर्ट केस या स्टे — जमाबंदी पर कोर्ट केस खोज देखें',
      acquisition: 'इस खसरे पर सरकारी अधिग्रहण नोटिस — तहसील / राजस्व कार्यालय से पूछें',
      zoning: 'डेवलपमेंट प्लान में इस प्लॉट का सही भू-उपयोग — DTCP प्लान देखें',
      lic: 'क्या यह प्लॉट लाइसेंस वाली कॉलोनी में है — हमारा कॉलोनी नक्शा अधूरा हो सकता है',
      licReg: 'क्या यह कॉलोनी लाइसेंस अभी मान्य है — DTCP रजिस्टर अभी लोड नहीं हुआ',
      ibbi: 'क्या डेवलपर पर दिवाला कार्यवाही है — IBBI पर डेवलपर का नाम खोजें',
      gw: 'इस ब्लॉक का भूजल स्तर',
      seis: 'इस ज़िले का भूकंप ज़ोन (अभी जाँचा नहीं गया)',
    },
  },
};

const LINKS = {
  dtcpLicences: 'https://tcpharyana.gov.in/WebAdmin/License/LicenseDetails',
  dtcpRegularised: 'https://tcpharyana.gov.in/WebAdmin/RegularizedColony/Index',
  ibbi: 'https://ibbi.gov.in/public-announcement',
  reraGurugram: 'https://haryanarera.gov.in/admincontrol/registered_projects/2',
  reraPanchkula: 'https://haryanarera.gov.in/admincontrol/registered_projects/1',
};

/** Compact source tag for the UI badge. */
function sourceTag(sources, key, url) {
  const s = sources && sources[key];
  if (!s) return { key, name: null, agency: null, url: url || null, fetchedAt: null, freshness: 'unknown' };
  return {
    key,
    name: s.name,
    agency: s.agency,
    url: url || s.url,
    fetchedAt: s.lastFetchedAt,
    publishedAt: s.publishedAt,
    storage: s.storageBasis,
    freshness: s.storageBasis === 'link_only' ? 'link' : freshness(s),
  };
}

function buildTrustSection(trust, { lang = 'en', sector = null } = {}) {
  const L = lang === 'hi' ? 'hi' : 'en';
  const t = T[L];
  const facts = [];
  const unknowns = [t.unknown.owner, t.unknown.loans, t.unknown.court, t.unknown.acquisition, t.unknown.zoning];
  if (!trust || !trust.available) return { facts, unknowns };
  const src = trust.sources || {};

  const lic = trust.licence;
  if (lic) {
    const no = lic.licenceNo || '—';
    const base = { key: 'licence', source: sourceTag(src, 'dtcp_licences', LINKS.dtcpLicences) };
    if (lic.status === 'completed') facts.push({ ...base, tone: 'good', text: t.licCompleted(no) });
    else if (lic.status === 'valid') facts.push({ ...base, tone: 'good', text: t.licValid(no, fmtDate(lic.validUpto, L)) });
    else if (lic.status === 'validity_passed') facts.push({ ...base, tone: 'watch', text: t.licLapsed(no, fmtDate(lic.validUpto, L)) });
    else if (lic.status === 'no_validity_date') facts.push({ ...base, tone: 'info', text: t.licNoDate(no) });
    else if (lic.status === 'unchecked') {
      facts.push({ ...base, tone: 'info', text: t.licUnchecked(no), link: LINKS.dtcpLicences });
      unknowns.push(t.unknown.licReg);
    } else facts.push({ ...base, tone: 'watch', text: t.licMissing(no) });
    const last = facts[facts.length - 1];
    if (lic.mapViewUrl) last.link = lic.mapViewUrl;
    if (lic.insolvencyChecked === false) unknowns.push(t.unknown.ibbi);
    if (lic.hasOc && !lic.hasCc) last.detail = t.licOc;
    const notice = (lic.insolvency || [])[0];
    if (notice) {
      facts.push({
        key: 'insolvency',
        tone: 'watch',
        possibleMatch: true,
        text: t.ibbi(notice.company, notice.type, fmtDate(notice.announcedOn, L)),
        link: LINKS.ibbi,
        source: sourceTag(src, 'ibbi_announcements', LINKS.ibbi),
      });
    }
  } else {
    facts.push({ key: 'licence', tone: 'info', text: t.licNone, source: sourceTag(src, 'dtcp_licences', LINKS.dtcpLicences) });
    unknowns.push(t.unknown.lic);
  }

  const reg = trust.regularised;
  // The DTCP list covers colonies outside municipal limits only, so say nothing inside a town.
  if (reg && !reg.insideMunicipalLimits && !lic) {
    const tag = sourceTag(src, 'dtcp_regularised', LINKS.dtcpRegularised);
    if (reg.count > 0) {
      facts.push({
        key: 'regularised',
        tone: 'info',
        text: t.regFound(reg.count, reg.village),
        detail: reg.approximateMatch ? t.regApprox : null,
        items: reg.colonies.map((c) => ({ name: c.name, khasra: c.khasra, link: c.layoutUrl })),
        link: LINKS.dtcpRegularised,
        source: tag,
      });
    } else if (sector === 'residential' || sector === 'commercial') {
      facts.push({ key: 'regularised', tone: 'info', text: t.regNone(reg.village), link: LINKS.dtcpRegularised, source: tag });
    }
  }

  const gw = trust.groundwater;
  if (gw && gw.category) {
    const hard = gw.category === 'over_exploited' || gw.category === 'critical';
    facts.push({
      key: 'groundwater',
      tone: hard ? 'watch' : gw.category === 'safe' ? 'good' : 'info',
      text: t.gw(gw.block, GW_WORD[L][gw.category] || gw.category),
      detail: hard ? t.gwHard : null,
      link: gw.sourceUrl,
      source: sourceTag(src, 'cgwb_gwra', gw.sourceUrl),
    });
  } else unknowns.push(t.unknown.gw);

  const se = trust.seismic;
  if (se && se.zone && se.verified) {
    facts.push({
      key: 'seismic',
      tone: 'info',
      text: t.seis(se.zone),
      detail: t.seisNote,
      link: se.sourceUrl,
      source: sourceTag(src, 'bmtpc_seismic', se.sourceUrl),
    });
  } else unknowns.push(t.unknown.seis);

  const gurugram = districtKey(trust.district) === 'gurugram';
  facts.push({
    key: 'rera',
    tone: 'info',
    text: t.rera,
    detail: t.reraDetail,
    link: gurugram ? LINKS.reraGurugram : LINKS.reraPanchkula,
    altLink: gurugram ? LINKS.reraPanchkula : LINKS.reraGurugram,
    source: sourceTag(src, 'hrera'),
  });

  return { facts, unknowns };
}

module.exports = { buildTrustSection, LINKS };
