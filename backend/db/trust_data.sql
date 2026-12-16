-- Official registers that tell a buyer whether a plot is legal, safe and from a genuine
-- builder. Every row carries where it came from and when; data_sources records each feed's
-- licence/terms, last successful fetch and last error so the UI can show "source + date".
-- Idempotent: safe to re-run with npm run db:migrate.

CREATE TABLE IF NOT EXISTS data_sources (
  source_key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  agency TEXT NOT NULL,
  url TEXT NOT NULL,
  licence TEXT NOT NULL,            -- short terms summary shown with the data
  attribution TEXT NOT NULL,        -- exact credit line shown in the app and PDF
  storage_basis TEXT NOT NULL,      -- why we may store it: open_licence | public_fact | permission_pending | link_only
  refresh_cadence TEXT,
  last_fetched_at TIMESTAMPTZ,
  source_published_at DATE,
  row_count INTEGER,
  last_status TEXT,                 -- ok | error | never
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- DTCP licence register (tcpharyana.gov.in): one row per licence number line.
CREATE TABLE IF NOT EXISTS dtcp_licences (
  id SERIAL PRIMARY KEY,
  file_case_id TEXT NOT NULL,       -- e.g. LC-9A
  case_no TEXT,                     -- e.g. LC-9 (groups phases)
  licence_no TEXT NOT NULL,         -- as printed, e.g. "1-5 OF 1981"
  licence_keys TEXT[] NOT NULL,     -- normalised "n/yyyy" keys, ranges expanded
  colony_name TEXT,
  issue_date DATE,
  purpose TEXT,
  area_acres NUMERIC(12, 3),
  dev_plan TEXT,
  valid_upto DATE,                  -- latest "Valid/Renewal Upto" date printed
  valid_upto_raw TEXT,
  sectors TEXT,
  developer TEXT,
  developer_norm TEXT,
  has_bp_sanction BOOLEAN NOT NULL DEFAULT false,  -- BR-III link present
  has_oc BOOLEAN NOT NULL DEFAULT false,           -- BR-VII occupation certificate link present
  has_cc BOOLEAN NOT NULL DEFAULT false,           -- LC-IX completion certificate link present
  oc_url TEXT,
  cc_url TEXT,
  map_view_url TEXT,
  source_url TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL,
  UNIQUE (file_case_id, licence_no)
);
CREATE INDEX IF NOT EXISTS idx_dtcp_licences_keys ON dtcp_licences USING GIN (licence_keys);
CREATE INDEX IF NOT EXISTS idx_dtcp_licences_dev ON dtcp_licences (developer_norm);

-- DTCP colonies regularised outside municipal limits (with khasra numbers).
CREATE TABLE IF NOT EXISTS regularised_colonies (
  id SERIAL PRIMARY KEY,
  district TEXT NOT NULL,
  town TEXT,
  revenue_estate TEXT NOT NULL,
  revenue_estate_norm TEXT NOT NULL,
  layout_drg_no TEXT,
  colony_name TEXT NOT NULL,
  area_acres NUMERIC(12, 3),
  khasra_numbers TEXT,
  layout_url TEXT,
  village_id INTEGER,               -- village_boundary.id when the revenue estate matched
  source_url TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL,
  UNIQUE (district, revenue_estate_norm, colony_name, layout_drg_no)
);
ALTER TABLE regularised_colonies ADD COLUMN IF NOT EXISTS village_match TEXT; -- exact | approximate | NULL
CREATE INDEX IF NOT EXISTS idx_regularised_village ON regularised_colonies (village_id);

-- IBBI public announcements (insolvency / liquidation). Companies only: the names of
-- applicants and insolvency professionals are not stored.
CREATE TABLE IF NOT EXISTS ibbi_announcements (
  id SERIAL PRIMARY KEY,
  announcement_type TEXT NOT NULL,
  announced_on DATE,
  last_submission_on DATE,
  corporate_debtor TEXT NOT NULL,
  debtor_norm TEXT NOT NULL,
  cin TEXT,
  source_url TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL,
  UNIQUE (announcement_type, debtor_norm, announced_on)
);
CREATE INDEX IF NOT EXISTS idx_ibbi_debtor_norm ON ibbi_announcements (debtor_norm);

-- CGWB Dynamic Ground Water Resource Assessment: category per assessment unit (block).
CREATE TABLE IF NOT EXISTS groundwater_blocks (
  unit_norm TEXT NOT NULL,
  assessment_year INTEGER NOT NULL,
  assessment_unit TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('safe', 'semi_critical', 'critical', 'over_exploited', 'saline')),
  source_url TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (unit_norm, assessment_year)
);

-- Earthquake zone per district (IS 1893 zone map, read from the BMTPC Vulnerability Atlas).
CREATE TABLE IF NOT EXISTS seismic_zones (
  district TEXT PRIMARY KEY,
  zone_label TEXT,                  -- "IV", "IV (part) / III", NULL when unverified
  max_zone INTEGER,
  is_split BOOLEAN NOT NULL DEFAULT false,
  note TEXT,
  source_url TEXT,
  verified BOOLEAN NOT NULL DEFAULT false
);

-- Live AQI rows from data.gov.in (CPCB) also carry the pollutant they describe.
ALTER TABLE aqi_stations ADD COLUMN IF NOT EXISTS pollutant TEXT;

-- Seismic zones read from the BMTPC Vulnerability Atlas (3rd ed.) Haryana earthquake hazard
-- map, which is based on the BIS IS 1893 zone map. Split districts list the higher zone first.
-- Charkhi Dadri is not on that map (district created later), so it stays unverified.
INSERT INTO seismic_zones (district, zone_label, max_zone, is_split, note, source_url, verified) VALUES
  ('ambala', 'IV', 4, false, 'Small south-west fringe in Zone III', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('bhiwani', 'III (part) / II', 3, true, 'East in Zone III, west in Zone II. An older BMTPC list shows IV.', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('charkhi dadri', NULL, NULL, false, 'Not on the source map (district formed later)', NULL, false),
  ('faridabad', 'IV', 4, false, NULL, 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('fatehabad', 'III (part) / II', 3, true, 'East in Zone III, west in Zone II', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('gurugram', 'IV', 4, false, NULL, 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('hansi', 'III', 3, false, 'Shown as the Zone III (east) part of the former Hisar district', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('hisar', 'III (part) / II', 3, true, 'East in Zone III, west in Zone II', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('jhajjar', 'IV', 4, false, NULL, 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('jind', 'III', 3, false, NULL, 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('kaithal', 'III', 3, false, NULL, 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('karnal', 'IV (part) / III', 4, true, 'East in Zone IV, west in Zone III', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('kurukshetra', 'IV (part) / III', 4, true, 'East edge in Zone IV, rest in Zone III', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('mahendragarh', 'IV (part) / III', 4, true, 'East in Zone IV, west (Narnaul) in Zone III', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('nuh', 'IV', 4, false, 'Shown as Mewat on the source map', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('palwal', 'IV', 4, false, NULL, 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('panchkula', 'IV', 4, false, NULL, 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('panipat', 'IV (part) / III', 4, true, 'East and south-east in Zone IV, west in Zone III', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('rewari', 'IV', 4, false, NULL, 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('rohtak', 'IV (part) / III', 4, true, 'South-east in Zone IV, north-west in Zone III', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('sirsa', 'II', 2, false, 'Read from map colouring only', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('sonipat', 'IV (part) / III', 4, true, 'East and south in Zone IV, north-west in Zone III', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true),
  ('yamunanagar', 'IV', 4, false, NULL, 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf', true)
ON CONFLICT (district) DO UPDATE SET zone_label = EXCLUDED.zone_label, max_zone = EXCLUDED.max_zone,
  is_split = EXCLUDED.is_split, note = EXCLUDED.note, source_url = EXCLUDED.source_url, verified = EXCLUDED.verified;

-- Feed metadata. Fetch status columns are owned by the refresh scripts and never overwritten here.
INSERT INTO data_sources (source_key, name, agency, url, licence, attribution, storage_basis, refresh_cadence, last_status) VALUES
  ('dtcp_licences', 'Licences granted (colonies)', 'Town & Country Planning Dept, Haryana', 'https://tcpharyana.gov.in/WebAdmin/License/LicenseDetails',
   'Public register; site has a disclaimer and no copyright clause. Permission requested.', 'Source: DTCP Haryana licence register (tcpharyana.gov.in)', 'public_fact', 'weekly', 'never'),
  ('dtcp_regularised', 'Colonies regularised outside municipal limits', 'Town & Country Planning Dept, Haryana', 'https://tcpharyana.gov.in/WebAdmin/RegularizedColony/Index',
   'Public register; site has a disclaimer and no copyright clause. Permission requested.', 'Source: DTCP Haryana regularised colonies (tcpharyana.gov.in)', 'public_fact', 'monthly', 'never'),
  ('ibbi_announcements', 'Public announcements (insolvency, liquidation)', 'Insolvency and Bankruptcy Board of India', 'https://ibbi.gov.in/en/public-announcement',
   'Statutory public notices; robots.txt allows these pages. Company names only are stored.', 'Source: IBBI public announcements (ibbi.gov.in)', 'public_fact', 'weekly', 'never'),
  ('cgwb_gwra', 'Dynamic Ground Water Resource Assessment 2025 (block categories)', 'Central Ground Water Board', 'https://cgwb.gov.in/cgwbpnm/public/uploads/documents/1767356717630008751file.pdf',
   'Government publication; category per block cited with attribution.', 'Source: CGWB, Ground Water Resource Assessment 2025', 'public_fact', 'yearly', 'never'),
  ('bmtpc_seismic', 'Earthquake hazard map of Haryana (Vulnerability Atlas, 3rd ed.)', 'BMTPC, Ministry of Housing and Urban Affairs', 'https://vai.bmtpc.org/map/eqmap/EQ_HARYANA.pdf',
   'Government publication; zone per district read from the map and cited.', 'Source: BMTPC Vulnerability Atlas of India (IS 1893 zone map)', 'public_fact', 'on revision', 'ok'),
  ('cpcb_aqi', 'Real-time Air Quality Index (CPCB stations)', 'Central Pollution Control Board via data.gov.in', 'https://www.data.gov.in/resource/real-time-air-quality-index-various-locations',
   'Government Open Data Licence – India (GODL); attribution required. API only (site robots.txt disallows crawling).', 'Source: CPCB real-time AQI, data.gov.in (GODL-India)', 'open_licence', 'hourly', 'never'),
  ('hrera', 'Registered real-estate projects', 'Haryana Real Estate Regulatory Authority', 'https://haryanarera.gov.in',
   'Reproduction needs permission by email. Not stored: link only until permission arrives.', 'Check on Haryana RERA (haryanarera.gov.in)', 'link_only', NULL, 'ok')
ON CONFLICT (source_key) DO UPDATE SET name = EXCLUDED.name, agency = EXCLUDED.agency, url = EXCLUDED.url,
  licence = EXCLUDED.licence, attribution = EXCLUDED.attribution, storage_basis = EXCLUDED.storage_basis,
  refresh_cadence = EXCLUDED.refresh_cadence, updated_at = now();

-- The seismic table is seeded from the BMTPC map read on 2026-12-15 (no automated fetch).
UPDATE data_sources SET last_fetched_at = '2026-12-15T00:00:00Z', last_status = 'ok',
  row_count = (SELECT count(*) FROM seismic_zones)
WHERE source_key = 'bmtpc_seismic' AND last_fetched_at IS NULL;
