# Locatium buyer experience and data audit

## Checkpoint and resumption

Started 14 December 2026. Scope covers the public buyer, investor, guest, map, copilot, reports, data pipeline, optional model and deployment. Development changes are local. Production data, outbound email and deployment are outside this audit.

**Current checkpoint: audit changes implemented and locally verified.** The verification log records the completed checks and outstanding limitations. Development and database tests ran against an isolated copy of the lean backup.

| Order | Work | Completion criterion |
|---|---|---|
| 1 | Establish the baseline and retain this audit | Record the five findings, implemented changes, data counts and all outstanding checks. Link from README and verify Git inclusion. |
| 2 | Verify buyer pricing, availability, AQI and boundary changes | Cover the unknown, missing, proxy, reserve-only, border and stale-observation cases with focused regressions. Check cache keys and other consumers. |
| 3 | Verify both buyer journeys | Use a fresh browser at 390 and 1280 pixels. Open search, select a place, enter a custom price, change units, toggle finance, export and compare the PDF text, total and rendering. Identify fixture boundaries. |
| 4 | Check investor and guest journeys | Exercise budget filters, comparison, retention, export, alert availability and a service failure. Document any steps needing real accounts or restored GIS tables. |
| 5 | Finish accessibility and recovery checks | Test language switching, keyboard containment, visible focus, mobile sizing, empty searches, no coverage and retry. Fix confirmed regressions. |
| 6 | Final verification | Run backend tests, frontend lint/build and ML tests. Record exact results, classify baseline failures, inspect diff, ensure README/doc inclusion, clean up audit processes and report remaining needs. |

## Five findings with the greatest buyer impact

1. **Availability.** The old substring classifier returned available for “unavailable”, “not for sale” and “open space”. Explicit listing terms now drive the classifier. Inventory queries also return nearby or district-level suggestions, which must be distinguished from plots actually inside an estate.
2. **PDF parity.** The exported calculation discarded the seller’s price, original unit and finance assumptions. The frontend now carries the scenario through to the report controller and the shared calculator. The server still resolves the applicable reference rate itself.
3. **Price evidence.** All 62 transaction-shaped rows in the lean backup are HSIIDC auction reserves. Sale estimates previously included them. Sale paths now use explicit registered-deed sources. The buyer summary counts reserve lots separately. An adjusted rate from another land-use category no longer populates the official rate field.
4. **Geographic coverage.** A broad bounding box and nearest district could give an out-of-state pin Haryana pricing. The manual pin path now checks polygon coverage. Exact coordinate cache keys prevent a neighboring pin from borrowing a result across a border.
5. **First-use language and recovery.** In a fresh Hindi mobile browser, the previous build showed an English loading/failure page and an internal API configuration error. The service gate now has a language control, translated retry feedback and plain copy. The search dialog opens with examples of actual towns and localizes its title and empty state.

## User journeys and evidence

| Journey | First friction and evidence | Implemented or remaining |
|---|---|---|
| Find a plot in Hindi | The old service gate blocked all workflows before users could reach the language switch. Empty search offered technical workspace commands ahead of actual locations. | Bilingual service status; town examples available from the bundled gazetteer. Exact village/sector evidence and live scores still depend on the API. |
| Compare a seller’s quote with an estimate | The old card described proxy pricing as a notified rate. A price band could reflect repeated lots in an auction catalogue. | Separate official, proxy, opening-price and sale evidence. A sale price supplied by the user remains usable when the engine lacks a price. |
| Calculate and export | Traced calculator → download request → analysis controller → PDF. The old controller always enabled finance and used the system’s price. | Carry original area/unit, price, buyer, area type, loan share, interest and tenure. Retest downloaded English/Hindi PDFs. |
| Filter, compare, shortlist, return | Investor ranking uses a generic parcel and an illustrative 5% stamp plus 1% registration assumption. The individual estimator uses buyer type, location and registration slabs. | The screening assumption is disclosed; saved portfolios with two to four zones can reopen their comparison. The API saved and retrieved both zone IDs successfully. Next, save a dated purchase scenario with its fee profile. |
| Guest saves or exports | Code acquires a private demo identity on demand. An actual guest can export when demo login works. Creating a permanent account, guest expiry and email verification are distinct events. | Bilingual temporary-save notice and account creation link before saving. Fresh isolated guest sessions exported both PDF languages. The account tests covered upgrade, verification, token refresh and quotas. |
| Patchy service or unsupported pin | Local API, SQL and browser access vary by environment. An empty map can mean absent tiles, absent measurements, or a point outside coverage. | Separate outside-coverage feedback and retry. Keep locally searchable towns available during a map-render failure. A full text-first alternative during a prolonged API outage remains future work. |

## Implementation map

- Buyer scenario and reports: `frontend/src/components/plot/{CostCalculator,CheckPlotCard}.jsx`, `frontend/src/services/plot.js`, `backend/src/controllers/analysis.controller.js` and `acquisition-cost.service.js`.
- Evidence and coverage: `land-value.service.js`, `plot-summary.service.js`, `plot-inventory.service.js`, `analysis-scoring.service.js`, score caches, investor report, copilot grounding, comparable-site lookup, SQL feature materialization and the optional ML feature reader.
- Environmental evidence: `aqi.service.js` screens out seed observations and accepts a measured reading only within 25 km and the preceding 24 hours. These are conservative product cutoffs for screening. Re-running the seed migration no longer refreshes readings or overwrites a later observation.
- Investor alerts: the subscription API and investor surface read the processor setting. The checked-in Render configuration disables the scheduler. Existing subscriptions and an active delivery process are different states. External schedulers require explicitly reconciling the capability setting.
- First screen: service gate, bilingual strings, search examples, calculator errors and budget disclosures. Advanced GIS terms and several investor controls remain English.
- Accessibility: welcome and reusable dialogs contain keyboard Tab navigation, return focus on closure where the trigger remains available, and constrain height to the viewport. Calculator and PDF both disclose when a verified circle rate is missing. PDF shows the price used, fee profile and financing assumptions.
- Retention: guests see a temporary-save notice above investment results, before individual or group saves. Saved portfolios containing two to four zones have a comparison action. Stable wizard and result-card elements preserve focus across asynchronous updates.
- Investor evidence: cards explicitly distinguish a collector rate, an estimate and an adjusted alternate-sector estimate, and attach the official rate vintage only when an official reference is available.

## Data inventory

Counts below describe inspected files. They say nothing about the current public database. The configured local database on port 5432 did not respond. A local lean PostgreSQL backup could be inspected without exporting personal or account records.

| Evidence | Repository inputs or backup | Granularity, date and refresh | Decision limit |
|---|---|---|---|
| Collector rates | CSV scan counted 59,780 rows across 22 district spellings after normalization. Lean backup contains 59,308 rows. | CSV effective dates include 2023-04-01, 2025-04-01 and 2026-04-01. Sector counts include 514 industrial rows. Manual district extract/import scripts. | Counts across files can include overlapping extracts. Match locality, category, unit and notification vintage before calling a number parcel-specific. Reconcile backup and files by natural keys. |
| Administrative geography | Backup contains 23 district boundary rows, including Hansi. | Polygon snapshot; historical district aliases and revisions matter. | Compare geographic vintage with the 22-district rate input set. Give unmatched polygons their own coverage state. |
| Auction and sale evidence | 62 HSIIDC reserve rows across 11 district import files; all 62 entries in the backup are reserves. | 2024 auction schedules; estate-level approximate locations. Manual curated imports. | Multiple lots may cite one notice. Neither a winning bid nor a registered consideration is established by a reserve schedule. |
| Plot inventory | Backup contains 359,318 HSVP plot features, 11,494 Karnal land-bank features and 30 HSIIDC boundary rows. | GIS features and classification text. Availability verification date and update cadence have not been established. | A polygon or land-use classification alone cannot establish sale availability, title or access. |
| Environment | Backup contains 10 AQI rows, all tagged as seeds. Other environmental layers represent mapped spatial features. | Seeds have no reliable observation vintage. Distance to water or low ground is a screening indicator. | Withhold current station AQI when no observation meets the time and distance criteria. |
| Services, roads, utilities | Registry, spatial scoring and the zone feature view reference facility counts, road/rail distance, utility assets and planning layers. | Source geometries; dates, service capacity and last-mile accessibility vary by layer. Some tiles are prepackaged. | Distance to a line does not establish road access, spare capacity or connection approval. |
| Outcomes and model | Backup has 30 zone outcomes; registry lists 30 training rows. Project describes labels as synthetic. Render config disables the optional model. | Training script uses a random holdout; formula scoring is the deployed configuration’s baseline. | An accuracy score on synthetic labels cannot validate future occupancy, achievable returns or sale prices. |

## Acquisition plan

Use Gurugram as the initial pilot. Local auction references overlap with published tehsil rate schedules for more than one year. Begin with one tehsil and one sector. Record permission, source URL, publication date, effective date, retrieval timestamp, file checksum, unit and reviewer alongside each imported batch. Verify permission before redistributing source material. Publication or a working portal does not establish bulk-access rights.

| Priority and owner | Minimum fields / sample header | Matching, validation, refresh and missing state |
|---|---|---|
| 1. District Collector / Revenue, exact notified rates | district_id,tehsil_id,village_id,segment,use_category,unit,rate,effective_from,notice_url,page | Match hadbast/village and segment with a reviewed alias table. Keep original unit alongside conversion. Deduplicate by notice/page/row; check for new revisions monthly. Show locality or district median explicitly when an exact row is missing. |
| 2. Sub-Registrar / Revenue, completed sales | public_record_id,registered_date,village_id,parcel_ref,use_category,area,unit,consideration,source_ref | Obtain a permitted, de-identified extract. Validate units, arms-length status where documented, duplicate deeds and cancellation. Ingest monthly if supplied. Show “no verified sales nearby” when absent. Do not retain buyer/seller names. |
| 3. HSIIDC/HSVP estate offices, auctions and availability | estate_id,plot_id,notice_id,lot_id,event_type,event_date,amount,price_unit,status,verified_at,source_url | Join on estate and plot, keep reserve, award, cancellation and listing as separate events. One notice can cover many lots. Refresh on notice publication and expire an undated listing to unknown. |
| 4. Revenue/HARSAC and Town & Country Planning, parcels and approvals | parcel_id,village_id,khasra,geometry,crs,boundary_date,approval_id,permitted_use,valid_from,source_ref | Validate geometry and CRS; require an exact parcel link for an approval badge. Check amendments and lapses on each release. Without evidence, show a map boundary and a verification link. |
| 5. Estate/PWD roads and distribution utilities, access and capacity | parcel_id,asset_id,access_type,connection_status,capacity,unit,as_of,authority | Verify road frontage/right of access and available capacity separately from nearby assets. Review on utility release or site verification. Show measured distance only when capacity or access rights are unknown. |
| 6. CPCB/Haryana Pollution Control Board, measured air quality | station_id,lat,lng,observed_at,received_at,aqi,quality_flag,source | Deduplicate station/time; reject stale, future and failed-QA readings. Refresh at the authorized feed cadence. Surface station/time/distance. |
| 7. Estate operator, real outcomes | zone_id,period_start,period_end,occupied_units,total_units,verified_rent,source_ref | Validate denominator and observation period. Keep future outcomes separate from training features, evaluate by held-out district and later time. Continue formula scoring until results justify a change. |

Verified discovery links: [Gurugram 2026 final rate schedule](https://cdn.s3waas.gov.in/s325b2822c2f5a3230abfadd476e8b04c9/uploads/2026/04/17751283523419.pdf), [2025 schedule](https://cdn.s3waas.gov.in/s325b2822c2f5a3230abfadd476e8b04c9/uploads/2025/08/17542976007542.pdf), [ULB collector-rate reports](https://property.ulbharyana.gov.in/CollectorRate.html), [HSIIDC e-Sewa](https://hsiidcesewa.org.in/), [HSIIDC auction manual](https://hsiidc.bidx.in/app/assets/pdf/User_Manual.pdf), [CPCB monitoring portal](https://app.cpcbccr.com/ccr). Access terms, automation rights and the availability of an award or deeds export still require agreement with the source owners.

**Pilot exit criteria (proposed):** Review 30 sampled references against original pages with zero unit or source-type errors. Publish match rate and unmatched reasons by category. Trace every displayed sale or availability assertion to a dated record. Expand to a second tehsil only after a repeat import produces no duplicate events and correctly supersedes a revised notice.

**What I need from the project owner:** a permitted sample of de-identified registered deeds or auction award results for one Gurugram estate; a dated inventory/status export with its field dictionary; confirmation of the owner/permission for redistributing parcel or availability records. The user-interface fixes do not depend on those inputs.

## Follow-up layout and interaction review

Local Chrome screenshots at widths of 320, 390, 768 and 1280 pixels, each 720 pixels tall, used fixture search results and deliberately unavailable map tiles. On phones the controls obscured the tile warning and the copilot launcher covered the legend. At 768 pixels the header crowded search, the launcher floated over the buyer card, and the footer covered the bottom of the sheet. The revised layout reserves space for the controls and credits, hides underlying controls while the buyer sheet is open, and keeps the tablet search field clear. Rechecked the map and buyer layouts at all four widths. Frontend lint and build passed.

Code review also found that the previous query's results could remain selectable during search, local town results could leave the inspector closed, and saving a single selected zone could substitute five suggestions. Updated the search and save paths. A live single-zone save and reopen still needs browser verification.

## Remaining product work

| When | Outcome | Acceptance criterion |
|---|---|---|
| Next sprint | Consistent purchase scenario across save, compare and report | Reopen two saved purchase scenarios after sign-in with original inputs, assumptions and totals intact. |
| Next sprint | Reliable evidence and regression fixtures | Run district interior, border, outside, sparse data and no-sale examples in CI using disposable PostGIS. Accuracy-critical source labels agree across explorer, report and copilot. |
| Next month | Locality evidence pilot and Hindi/mobile investor journey | Pilot exit criteria above pass. A Hindi-first tester can search, compare, save and reopen two plots without interpreting English-only errors. |
| Next month | Availability and service monitoring | Surface source date, last successful alert check and outage states. Reconcile province-wide summaries with district vintage and coverage gaps. |
| Longer term | Accessible text-first comparison and validated outcome model | Keyboard and mobile users can complete the key journey without WebGL. Promote an optional model only after a documented held-out evaluation against the formula baseline. |

## Verification log

Baseline backend suite: 102 passed, one database-dependent account suite skipped. Frontend lint and build passed. Optional ML suite: six passed, readiness expected 200 and returned 503 with the configured local database unreachable. This failure also occurred before the audit changes.

### Verified after implementation (14 December 2026)

| Check | Observed result |
|---|---|
| Backend `npm test` | 105 passed, 0 failed, 1 skipped (account suite requires a database URL). Focused plot suite rerun after PDF wording changes: 8 passed. |
| Database-dependent account integration | 18 passed, 0 failed against a migrated, isolated PostGIS backup. Initial alert test failed because the scheduler was deliberately disabled; the test now verifies the paused response and separately enables the capability for the verified-email ownership assertion without starting the scheduler. SMTP was disabled. |
| Frontend lint and production build | Both passed. Build warns about large MapLibre and ECharts bundles and outdated Browserslist data; these warnings are not measurements of first-use latency. |
| ML `python -m pytest -q` | 7 passed, 5 warnings against the restored database. The baseline readiness failure disappears when a reachable spatial database is provided. |
| Local restore and migrations | Clean restore after omitting user-owned backup records; schema, scoring, investor and zone feature migrations applied. 59,308 circle rates, 23 district polygons, 30 zone feature rows, and 62 reserve-shaped land transaction records. No production connection. |
| Boundary checks | PostGIS `ST_Covers`: district interior true, exact polygon edge true, Delhi point false. Actual plot-summary returned 200 for 28.44,77.05 and 400 for 28.61,77.21. |
| AQI | Actual nearest-station service returned null with seeded, stale (>24 hours), future and distant (>25 km) test rows. Updating the nearby fixture to a current measured observation returned AQI 112. The fixture is confined to the disposable database. |
| Availability and price evidence | Regression tests cover unavailable/not-for-sale/open-space text and nearby-only inventory, missing official rates, sector proxies, reserve-only evidence, and a buyer-entered price without an engine estimate. |
| English/Hindi browser journey | Fresh Playwright Chromium contexts at 1280 and 390 CSS pixels. Backend responses were deterministic fixtures for the summary and guest session, backed by the real calculator and report controller. Selected Sector 46, entered ₹2,500 per sq yd and converted 900 sq ft to 100 sq yd. Both UI totals and downloaded PDF totals were ₹2,72,250. Hindi export had no loan; English export captured 60% loan, 8% interest and 10 years, with ₹1,820 EMI in both UI and PDF. |
| Live guest PDFs | Separate HTTP requests to the real restored API returned 200 and valid English and Hindi PDFs. Residential reference rate ₹29,040 per sq yd was available at the test pin, so both live totals were ₹4,82,030 for the same entered price. The English financing variant showed ₹1,820 EMI. |
| PDF inspection | Rendered the Hindi PDF and checked visible Devanagari, totals, price evidence, checklist and page wrapping. Extracted text from both languages; Hindi glyph extraction occasionally misorders characters despite readable rendered glyphs. Reports in these cases are two pages. |
| Accessibility and recovery | Browser Tab navigation stayed inside the welcome and search dialogs at both widths; neither viewport had horizontal document overflow. Forced API readiness 503 displayed bilingual recovery copy and language switching worked in both contexts. With basemap tiles blocked, search, buyer summary, calculator and PDF download still worked. |
| Investor API | Gurugram low-budget query returned 200; a broader candidate query returned five options. Compared two HSIIDC zone IDs (200), saved portfolio (201), reopened list and verified both IDs (200). `monitoringEnabled` false confirmed scheduler state. |

### Remaining verification limits

- The browser fixtures deliberately suppress map tiles and external API calls. Local buyer PDF and investor API requests used actual restored PostGIS data. Live public deployment, live sale and availability evidence, actual alert delivery, and SMTP were not tested. All audit servers were isolated and stopped after testing.
- Full screen-reader, contrast, 200% text zoom, older-phone, and quantitatively throttled-network testing remains open. The above keyboard and map-failure checks cover concrete user paths; they do not establish accessibility conformance.
- Investor workflow verification includes the actual capped API comparison and shortlist persistence. The desktop browser wizard advanced through factory use, under ₹5 crore and Gurugram. Its uncapped request exceeded the local browser proxy's 60-second timeout. The screen previously showed both the error and “No matches”; it now shows a recovery action with its search choices preserved. A bounded full investor browser save/reopen journey and measured cold-search performance are still outstanding.
- Guest identity and account upgrade were verified by integration tests. Guest expiry at its configured time and a complete first-time signup journey in the public browser remain open. Persistent purchase scenarios are still a future feature.
- The audit is linked from README and has a narrow Git ignore exception. The checkout reports the new document as untracked because its Git index is read-only in this environment; adding it to the index returned permission denied. Include the document and new dialog hook in the next commit.



## Hindi and public usability follow-up — 15 December 2026

### Requirement checklist

| Requirement / surface | Observation and implemented change | Verification and remaining acceptance criterion |
|---|---|---|
| First screen and logo | Welcome now offers visible English and हिंदी buttons above all three choices. Shared language control highlights the selected language. A vector adaptation of the parcel-and-pin concept replaces the generic hexagon in the welcome screen, header and favicon. The buyer PDF includes the same visual motif. | Fresh sessions exercised both choices. This is a vector adaptation of the generated concept. Inspect the deployed favicon after cache refresh. |
| Four responsive widths, both languages | Buyer flow exercised at 360, 390, 768 and 1280 CSS pixels. English/Hindi switches retain selected place, 900 sq ft, entered ₹2,500/sq yd, buyer selection and loan settings. | Eight buyer flows downloaded PDFs. No horizontal document overflow in these cases. Screenshots are local verification artifacts in tmp/final-buyer-*.png. |
| Buyer calculation and PDF | Initial male-buyer quote ₹2,72,250. Changing to female buyer gives ₹2,67,250. At 60% loan, 8% annual interest and ten years, EMI is ₹1,820. Missing verified circle rates are disclosed. | Extracted all eight PDFs and checked ₹2,67,250 and ₹1,820. Hindi rendering was inspected during the audit. These browser scenarios use a deterministic no-rate summary and the real calculation/report controller. Separate real restored-API PDFs succeeded in both languages. |
| Search | Added explicit Hindi/legacy aliases for common towns, including Gurugram/Gurgaon, Hisar, Ambala, Karnal, Panipat and Rohtak. Earlier fixes clear stale results and open the inspector for local town results. | Empty and successful searches exercised in buyer walkthroughs. This alias list is intentionally bounded by known existing towns. Unmatched official village names retain original source spelling. |
| Language persistence and open forms | The existing language store persists preference and updates document language. Password reset now retains its one-time token in state after removing it from the URL. Structured API errors translate when rendered. | Eight legal/form scenarios checked preference and typed password retention. Eight investor-browser scenarios additionally submitted reset after a language switch and confirmed the original token in the request. |
| Investor filters, save, return, compare | Translated filters, shortlist controls and account-retention copy. Search filters, wizard progress, comparison IDs and unfinished names survive reload in sessionStorage. Saved two-to-four-zone lists reopen their comparison. | Eight investor save/reload/reopen browser flows passed at all four widths and both languages using explicitly labelled fixture locations and persistence responses. Actual restored API separately compared two zones, saved a portfolio and returned both IDs. |
| Partial results and slow searches | UI now discloses coverage.truncated with scored candidate count. Failed search keeps choices and offers retry. Candidate limits and district scoring behavior were preserved. | Actual capped three-site query completed in 5.22 seconds. Actual uncapped Gurugram query exceeded a 90.02-second HTTP timeout. Full district performance remains unresolved. Acceptance requires a measured complete district response within an agreed public latency budget, preserving documented inventory coverage. |
| Account and guest use | Account settings, verification controls, password/delete controls and common responses gained Hindi labels. Native invalid-field messages use the current language. Guest retention is explained before investment saves. | Real disposable-DB account integration passed 18/18 with SMTP disabled. Guest PDF export succeeded. Browser signup to real external email delivery remains unverified. |
| Copilot | Current site language is sent for new questions unless explicitly overridden. Greeting and starter labels follow language changes. Method labels and progress messages gained Hindi. Following an action that changes the selected place or inspector closes the small-screen copilot. | Backend assistant suites passed as part of the backend run. Live Groq, real microphone, speech synthesis and real emailed actions were not exercised. Existing conversation messages retain the language in which they were received. |
| Map and dialogs | Map tooltips, legend controls, tile failure/loading copy, common close controls, status and navigation labels gained translations. Existing keyboard containment and responsive spacing fixes retained. | Buyer and investor browser flows exercised panel controls at four widths. Full screen-reader conformance, physical mobile keyboard behavior and measured slow-network usability remain open. |
| Standalone pages | Legal, shared portfolio, embed and emailed-link pages include language controls and branding. Terms and privacy have complete Hindi reading views based on the existing English text. Shared loading/error/recovery copy translated. | Terms/privacy checked across the buyer sessions. Last 1280-Hindi legal navigation was interrupted when the fixture build directory was rebuilt; prior equivalent desktop and other-width checks passed. Shared/embed success with production records remains unverified. |
| API error meaning | Common auth, expired-link, out-of-coverage and paused-alert errors now carry stable public codes. Frontend API errors retain status/code and render Hindi using the current preference. | Regression verifies code, status, request ID and original English compatibility for auth/expiry/coverage. Unknown errors use localized status guidance. Additional provider-specific errors need their own codes when observed. |

### Hindi coverage inventory and remaining English

| Surface | Current coverage / English that remains | Reason and completion criterion |
|---|---|---|
| Welcome, buyer card, calculator, buyer PDF, standard dialogs | Core interface has English/Hindi strings. Location labels, URLs, units in some expert cells and record IDs retain source spelling. | Record identity is preserved. Complete any further unit-label translations identified in a real-device pass. |
| Navigation, map, legend | Controls translated. Detailed map-layer names and some expert catalogue metadata remain English. | These registry/source names are used to identify layers. Add reviewed Hindi descriptions alongside the source names to complete this surface. |
| Investor public controls and saved lists | Main wizard, filters, saved-list controls, coverage and recovery translated. Some server-generated risk fragments, benchmark explanations, advanced chart/table metadata and notification content remain English. | These require semantic, data-aware translations. Preserve the original evidence while supplying Hindi explanations and test each generated branch. |
| Shared/embed location evidence | Controls translated. Record categories and supplied recommendation/risk prose may remain English, with source-language indication. | Avoid replacing the actual risk with a generic message. Add reviewed Hindi templates for these server-generated branches. |
| Copilot | New questions request the UI language; greeting and interface labels update. Prior messages retain their original language. Some dynamic action/voice/provider diagnostics may still be English. | Conversation history preserves original content. Live provider/voice verification and remaining dynamic response mappings are needed. |
| Account and legal | Main account controls and both legal reading views translated. Certain asynchronous notices or security/coverage statistics may retain English after language changes. | Follow-up should store notice keys instead of already translated sentences and localize the remaining statistics. Legal text remains the project's existing draft, presented in Hindi. |
| Investor PDF/CSV and expert analytics | Buyer PDF verified in Hindi. Investor report prose and machine-readable export headers are still primarily English. | Complete investor report templates and document stable export schemas. These are outside the verified buyer PDF coverage. |
| Admin and operational tools | Primarily English. | Restricted staff surfaces were outside the public walkthrough. They are not evidence of public Hindi completeness. |

### Exact follow-up verification results

- Backend npm test after the public-code regression added: 106 passed, zero failed, one account suite skipped without TEST_DATABASE_URL.
- Separate isolated PostGIS account integration: 18 passed, zero failed.
- ML suite against the restored database: 7 passed, 5 warnings.
- Frontend lint passed. Production build passed with existing bundle-size and Browserslist warnings.
- Buyer browser journeys: eight completed quote/PDF flows, both languages at each requested width. The final female-buyer PDFs contain ₹2,67,250 and ₹1,820 EMI.
- Investor browser journeys: eight fixture-backed save/reload/reopen flows passed. The one-time password-reset token was preserved and submitted after language changes in all eight.
- Real restored API: English/Hindi buyer summaries and guest PDF exports, outside-coverage rejection, candidate results, comparison, shortlist save/reopen, paused-alert status and measured AQI selection passed.
- Actual three-candidate Gurugram query: 5.22 seconds. Full district request exceeded 90.02 seconds. The three-candidate request was only an explicitly disclosed verification sample.
- Initial local PostgreSQL restart failed to reuse an old log and a fresh initdb took several minutes. A new isolated cluster and clean restore recovered the database-dependent checks.
- Current hosting configuration is Vercel frontend/static tiles, Render API, Neon compact PostGIS, Groq copilot and configured SMTP. Live public URL access failed from this environment, so current deployment and dashboard settings remain unverified.
- No audit deployment, push, production data modification or real outbound notification was performed.

### Highest-priority work before a broader public pilot

1. Finish the remaining generated Hindi explanations, investor exports and expert labels. Acceptance requires a Hindi-only walkthrough with every remaining English passage either translated or clearly identified as original source material.
2. Resolve full district cold-search latency. Profile spatial batches and per-zone enrichment on the hosting-sized database, then prove complete coverage with bounded response time.
3. Run the actual hosted signup, verified-email, saved-work and report journey with a consenting tester, plus physical-phone keyboard and accessibility testing. Acceptance requires successful return to saved work with no lost inputs or covered primary actions.
