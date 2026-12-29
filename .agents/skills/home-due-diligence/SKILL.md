---
name: home-due-diligence
description: Run a reproducible, primary-source pre-offer property due-diligence audit (parcel geometry, floor plans, hazards, 3D LiDAR/canopy Winter & Summer sun paths, title/deeds/bridge loans/CC&Rs/neighbors, valuation/tax estimator, permits & system ages, living rules, schools) and generate a clean, self-contained, conversational offline interactive HTML explainer. Use whenever the user asks to research, audit, or build an explainer for a house or listing (Redfin, Zillow, MLS, or street address).
---

# Home Due-Diligence Audit & Interactive Explainer

Turn any home listing or street address into a **primary-source-verified, standalone interactive HTML due-diligence explainer** built on the `interactive-explainer` skill. Every report combines rigorous public-record verification with **calm, conversational, zero-redundancy storytelling** so a buyer immediately understands what makes *this specific home* exciting, what is restrictive or risky, and what to check in person.

> **Prerequisite:** Also load the `interactive-explainer` skill (`~/.agents/skills/interactive-explainer/SKILL.md`) for warm editorial styling, system-aware Light/Dark mode, fluid 14"–27" scaling, strict 1:1 uniform spatial scale, and visual craft.

---

## 1. Editorial & Craft Standards (Non-Negotiable)

1. **Strictly self-contained by default.** Never reference other homes, other listings, or other explainers (no *"compared to..."*, *"brighter than..."*, or *"lowest of all three"*) unless the user explicitly asks for a side-by-side comparison. Every deck must stand cleanly on its own.
2. **Zero redundancy across chapters — scrollable editorial layout.** Build as a calm scrollable editorial document (`interactive-explainer/template.html`: minimal sticky topbar with `Contents` + `◐` toggle, `680px` prose + `1040px` wide visual breakouts, no slide chrome or containeritis). Every chapter owns **one clear job**. Do not repeat the same facts across chapters (especially recorded covenants/HOA rules: tease them in one sentence in Overview, cover them thoroughly ONCE inside Living Rules + scanned-document section, and link back rather than re-listing every clause later).
3. **Conversational, plain-English prose with progressive disclosure.**
   - Write complete, natural sentences like a sharp advisor explaining what is genuinely interesting, what is good, and what is bad about the house — **never telegraphic bullet fragments or acronym soup**.
   - Define every legal, planning, or geologic term in plain English before or beside using it (e.g., *Seismic Site Class C–D*, *liquefaction*, *reconveyance*, *easement*, *setback*, *bridge loan Deed of Trust*, *stormwater watershed tier*). Never leave raw codes like `SAMW`, `HRTA`, `AVG-`, or `ERU` unexplained.
   - Use quiet expandable **`<details class="note">`** progressive-disclosure panels for statutory citations, full 10-district tax tables, permit square-footage math, and ray-tracing methodology so every chapter stays visually calm and scannable.
4. **Primary public records beat listing copy every time.** Never trust MLS/Redfin/Zillow text alone for square footage, bedrooms/baths, schools, zoning, HOA/CC&Rs, water/sewer utilities, seller motivation, or sun exposure. Verify every claim against County Assessor, County Auditor PDF scans, live GIS REST endpoints, official permitting portals, and state/federal hazard maps — and state every discrepancy clearly.
5. **Real Floor Plans ONLY — NEVER Fabricate or Guess an Interior Layout — Plus Mandatory Overhead Winter/Summer Sun Path.**
   - **ZERO FAKE BOXES OR INVENTED ROOM LAYOUTS.** Never draw conceptual/guessed SVG room grids or assume where interior rooms, kitchens, garages, or walls sit.
   - **Always hunt for real floor plans first:** Pull the full MLS listing photo gallery (e.g., NWMLS `nwmls.com` / `bpp.mlsgrid.com`, brokerage mirrors like Coldwell Banker / Windermere, Redfin, Zillow, or virtual-tour/CubiCasa/iGuide/Matterport links) — real architectural floor plans are very often the **last 2–4 high-white-pixel photos (`>75%` near-white background)** in the MLS gallery! Also check City/County permit portals (`docs.cob.org`) and always pull the official **County Assessor exterior measurement sketch**.
   - **When real floor plans exist (CubiCasa / iGuide / Matterport / Permit plans):** Embed the **actual full-resolution floor-plan scans directly** in an interactive floor-by-floor viewer (Main / Upper / Lower / Assessor Sketch) with click-to-zoom lightbox and an explicit compass orientation guide (`← North Left · ↓ West Bottom`, etc.). Never re-draw them as fake boxes!
   - **When NO real interior floor plan exists anywhere:** Embed **only the real County Assessor exterior measurement sketch** alongside a plain-English room list by level from MLS, explicitly stating *"No interior floor plan was published in MLS or public records; verify interior room arrangement in person."* Never invent a diagram.
   - **Mandatory Overhead Winter & Summer Sun-Path Diagram:** Include an intuitive **Overhead Plan-View Sun-Path Diagram** overlaid directly on the true-scale parcel polygon & house (showing Dec 21 Winter vs. Jun 21 Summer sunrise/noon/sunset arcs and actual tree shade cones) alongside the 360° horizon-vs-solar-arcs & 1:1 noon solar-ray explorer.
6. **Verify property lines and house position on LiDAR before claiming shade or yard freedom.** Always overlay the exact GIS parcel polygon on both the latest aerial AND `lidar_dsm_parcel.jpg`. Cross-check `--house-dx-ft` / `--house-dy-ft` against the **orthorectified 3D LiDAR DSM** (not tilted orthophotos, which can carry 20–30 ft of roof parallax!). Explicitly state who owns any major shade trees or neighboring woods.
7. **Always inspect recorded CC&Rs AND active liens/bridge loans.** Even when MLS says `"No HOA"`, download and OCR the recorded subdivision Covenants/Restrictions (often recorded shortly before or right after the Final Plat) and check recent Deeds of Trust + Reconveyances (plus seller-name searches!) to spot bridge loans, maturity dates, simultaneous replacement-home buys, and realistic seller payoff floors.
8. **Reproducible build pipeline.** Keep every deck generated by a clean Python builder script that injects `sun_audit.json`, official permit JSON, exact GIS vertices, and compressed JPEG base64 assets (1000–1500px max dim, quality ~0.78–0.84).

---

## 2. Standardized 7-Phase Primary-Source Research Protocol

Execute all 7 phases before drafting slides. Record exact IDs (Parcel/Geo ID, Prop ID, AFNs/Recording Numbers, Permit Numbers, Code Sections, GIS Layer Dates).

### Phase 1 — Parcel Identity, Listing Baseline & Jurisdiction
- Resolve listing URL to exact street address, asking price, price-cut history, days on market (DOM), bed/bath/sq ft, lot size, year built, builder, upgrades, and MLS number.
- **Pull the full MLS listing photo gallery & real floor plans:** Even if Redfin blocks headless bots (`202`/WAF), **NWMLS (`nwmls.com/home-details/...` → `bpp.mlsgrid.com/images/...`)** and brokerage sites (e.g., `coldwellbankerhomes.com`) serve the complete MLS photo set and virtual tour links cleanly! Scan every photo in the gallery (and flag any image with `>75%` near-white pixels) to catch uploaded **CubiCasa / iGuide / architectural floor plans**, plus verify actual garage orientation, view photos, yard condition, and any open-loft / basement / wine-cellar spaces that clarify Assessor discrepancies!
- Pull **County Assessor** record (`Prop ID`, `Parcel/Geo ID`, legal description, plat name/year, owner name & mailing address [flag foreign owners for **FIRPTA IRC §1445**!], land use code, improvement breakdown by floor & quality grade, roll value history 2008–present, tax levy breakdown & 4-year payment status).
- Download the **Assessor measurement sketch** and **all historical street photos** using Playwright `ctx.request.get(...)` inside the live Assessor session (ASP.NET `Sketch.aspx` / `ImageRetriever.aspx` require session cookies and return HTML to plain `curl`). OCR timestamps on photos.
- Identify **exact jurisdiction** (City vs. Unincorporated County), neighborhood/subarea zoning, and any **overlay district** (Lake Whatcom `WCC 20.51`, Lake Samish/Padden `WCC 20.71`, Shoreline `Title 23`, UGA, or private CC&Rs).

### Phase 2 — True-to-Scale Geometry, Topography & Aerial Time Machine
- Pull the exact **GIS parcel polygon** (convert Web Mercator EPSG:3857 via `cos(lat) * 3.28084` to exact ground feet!) and adjacent neighbor parcel polygons.
- Pull **multi-year aerial orthophotos** (City `Imagery/Photo_2016`, `Photo_2019`, `Photo_2022` or County `Aerial_2024`..`2013`) AND generate a clean parcel-line overlay (`aerial_parcel_overlay.jpg`) to check retaining walls, driveways, hedges, and past neighboring logging/clearing.
- Download and visually verify the **quarter-section Assessor Tax Map** (`-02` NE, `-03` NW, `-04` SW, `-05` SE) and the **recorded Final Plat** PDF scan so surveyed lot dimensions and platted easements are 100% verified.
- Extract the **bare-earth slope profile** (`ns_profile` / `ew_profile` from USGS 3DEP 1m DTM via `sun_audit.py`) to compute true slope grade (%) and explain daylight/walk-out levels and retaining walls.
- Generate a **1-mile context/neighborhood map** showing nearby parks/open-space acquisitions, highways/interstates, creeks, and large adjacent private tracts.

### Phase 3 — Physical Hazards, Utilities & Official Schools
- **Floodplain:** Query **FEMA NFHL** REST MapServer (or regional official mirror if FEMA resets TLS) for Flood Zone (`X` vs. `AE/A`) and distance to nearest flood hazard area.
- **Wetlands, Streams & Shoreline:** Query **USFWS NWI**, City/County critical-area layers, and Shoreline buffers (200 ft from OHWM).
- **Geology, Seismic & Landslides:** Query **WA DNR Geologic Portal** (surface geology, liquefaction susceptibility, seismic site class, landslide inventory, radon) and translate every rating into plain English.
- **Utilities (Never Assume From Tax Codes!):** Verify drinking water source (municipal water vs. private well vs. raw lake intake) and sewer vs. septic (e.g., confirm whether a named "Water District" is sewer-only). Verify gas, storm drain stub rules, and fire/police service.
- **Schools (Official GIS + Performance + Distance + Bussing — Never Listing Copy!):**
  - Point-in-polygon query on official school attendance layers (`maps.cob.org/arcgis4/rest/services/Maps/ReportLayers/MapServer/{11,12,13}` in Bellingham SD #501).
  - Pull **official WA OSPI Report Card data** directly via Socrata Open Data API (`data.wa.gov`: Assessment `qh4i-zmju`, Graduation `isxb-523t`, Enrollment `wvqy-yp3m`) for ELA/Math/Science proficiency and 4-year graduation compared against district & state averages.
  - Compute **exact road distance & drive time** (`router.project-osrm.org/route/v1/driving/...`) to each assigned school, verify **yellow school bus eligibility** (e.g., Bellingham SD Policy 6600 >1.0-mile road radius + `Infofinder i` stop lookup), and check youth public transit (WA **Youth Ride Free** for riders 18 & under on WTA).
- **Nearest Playgrounds, Groceries & Walk / Bike Reality (With True Elevation Climb!):**
  - Query official municipal Parks GIS (`maps.cob.org/arcgis4/rest/services/Maps/Grp_Places/MapServer/10`) to find **every nearby park** (never miss neighborhood pocket playgrounds!), verify which parks actually have playground equipment / spray parks vs. trail-only open space, and compute road distances & walk/hill notes.
  - Compute exact road driving distance & minutes to every nearby major grocery store / co-op.
  - Audit **walkability & bikeability to real local destinations** (e.g., Historic Fairhaven, Downtown, Lake Padden, trailheads, waterfront): sample exact bare-earth elevation at both home and each destination from `dtm_far.tif` (`rasterio`) to report **real vertical climb returning home** (distinguishing flat/ridge bike rides from e-bike/workout hill climbs!) and query municipal Bike Routes / Bike-Friendly Trails / Sidewalks GIS (`Maps/Grp_Transportation/MapServer/{14,15,16,28}`).

### Phase 4 — 3D Sun, Canopy & Seasonal Sun-Path Audit (Mandatory Script!)
Run [`scripts/sun_audit.py`](scripts/sun_audit.py) centered on the **actual house roof**:
1. Run an initial pass or inspect `lidar_dsm_parcel.jpg` (true orthorectified 1m airborne LiDAR DSM with red parcel outline!) to verify the exact house offset `--house-dx-ft` and `--house-dy-ft` relative to the parcel bounding-box center. **Never rely solely on tilted aerial orthophotos for house coordinates** — roof parallax can shift apparent house centers by 20–30 ft!
2. Record the live **OpenStreetMap 300m audit** (exact mapped trees, hedges, and building heights — explains how automated listing sun scores behave).
3. Record **6-zone clear-sky and cloud-adjusted (`KBLI`) hours** across Dec 21, Equinox, Jun 21, and annual open-sky share, plus **exact Dec 21 vs. Jun 21 solar azimuths and elevation arcs** for the overhead sun-path diagram.
4. Classify every major shade source as **on-lot** vs. **off-lot (neighbor-owned)** and note any covenant tree-height caps.

### Phase 5 — Title Chain, Active Liens/Bridge Loans, Recorded CC&Rs & Neighbors
- Query **County Auditor** by BOTH **16-digit Parcel/Geo ID** (`#Criteria_Filter_PropertyId`) AND **current owner's last name** (`#Criteria_Filter_LastName`), plus subdivision/plat records:
  - Check every **un-reconveyed Deed of Trust** — download & OCR recent loans to identify **short-term bridge loans** (e.g., UpEquity, Orchard, Knock), principal balances, maturity dates, and simultaneous replacement-home deeds (huge seller-motivation & payoff-floor insight!).
  - Download & OCR the **Final Plat** and **recorded Covenants/CC&Rs + any Amendments** even if MLS says `"No HOA"`. Check expiration/auto-renewal clauses (`§IX`), enforcement/attorney-fee clauses (`§VI`), tree/view caps, fence limits, RV/boat rules, poultry bans, color palettes, and side/rear easements.
- Audit **immediate neighbors and abutting large tracts** (Assessor ownership, acreage, zoning, and aerial change history — flag privately owned timber/development tracts behind the fence vs. dedicated public parkland!).

### Phase 6 — Valuation Trajectory, Tax Estimator & Complete Permit Audit
- Pull **multi-year Assessed Value history (2008–present)** vs. prior sales and current ask; calculate exact effective tax rate (`2026 tax / 2026 assessed`) and build an interactive closing-price tax estimator (modeling BOE appeal savings when closing below assessment, or modest post-sale reset).
- Pull **ALL official permits** (City of Bellingham: `maps.cob.org/arcgis4/rest/services/Maps/ReportLayers/MapServer/26` `D_Permits`; Unincorporated Whatcom: Tyler Civic Access searched by 16-digit Geo ID; plus WA L&I electrical records when relevant).
- **Reconcile square footage, room counts, expired permits, and system ages:** Check whether an older "Expired" original build permit was cleanly closed out by a later "One Time Final Inspection" permit, reconcile Assessor vs. MLS bedroom/bath counts against total permitted gross sq ft, and chart the age of every major CapEx system (roof, furnace/A/C, water heater, retaining walls, siding/windows).

### Phase 7 — Day-2 Living Rules & Zoning Reality
- Synthesize **City/County statutory code** AND **stricter private CC&R overrides** for real-world homeowner projects:
  - ADUs / DADUs / Middle Housing (check WA `HB 1337`/`HB 1110`, City `BMC 20.10.036` & Dec 2025 Ord `2025-12-032`, County `WCC 20.80.910`, AND whether pre-2023 private covenants restrict detached units or views).
  - Tree removal & planting (`BMC 16.60` vs. County watershed rules vs. CC&R tree height caps).
  - Seasonal clearing/earthwork windows (explicitly confirm whether the parcel is inside or outside Lake Whatcom / Lake Samish Oct–May clearing bans!).
  - Everyday living: patios/shops, perimeter easements, RV/boat parking, backyard chickens, fences, exterior colors, and rentals.

---

## 3. Lean 5-Chapter, 15-Slide Architecture (Zero Redundancy)

Keep every standalone home editorial report tight across 5 clear chapters (`section.chapter[id]`), with every section owning one clear job and using `<details class="note">` for deeper tables and statutory details:

| Ch | Chapter Title | Sections (Scrollable Editorial Baseline) |
|---|---|---|
| **1** | `1. Overview` | **01. The Story at a Glance:** Hero street photo (lightbox) + interactive 4-highlight switcher explaining the 4 biggest primary-record discoveries (brief teasers only — no clause lists!) + 4-stat summary strip.<br>**02. Neighborhood, Utilities & Surrounding Land:** Clickable 1-mile context map + municipal utilities & watershed status + nearby public parkland vs. adjacent private tracts (`<details>` for zoning).<br>**03. Daily Family Life: Schools, Playgrounds, Groceries & Walk/Bike:** Interactive 4-tab explorer with data charts covering **(a) Schools & Bussing** (official OSPI ELA/Math/Science & graduation vs. state avg, exact road miles, yellow-bus & youth transit eligibility), **(b) Nearest Playgrounds & Parks** (verified municipal parks GIS distinguishing equipped playgrounds vs. trail-only open spaces), **(c) Nearest Groceries**, and **(d) Walk & Bike** (exact miles + real USGS DEM vertical climb returning home + municipal bike-route/trail GIS to Downtown, Fairhaven, Lake Padden, etc.). |
| **2** | `2. House & Lot` | **04. Real Architectural Floor Plans:** Interactive level-by-level viewer embedding the **actual full-res MLS floor-plan scans** (e.g., CubiCasa Main / Upper / Lower plans) + official `Assessor Measurement Sketch` — with explicit compass orientation notes & `<details>` bed/bath/permit reconciliation. *(Never draw fake room boxes; if no interior floor plan exists anywhere, show only the real Assessor sketch + honest room list.)*<br>**05. True-to-Scale Lot Geometry & Easements:** Strict `1:1` SVG from exact GIS polygon (`Setbacks & Easements` / `House, Drive & Trees` / `Neighbors` toggles) + clickable `Final Plat / Tax Map` switcher + `<details>` exact boundaries & storm-drain rules.<br>**06. Slope, Retaining Walls & Natural Hazards:** `1:1 / 2×` bare-earth slope cross-section + plain-English hazard checks (FEMA, wetlands, landslides, seismic/liquefaction with `<details>` definitions) + site-specific physical watch items.<br>**07. Visual History & Key Listing Photos:** Interactive `Street Photos` / `GIS Aerials` / `Key MLS Photos` switcher highlighting exterior upkeep, neighboring land changes, and actual view/yard/garage reality. |
| **3** | `3. Sun & Shade` | **08. Winter & Summer Sun Paths Over the Lot:** **Overhead Plan-View Sun-Path Diagram** overlaid directly on the true-scale lot & house (Dec 21 Winter vs. Jun 21 Summer arcs, times, and shade cone) + clickable `2023 LiDAR / Latest Aerial` switcher + plain-English shade ownership note.<br>**09. Hour-by-Hour Seasonal Sunlight Explorer:** Interactive 6-zone switcher driving the 360° Horizon-vs-Solar-Arcs SVG + strict `1:1` N–S Noon Solar-Ray Cross-Section + clear/cloud stats + `<details>` methodology. |
| **4** | `4. Title, Money & Permits` | **10. Ownership, Title & Active Liens / Seller Motivation:** Clickable ownership & financing timeline + clickable scanned primary deed/bridge loan document + `<details>` payoff floor & FIRPTA check.<br>**11. Valuation History & Annual Tax Estimator:** 2008–present valuation chart vs. prior sales & ask + interactive closing-price tax slider + `<details>` full paid tax-district table.<br>**12. Official Permits & Major System Ages:** Filterable official permit table + visual Major System Age bar chart (roof, HVAC, water heater, retaining walls, siding) + plain-English closeout/gap explanation. |
| **5** | `5. Rules & Offer` | **13. Living Rules: Recorded Covenants & "Can I Do This Project?" (Single Source of Truth):** Interactive 6-project switcher synthesizing City/County code, private covenants, and seasonal timing paired directly with the clickable scanned covenant/HOA page + `<details>` enforcement & renewal rules (zero repetition across chapters!).<br>**14. Honest Pros, Trade-Offs & Unknowns:** Balanced 3-column synthesis strictly about *this* home: What Is Genuinely Strong / Real Trade-Offs & Risks / What Must Be Verified In Person.<br>**15. Pre-Offer Strategy & Persisted Checklist:** Interactive offer posture pills + listing-agent questions + `localStorage`-persisted 7-item checklist + **"Copy Summary"** button. |

*(Only add an extra section if the specific home has a major unique issue — e.g., raw lake drinking-water intake, lot-consolidation risk, or an active zoning/UGA transition.)*

---

## 4. Verified Primary-Source Endpoints & Operational Gotchas

### National / Statewide
- **USGS 3DEP 1m Bare-Earth DEM:** `https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage` (`sun_audit.py` uses `curl -4` and `360×360` far-DTM grid to prevent IPv6 failures and 504 timeouts)
- **Meta/WRI 1m Canopy Height Model (COG, public S3):** `https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/<BingQuadKey_z9>.tif`
- **OpenStreetMap Live API:** `https://api.openstreetmap.org/api/0.6/map?bbox=w,s,e,n`
- **FEMA Effective Floodplains:** Primary `https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query`; **Whatcom mirror fallback** if FEMA resets TLS: `https://services.arcgis.com/XG15cJAlne2vxtgt/arcgis/rest/services/WA_Whatcom_Web_Effective/FeatureServer/3/query`
- **USFWS NWI Wetlands:** `https://fwspublicservices.wim.usgs.gov/wetlandsmapservice/rest/services/Wetlands/MapServer/0/query`
- **WA DNR Airborne LiDAR Hillshade:** `https://lidarportal.dnr.wa.gov/arcgis/rest/services/lidar/wadnr_hillshade/MapServer/export` — 2023 Cascades North WALI = layer `1041` DSM / `1054` DTM; fallback 2017 North Puget = layer `482` DSM
- **WA DNR Geology & Ground Response:** `https://gis.dnr.wa.gov/site1/rest/services/Public_Geology/` (Liquefaction, Seismic Site Class, 100K Surface Geology, Landslides, Radon)
- **WA OSPI School Report Cards (Socrata Open Data API, public JSON):** `https://data.wa.gov/resource/<id>.json` (`qh4i-zmju` = 2024–25 SBAC/WCAS Assessment, `isxb-523t` = 2024–25 4-Yr Graduation, `wvqy-yp3m` = 2025–26 Enrollment)
- **Road Distance & Drive Time (OSRM):** `https://router.project-osrm.org/route/v1/driving/<lon0>,<lat0>;<lon1>,<lat1>?overview=false` *(Note: public OSRM demo only runs driving profile — estimate walking times separately from road/trail miles at ~3 mph + slope caveat!)*
- **Esri World Street Basemap (context maps):** `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/export`

### Whatcom County & City of Bellingham Specific
- **Whatcom County Assessor / Treasurer:** `https://property.whatcomcounty.us/propertyaccess/Property.aspx?cid=0&year=2026&prop_id=<ID>` (download `Sketch.aspx` & `ImageRetriever.aspx` inside the live Playwright browser session via `ctx.request.get(...)`!)
- **Whatcom County Tax Map PDFs:** `https://property.whatcomcounty.us/MapPDFs/<TTRRSS>-<NN>.pdf` (visually verify `-02/-03/-04/-05` matches the parcel's quarter-section!)
- **Whatcom County GIS:** `https://gis.whatcomcounty.us/arcgis/rest/services/` (use `curl -4` to avoid IPv6 stalls!)
- **Whatcom County Auditor (Recorded PDFs):** `https://recording.whatcomcounty.us/Disclaimer` → click `button.btn-primary` → search by `#Criteria_Filter_PropertyId` (`16-digit GeoID`), `#Criteria_Filter_LastName`, `#Criteria_Filter_OriginalNumberStart`, or Kendo combobox JS for `#Criteria_Filter_Subdivision`; download PDFs in-session via `/DocumentImage/<AFN>?year=<YYYY>&itemId=<NNNNNN>` and OCR via macOS Swift `PDFKit` + `Vision`.
- **Whatcom PDS Permits (Unincorporated):** `https://whatcomcountywa-energovweb.tylerhost.net/apps/SelfService#/search` — **search by 16-digit Parcel/Geo ID** (street search often returns 0!).
- **City of Bellingham GIS (`https://maps.cob.org/arcgis4/rest/services/` — note `arcgis4`, NOT `arcgis`!):**
  - `Maps/ReportLayers/MapServer/2` (`Tax Parcel Polys`), `5` (`plan_ZoningSubAreas`), `10` (`env_SubWatersheds`), `11/12/13` (**Official Bellingham SD #501 ES/MS/HS boundaries**), `16` (`D_Projects`), `17` (`land_Subdivision`), and **`26` (`D_Permits` — complete structured City permit history!)**.
  - `Maps/Grp_Places/MapServer/10` (**Official City Parks & Open Spaces**) and `8` (`Schools`).
  - `Maps/Grp_Transportation/MapServer/{14,15,16,28}` (**Bike Routes, Bike-Friendly Trails, Sidewalks & Trails**).
  - `Imagery/Photo_2016`, `Imagery/Photo_2019`, `Imagery/Photo_2022` (`MapServer/export`).
- **City of Bellingham Code:** `https://bellingham.municipal.codes/BMC/20` (`20.00.150` Samish, `20.30.040` RS standards, `20.10.036` ADUs, `16.60` Trees).
- **Whatcom County Code:** `https://ecode360.com/WH4023` (`20.51` Lake Whatcom, `20.71` Lake Samish, `20.80.910` ADUs, `20.80.735` seasonal clearing, `20.80.210` setbacks, `20.83.070` lot consolidation).

---

## 5. Mandatory Quality Gate Before Delivery

Run `~/.agents/skills/interactive-explainer/scripts/verify_explainer.py` (or [`scripts/verify_deck.py`](scripts/verify_deck.py), which delegates to it) before delivering any report:

```bash
uv run --with playwright python ~/.agents/skills/interactive-explainer/scripts/verify_explainer.py /path/to/report.html --screenshots /tmp/verify_<slug>
```

1. **Zero automated defects across default AND interactive states:** `0` console/page errors, `0` broken images, `0` horizontal overflow (`docScrollW <= docClientW + 1`) across Desktop (`1440×900`, `2560×1440`) and Mobile (`390×844` portrait, `844×390` & `667×375` landscape) in Light and Dark mode, `0` SVG text clips, and **`0` pairwise SVG `<text>` overlaps**.
2. **Self-containment & plain-English prose audit:** Verify zero references to other houses/explainers (unless comparison was explicitly requested) and zero undefined acronyms or telegraphic fragments.
3. **Visual screenshot inspection:** Open and visually inspect captured Light & Dark desktop and mobile PNGs across key chapters (Overview, Floor Plans, Site Blueprint, Slope, Overhead Winter/Summer Sun Path, Seasonal Sun Explorer, Timeline, Permits/CapEx, Covenants, Strategy/Checklist). Fix any text clipping, crowded labels, or layout issues, then re-verify cleanly.

After the gate passes, publish the deck on personal machines and give Bryan the Library link. Reuse the slug for later versions of the same property:

```bash
~/script/library-publish /path/to/deck.html --slug <property>-due-diligence --category home-research --note "<what changed>"
```
