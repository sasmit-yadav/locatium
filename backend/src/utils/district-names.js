/**
 * One key per Haryana district, whatever spelling a source uses
 * (Gurgaon/Gurugram, Mewat/Nuh, Mahendergarh/Mahendragarh, HISAR/Hisar, ...).
 */
const ALIASES = {
  gurgaon: 'gurugram',
  mewat: 'nuh',
  mahendergarh: 'mahendragarh',
  mohindergarh: 'mahendragarh',
  narnaul: 'mahendragarh',
  'charkhi-dadri': 'charkhi dadri',
  dadri: 'charkhi dadri',
  yamuna: 'yamunanagar',
  'yamuna nagar': 'yamunanagar',
  sonepat: 'sonipat',
  kurukshetra: 'kurukshetra',
};

function districtKey(name) {
  const k = String(name || '')
    .toLowerCase()
    .replace(/\bdistrict\b/g, '')
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return ALIASES[k] || k;
}

module.exports = { districtKey };
