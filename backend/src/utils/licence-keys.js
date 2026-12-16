/**
 * DTCP colony licence numbers are written many ways: "40 OF 2008", "103 of 2010",
 * "198 OF 2007 & 93 OF 2013", "129 OF 2019,11 OF 2021", "52-57 OF 1997",
 * "63-105(Except 88 of 2007 as cancelled) OF 2007". licenceKeys() turns any of them into
 * stable keys like "40/2008" so the map layer and the DTCP register can be joined.
 */
const MAX_RANGE = 200;

function licenceKeys(raw) {
  const text = String(raw || '').toLowerCase();
  if (!text.trim()) return [];
  const keys = new Set();
  // "<numbers> of <year>" groups; numbers may be "1-5", "52 - 57" or "1, 2".
  const groupRe = /([0-9][0-9\s,\-–]*?)(?:\s*\(\s*except([^)]*)\))?\s*of\s*(\d{4})/g;
  let m;
  while ((m = groupRe.exec(text))) {
    const year = m[3];
    const except = new Set(
      [...String(m[2] || '').matchAll(/(\d+)\s*of\s*(\d{4})/g)].map((x) => `${Number(x[1])}/${x[2]}`)
    );
    for (const part of m[1].split(/[,&]/)) {
      const range = part.match(/(\d+)\s*[-–]\s*(\d+)/);
      if (range) {
        const a = Number(range[1]);
        const b = Number(range[2]);
        if (b >= a && b - a <= MAX_RANGE) {
          for (let n = a; n <= b; n += 1) keys.add(`${n}/${year}`);
        }
        continue;
      }
      const single = part.match(/(\d+)/);
      if (single) keys.add(`${Number(single[1])}/${year}`);
    }
    for (const k of except) keys.delete(k);
  }
  return [...keys];
}

module.exports = { licenceKeys };
