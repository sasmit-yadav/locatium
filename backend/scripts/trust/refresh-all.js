/**
 * Refresh every official register in sequence (one polite request per page).
 *   node scripts/trust/refresh-all.js            # all feeds
 *   node scripts/trust/refresh-all.js aqi        # only the named ones
 * Schedule: AQI hourly; DTCP licences + IBBI weekly; regularised colonies monthly; CGWB yearly.
 */
const { execFileSync } = require('child_process');
const path = require('path');

const JOBS = {
  dtcp: 'import-dtcp-licences.js',
  regularised: 'import-regularised-colonies.js',
  ibbi: 'import-ibbi.js',
  cgwb: 'import-cgwb-blocks.js',
  aqi: 'refresh-aqi.js',
};

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(JOBS);
let failed = 0;
for (const name of wanted) {
  const file = JOBS[name];
  if (!file) {
    console.error(`unknown job ${name}; choose from ${Object.keys(JOBS).join(', ')}`);
    failed += 1;
    continue;
  }
  try {
    execFileSync(process.execPath, [path.join(__dirname, file)], { stdio: 'inherit' });
  } catch {
    failed += 1; // the job already logged and recorded its error in data_sources
  }
}
process.exitCode = failed ? 1 : 0;
