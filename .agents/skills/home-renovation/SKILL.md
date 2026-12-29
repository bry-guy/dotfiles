---
name: home-renovation
description: Plan, visualize (via Nano Banana / Gemini image editing on real room photos), and locally price residential home renovations grounded in actual floor plans, CAD/permit archives, and two realistic quality tiers (Median 50th %ile & Upper-Third ~70th–75th %ile). Use whenever the user asks to design, visualize, or estimate costs for remodeling rooms, floors, stairs, kitchens, bathrooms, or layouts on a home.
---

# Home Renovation Planner, Visualizer & Local Cost Estimator

Turn a homeowner's renovation ideas ("replace dark LVP + stairs with light-honey Välinge wood", "open up the primary bath with a window shower and 6'3"-friendly soaking tub") into a **plan-grounded, photo-edited visual concept & local-market budget explainer** built on the `interactive-explainer` skill.

> **Prerequisite & Modular Sub-Skills:**
> - Always load `interactive-explainer` (`~/.agents/skills/interactive-explainer/SKILL.md`) for the scrollable editorial layout (`680px` prose + `1040px` wide breakouts, `<details class="note">` progressive disclosure, no slide chrome or containeritis), desktop + mobile portrait/landscape responsiveness, 1:1 uniform scale, and `verify_explainer.py`.
> - **Parallelize multi-scope renovations!** When a project spans multiple independent scopes, spawn parallel subagents — one per domain sub-skill + parallel Nano Banana (`image-generator`) visual renders:
>   - `home-interior-layout` — angled laundry/pantry/mudrooms, deep upstairs coat closets, primary bath wet zones, IRC fire separation & NEC GFCI checks.
>   - `home-structural-basement` — daylight-basement earthen mounds, stepped footings (`45°` bearing cone), elevated PT storage decks vs. structural excavation, exterior concrete-wall doors.
>   - `home-yard-outdoor` — backyard cut-and-fill vs. `<4 ft` retaining-wall permit rules, tree/view-covenant compliance, fence-line privacy screens, under-deck catios & convertible infrared sunrooms (WSEC unconditioned trap).

---

## 1. Non-Negotiable Grounding & Scope Rules

1. **Real Floor Plans & CAD/Permit Archives First — Instruct User Before Guessing Hidden Structure.**
   - Hunt for existing measured architectural floor plans first: MLS listing galleries (`nwmls.com` / `bpp.mlsgrid.com` CubiCasa, Matterport, iGuide scans), Matterport 3D tours, County Assessor exterior sketches, and online municipal permit portals (e.g., Bellingham `docs.cob.org` / eTRAKiT, Seattle SDCI, Whatcom PDS).
   - **Hard Public-Records Gate:** If original structural, framing, joist, or plumbing CAD/permit drawings are **not** directly downloadable online (common for pre-2010 residential builds), **explicitly instruct the user how to pull them** (exact city/county Permit Center phone number, email, records-request URL, and original permit number!) *before* finalizing structural wall removals, joist-load checks (e.g., ~1,000-lb filled soaking tub), or plumbing relocations.
   - **Never fabricate fake room layouts or dimensions.** Calibrate pixel-to-foot ratios from verified floor plans against official Assessor square footage, and always disclose `±5–8%` measurement tolerance until laser field-measured by a contractor.
2. **Preserve Real House Architecture in Conceptual Visuals (Nano Banana Pro Image Editing).**
   - Always pull **actual room photos** (MLS gallery or user-supplied photos) and pass them as **image reference blocks** into `codemode`'s `models.generateImages()` using **Nano Banana Pro (`google/gemini-3-pro-image`)** (falling back to `google/gemini-3.1-flash-image` / Nano Banana 2 if unavailable, or reporting exact image-model availability if none are configured).
   - **Prompt discipline:** Explicitly lock camera angle, window positions/views, ceiling slope, cabinetry/columns that stay, and door placements so renders show *this real house* transformed — never generic Pinterest stock rooms!
   - **Visual audit every render:** Always inspect every generated image before embedding; regenerate if windows disappear, walls hallucinate, or proportions break.
   - **House-authentic styles:** Match requested styles cleanly to the home's real architectural vernacular (e.g., Warm Northwest Transitional, Updated Pacific Craftsman, Organic PNW Spa for a 2001 Northwest Craftsman — avoiding jarring ultra-modern starkness or kitschy cabin clichés unless explicitly asked). When evaluating layout trade-offs (e.g., *Tub + Glass Shower* vs. *No-Tub Dual-Head Spa Shower*), render **both** options per style so the homeowner can compare apples-to-apples!
3. **Two Realistic Pricing Tiers ONLY: Median (~50th %ile) and Upper-Third (~70th–75th %ile).**
   - Skip unrealistic lowball/builder-grade DIY pricing! If a local market spans `$200–$400/sq ft`, quote **Median (`~$300/sq ft`)** and **Upper-Third (`~$375–$400/sq ft`)** — reflecting licensed, insured local general contractors/trade specialists, quality materials, clean waterproofing, and lasting craft.
   - **Never hide "gotcha" line items.** Always break out:
     - Demo & haul-away disposal
     - Subfloor leveling / framing / partition wall demolition & drywall patching
     - **Stairs priced separately per tread/riser** (never lumped into flat floor $/sq ft — specify flush stair noses vs. solid oak treads/risers & skirtboards!)
     - Baseboard / shoe-molding R&R + paint touch-up + appliance/furniture move
     - Plumbing rough-in / drain relocation + **freeze-safe exterior-wall routing** + water-heater capacity check
     - **IRC code triggers** (e.g., **IRC R308.4.5 tempered safety glazing** mandatory within 60" vertically of any shower standing surface, Kerdi/Hydro Ban exterior window flashing + sloped solid-surface sill, exhaust fan CFM/venting, GFCI/dedicated heated-floor circuits)
     - Custom 3/8" frameless glass enclosure (clear vs. Starphire low-iron + protective coating)
     - Municipal building/plumbing/electrical permit fees, **local WA sales tax** (e.g., Bellingham `8.8%`, Seattle `10.35%`), and **12–15% hidden-conditions contingency**.
4. **Ergonomic & Physical Fit Verification.**
   - Check real human ergonomics and IRC clearances: e.g., a **6'3" (75") adult male** needs a **66"–72" long soaking tub** with **16"–20"+ soaking water depth to overflow** (standard 60" builder tubs leave knees and shoulders cold!), `>=30"` toilet width (`15"` center to wall/glass), `>=24"` front fixture clearance, and `>=36"×36"` (ideally `42"×48"+` or `48"×60"+`) walk-in shower floor area.

---

## 2. Reproducible 6-Phase Renovation Workflow

1. **Phase 1 — Plans, Permit Archive Check & Room Photo Harvest:**
   - Query local permitting GIS/portal for original build & remodel permits; check whether downloadable PDFs/CADs exist. If not, record exact Permit Center contact info & permit IDs to instruct the user immediately.
   - Pull all real room photos (MLS gallery via `nwmls.com` / `bpp.mlsgrid.com` or user photos) and generate a numbered contact sheet to pick the clearest camera angles for each target room.
   - Calibrate exact room dimensions & net flooring/tile square footage (plus exact stair tread count!) from the real floor plan.
2. **Phase 2 — Architectural Feasibility & Code Check:**
   - Map load-bearing vs. partition walls, plumbing stack locations, exterior-wall window heights, safety-glazing triggers (`IRC R308.4.5`), structural loads (filled soaking tubs ~900–1,100 lbs), and HOA/CC&R rules if exterior work is involved.
   - Draft **strict 1:1 uniform-scale** existing vs. proposed layout diagrams (showing exact inch allocations along key walls).
3. **Phase 3 — Local Material & Trade Cost Research (Median + Upper-Third):**
   - Research current local-metro material unit prices (e.g., Välinge Woodura® / Bjelin hardened oak planks + flush stair noses, matte 20–40 mil LVP, 3–4mm engineered white oak, custom frameless glass, porcelain/zellige tile, 66"–72" soaking tubs, thermostatic rain valves) and local licensed labor rates.
   - Model every project at both **Median (~50th %ile)** and **Upper-Third (~70th–75th %ile)** including local sales tax, permits, and contingency.
4. **Phase 4 — Photo-Grounded Conceptual Rendering (Nano Banana Pro):**
   - Run `codemode` `models.generateImages()` with `google/gemini-3-pro-image` (Nano Banana Pro), passing `tools.read({ path })` on the real "Before" photos alongside tightly scoped architectural editing prompts.
   - Visually inspect every generated image (`read` tool) to confirm exact room geometry, zero hallucinated windows/doors, and clean style fidelity.
5. **Phase 5 — Build Standalone Offline Interactive Editorial Renovation Guide:**
   - Structure as a calm, scrollable editorial document (`template.html` — minimal sticky topbar with `Contents` + `◐` toggle, `680px` prose + `1040px` wide visual breakouts, no slide chrome) organized into focused chapters:
     1. **Hero & Executive Scope Summary** (plain-English overview + 3-column hairline `.facts` strip)
     2. **Plans, Measurements & City Archive Instructions** (real floor plan + exact Permit Center phone/email/permit # to pull structural drawings!)
     3. **Project 1 (e.g., Flooring & Stairs):** Interactive **Before ↔ After Nano Banana Pro Drag Slider (`.ba-wrap`)**, 3-Material Side-by-Side Comparison hairline table (e.g., Välinge Hardened Oak vs. Matte LVP vs. Engineered Oak — durability, waterproofing, acoustics, stairs, resale), and Median vs. Upper-Third breakdown.
     4. **Project 2 (e.g., Primary Bathroom):** **Nano Banana Pro Style × Layout Visual Studio** (2-up comparisons with Before toggle & `#lightbox` zoom!), True **1:1 Existing vs. Option A (Tub + Glass Window Shower) vs. Option B (Dual-Head Spa Shower)** Architectural Plan Switcher (`.plan-box`), and **Code & Engineering Watch-Outs** (IRC tempered glass, exterior-wall plumbing freeze safety, 1,000-lb tub joist load, water-heater sizing).
     5. **Sequencing, Live Scope & Cost Builder:** Smart construction order (e.g., demo/wet bath trades BEFORE new main-floor wood planks!) + interactive **Median vs. Upper-Third Scope & Cost Builder** (`.builder-row` checkboxes + option chips + `Copy my picks` button).
6. **Phase 6 — Mandatory Visual Verification Gate:**
   - Run `uv run --with playwright python ~/.agents/skills/interactive-explainer/scripts/verify_explainer.py <deck.html> --screenshots /tmp/verify_reno` across desktop (`1440×900`, `2560×1440` Light & Dark) AND mobile (`390×844` portrait Light & Dark, `844×390` & `667×375` landscape) under real `CSP: sandbox` (`0` errors, `0` zoom-out, `0` broken images, `0` overflow, `0` SVG clips/overlaps) and visually read captured screenshots before delivering clickable `file://` links.
