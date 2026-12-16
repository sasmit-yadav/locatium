/**
 * Haryana land-purchase charges used by the cost calculator and the plot report.
 *
 * Rates are revised by notification, so every figure is shown to users with a "verify on
 * the official site" note. Change them here and every screen and PDF follows.
 * (igrharyana.gov.in no longer resolves; registration now runs on jamabandi.nic.in.)
 */
module.exports = {
  asOf: '2026-12',
  /** Official stamp-duty calculator (male/female, inside/outside municipal limits). */
  verifyUrl: 'https://jamabandi.nic.in/DefaultPages/StampDutyNew',
  /** Official schedule of stamp duty and registration fees (PDF). */
  scheduleUrl: 'https://jamabandi.nic.in/Docs/Updatedstampdutyandregistrationfees.pdf',

  /**
   * Stamp duty as a share of the higher of the deal value and the circle-rate value.
   * "Urban" = inside municipal limits; "rural" = outside. Joint = a man and a woman together.
   * NOT VERIFIED against a notification: the official schedule PDF gives rupee slabs, not
   * these percentages, and the official calculator has no "joint" option. Treat as estimates.
   */
  stampDutyVerified: false,
  stampDuty: {
    urban: { man: 0.07, woman: 0.05, joint: 0.06 },
    rural: { man: 0.05, woman: 0.03, joint: 0.04 },
  },

  /**
   * Registration fee slabs on the deed value (upper bound in ₹ → fee in ₹), for compulsorily
   * registrable documents. Checked against the official schedule PDF (scheduleUrl) on 2026-12-16.
   */
  registrationSlabs: [
    { upTo: 50_000, fee: 100 },
    { upTo: 100_000, fee: 500 },
    { upTo: 500_000, fee: 1_000 },
    { upTo: 1_000_000, fee: 5_000 },
    { upTo: 2_000_000, fee: 10_000 },
    { upTo: 2_500_000, fee: 12_500 },
    { upTo: 3_000_000, fee: 15_000 },
    { upTo: 4_000_000, fee: 20_000 },
    { upTo: 5_000_000, fee: 25_000 },
    { upTo: 6_000_000, fee: 30_000 },
    { upTo: 7_000_000, fee: 35_000 },
    { upTo: 8_000_000, fee: 40_000 },
    { upTo: 9_000_000, fee: 45_000 },
    { upTo: Infinity, fee: 50_000 },
  ],

  /** Editable defaults for the costs that are not statutory. */
  defaults: {
    legalPct: 0.005, // title search + drafting
    brokeragePct: 0.01,
    loanSharePct: 0.7, // banks usually lend up to ~70-80% of a plot's value
    interestPct: 9.5,
    tenureYears: 15,
  },
};
