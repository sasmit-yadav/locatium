/** Comparison keys for names that different government sources spell differently. */

/** Company/developer name → comparison key (drops "Pvt Ltd", punctuation, case). */
function normCompany(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(m\/s|private|pvt|limited|ltd|llp|co|company|the|india|and)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { normCompany, normName };
