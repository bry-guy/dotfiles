---
name: home-selling
description: Primary-source home-selling research, comp valuation, 1–2 year micro-market trend analysis, pre-listing renovation ROI modeling, and beat-median-DOM pricing strategy. Interviews the homeowner on post-purchase upgrades, wear, quirks, and occupancy, then produces a standalone offline interactive seller playbook HTML explainer. Use whenever the user asks how to price, prep, renovate, or sell a home without going stale.
---

# Home-Selling Research, Comps, Pre-Listing ROI & Pricing Playbook

Turn a homeowner's street address into a **primary-source-verified, comp-driven selling & pre-listing ROI strategy** built on the `interactive-explainer` skill — designed specifically to **sell cleanly prior to Median Days on Market (DOM)** without leaving money on the table or wasting months on negative-ROI remodels.

> **Prerequisite:** Also load `interactive-explainer` (`~/.agents/skills/interactive-explainer/SKILL.md`) for warm editorial styling, system-aware Light/Dark mode, clean charts, and Playwright visual verification.

---

## 1. Non-Negotiable Seller-Side Principles

1. **Mandatory Homeowner Interview BEFORE Pricing or Recommending Prep.**
   - Public records and old MLS photos are almost always stale — they miss post-purchase flooring, HVAC/A/C installs, landscaping, converted rooms, cosmetic wear, pet enclosures/quirks, and whether the home will be sold **vacant** or **occupied**.
   - Always run **one concise, structured interview (`ask_user_question`)** after pulling the public baseline (Assessor, permits, old listing specs) to capture:
     - Upgrades completed since purchase (kitchen/baths, floors, paint, HVAC/roof/sewer, landscaping/decks, room conversions).
     - Honest current condition & cosmetic wear items + any polarizing quirks (e.g., catios, bold paint, specialty built-ins).
     - Occupancy setup (**vacant vs. occupied**), target launch window, and monthly carrying cost (mortgage P&I + escrow!).
2. **Primary-Source Micro-Market Sales Beat Generic Portal Estimates.**
   - Pull **actual County Assessor recorded sales within 0.35–0.50 miles** over the last 2–3 years (e.g., King County GIS `Property/KingCo_PropertyInfo/MapServer/3` or Whatcom Assessor sales) to compute **true quarterly median sale prices** right in the home's micro-neighborhood — exposing seasonal peaks/troughs and 1–2 year trajectory without brokerage spin.
   - Pair primary County sales with **8–12 verified recent closed comps** (last 3–9 months, matching era, lot size, finished sq ft, beds/baths, parking, and condition) plus active/pending competition, recording exact **List Price, Sold Price, Sale-to-List %, $/sq ft, and Days on Market (DOM)**.
3. **Beat-Median-DOM Pricing Discipline (Avoiding the "Stale Listing Cliff").**
   - Anchor the entire pricing strategy around **local Median DOM** (distinguishing Spring Peak vs. Fall/Winter Trough!).
   - Quantify what happens when an overpriced home misses the crucial first 7–14 days (first-weekend traffic drop-off, stigma after 2× median DOM, average price-cut discount, plus monthly carrying cost of mortgage + taxes + insurance).
   - Always present **three concrete list-price strategies** side-by-side:
     - **Option A — Sharp Launch (Recommended to Beat Median DOM):** Priced slightly under comp midpoint to trigger first-weekend urgency, clean contingencies, and multiple offers.
     - **Option B — At-Market Value Anchor:** Priced squarely at comp-adjusted fair value; sells near list in ~1× median DOM if turnkey and well-staged.
     - **Option C — Aspirational / Test-the-Market (Stale Risk):** Priced at top-quartile comps; high risk of crossing 2× DOM and netting *less* after price cuts + extra months of carrying cost.
4. **Honest Net Pre-Listing ROI Math (Include Carrying Cost of Delay!).**
   - Evaluate every candidate pre-listing project using **Net Value Impact**:
     `Net Lift = Estimated Resale Lift − Direct Project Cost − (Delay Weeks × Weekly Carrying Cost)`
   - Ground estimates in the latest **JLC Cost vs. Value Report (local metro)** + local staging/paint/trade pricing + buyer friction impact (DOM reduction!).
   - Clearly separate **High-ROI Fast Wins** (vacant staging, crisp neutral interior paint, worn-floor scuff touch-ups, deep clean/window wash, pre-listing home inspection + sewer scope, neutralizing polarizing quirks) from **Value Traps** (full kitchen or bathroom gut remodels right before listing, which typically recoup only ~45–55% immediately while adding 2–4 months of carrying costs and risk missing peak spring buyers!).
5. **Complete Seller Net-Proceeds Math (No Surprises at Closing).**
   - Model exact closing deductions interactively by closing price:
     - **Washington Graduated REET** (Effective Jan 1, 2027 per RCW 82.45.060: State `1.10%` up to `$551k`, `1.28%` `$551k–$1.551M`, `2.75%` `$1.551M–$3.051M`, `3.00%` `>$3.051M` + local municipal REET, e.g., Seattle `0.50%`!)
     - Listing + buyer-brokerage commissions (configurable slider, e.g., `4.5%–5.5%`)
     - Title/escrow/recording fees (`~$3,500–$5,000`), pre-listing prep & staging budget, mortgage payoff, and **IRS §121 primary-residence exclusion** (`$500k` MFJ / `$250k` Single capital gains check!).

---

## 2. Reproducible 6-Phase Home-Selling Research Protocol

1. **Phase 1 — Subject Property Public Audit & Zoning Upside:**
   - Pull County GIS/Assessor parcel geometry, lot size, assessed value trend, tax bill, prior sale date/price, and **all City building/trade/electrical/side-sewer permits** (e.g., Seattle SDCI Socrata `76t5-zqzr`, `k44w-2dcq`, `c4tj-da3k`).
   - Check recent zoning upside that expands the buyer/investor pool (e.g., Seattle Jan 2026 **One Seattle Plan / HB 1110 Neighborhood Residential `NR`** ADU/DADU/stacked-unit density allowances on 5,000+ sf lots!).
   - Pull a clean 1-mile neighborhood context map and latest aerial orthophoto.
2. **Phase 2 — Homeowner Interview (`ask_user_question`):**
   - Present the public baseline briefly and gather post-purchase upgrades, wear items, quirks, occupancy (vacant vs. occupied), and target timeline in one crisp 2–4 question call.
3. **Phase 3 — 1–2 Year Micro-Market & Seasonal Trend Analysis:**
   - Aggregate primary County recorded sales within ~0.4–0.5 miles by quarter over the past 2–3 years to chart real micro-neighborhood median price & volume trends.
   - Pull current ZIP/neighborhood Redfin & NWMLS metrics: rolling median price, YoY %, $/sq ft, **Median DOM** (current vs. prior year), sale-to-list %, and months of inventory.
4. **Phase 4 — Verified Comps Matrix & Condition Adjustments:**
   - Enrich 8–12 closely matched recent closed sales (plus notable active/pending competitors) with exact sale date, price, $/sf, DOM, beds/baths, finished sq ft, lot size, parking, and condition/update notes.
   - Explicitly adjust comps for the subject home's real unrecorded advantages (e.g., Central A/C, premium hardened wood floors, hardscaped outdoor kitchen/deck, finished flex TV room) and minor wear items.
5. **Phase 5 — Pre-Listing Prep ROI & Beat-Median-DOM Playbook (Scrollable Editorial HTML):**
   Build on `interactive-explainer/template.html` (`680px` prose + `1040px` wide breakouts, sticky topbar with `Contents` + `◐` toggle, no slide chrome) with focused chapters:
   - **01 · Executive Pricing Verdict & Seller Dashboard** (recommended list range, expected close band, target DOM, net equity)
   - **02 · Your Home Today: Public Record vs. Actual Upgrades** (aerial + context map + side-by-side table showing what Assessor/Redfin miss vs. your real post-purchase value-adds + NR zoning upside)
   - **03 · 1–2 Year Micro-Market & Seasonal Curve** (primary County quarterly median chart + Redfin/NWMLS YoY & DOM indicators + Spring vs. Winter timing math)
   - **04 · Verified Neighborhood Comparable Sales (Comps Explorer)** (filterable 8–10 comp table + $/sq ft vs. Sq Ft scatter/bar positioning chart showing where the subject home sits!)
   - **05 · Understanding the Stale-Listing Cliff & Carrying Cost** (DOM vs. sale-to-list decay visual + monthly carrying cost burn)
   - **06 · Pre-Listing Renovation & Prep ROI Builder (Interactive!)** (toggleable checklist of prep items vs. major remodels updating Total Prep Cost, Est. Resale Lift, Net ROI, and Delay Weeks in real time — grounded in JLC Seattle Cost vs. Value + local trade quotes!)
   - **07 · Addressing Quirks, Staging Vacant & Pre-Inspection Strategy** (tactical guidance on vacant staging, paint/floor touch-up, polarizing features like built-in pet enclosures, and pre-inspection + sewer scope to invite clean non-contingent offers)
   - **08 · List-Price Strategy Simulator (Beat Median DOM)** (interactive 3-posture switcher: Sharp Launch vs. Market Anchor vs. Aspirational Risk)
   - **09 · Seller Net Proceeds, WA REET & IRS §121 Calculator** (interactive closing-price & commission sliders computing exact graduated WA REET, fees, prep, mortgage payoff, and walk-away cash!)
   - **10 · Week-by-Week Launch Timeline & Persisted Seller Checklist** (`localStorage` checklist + Copy Summary button)
6. **Phase 6 — Mandatory Visual Verification Gate:**
   - Verify via `uv run --with playwright python ~/.agents/skills/interactive-explainer/scripts/verify_explainer.py <deck.html> --screenshots /tmp/verify_sell` across desktop (`1440×900`, `2560×1440` Light & Dark) AND mobile (`390×844` portrait, `844×390` & `667×375` landscape) under real `CSP: sandbox` (`0` errors, `0` zoom-out, `0` overflow, `0` SVG clips/overlaps) and visually inspect captured screenshots before delivering clickable `file://` links.
