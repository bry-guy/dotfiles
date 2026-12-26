---
name: interactive-explainer
description: Build or upgrade standalone offline interactive HTML slide decks ("webui PowerPoint explainers") for teaching complex architecture, decisions, audits, or analyses. Use whenever the user asks for an interactive slide deck, webui presentation, explainer website, or to polish/decompose an existing explainer.
---

# Interactive Explainer Decks

Build self-contained, single-file offline HTML presentations that teach complex topics step-by-step and lead the reader to concrete decisions — warm editorial print craft, never neon dashboard slop.

## 1. Pedagogy & Narrative Structure (Read This Before Writing HTML)

A deck that reads like a glossary makes the reader nod along without getting them closer to a decision. Structure every explainer around **motivation, progressive discovery, and concrete choices**:

1. **Open with Motivation & the Real Situation (Slide 01).** Never open with an 8-card verdict wall or a definition dump. State *what decision is on the table*, *what today looks like*, and *what we're considering changing or verifying* — backed by an interactive switcher showing the competing worlds/paths visually.
2. **Earn Every Concept ("Build by Breaking" / Concrete Scenarios).** Introduce rules, layers, or constraints only after showing the concrete failure, risk, or Tuesday-afternoon workflow that forces them to exist.
3. **Low-Ceremony, Less-Wordy Slides — Decompose Ruthlessly.**
   - Target **60–140 words of visible prose per slide** (short 5–9 word headlines, crisp 1-line leads `<=20` words or omit when self-evident, max 2–3 short bullets per card `<=12` words each); treat >190 words or >3 dense text cards without a visual hero as a smell to trim or tuck into a collapsible `<details class="more">` disclosure!
   - Calm, generous whitespace beats jammed dashboards every time — let the visual, 1:1 drawing, or interactive totalizer carry the slide.
   - More clean slides always beat fewer crowded slides.
   - Explain domain jargon in plain English right before the numbers/mechanics that depend on it.
4. **Show Day-2 Reality & Real Trade-Offs.** Frame every option around the concrete workflow (*what files you open, what you actually pay, what annoyance you accept*), not abstract pros/cons.
5. **End with an Interactive Decision Builder (Final Slide).** Give the reader clickable choice pills (and/or a `localStorage`-persisted checklist) that update a live build/action plan in real time, paired with a **"Copy my picks to paste in chat"** button so they can reply in one click.

## 2. Visual & True-to-Scale Rules (Mandatory)

- **Visual-first & Interactive:** Every concept slide should carry a purposeful SVG diagram, simulator, stepper, toggle, scaled chart, or embedded primary-source image that *re-iterates* the explanation — not decorative boxes.
- **Strict 1:1 Uniform Scale on Spatial Drawings:**
  - Any parcel map, architectural footprint, floor plan, site blueprint, elevation cross-section, or map overlay **MUST use identical pixels-per-unit on both X and Y axes (`px_per_ft_x === px_per_ft_y`)** verified against primary source measurements/imagery.
  - Never squash or stretch a tall rectangle into a wide SVG box to fill horizontal space. Instead, place a tall 1:1 drawing in a 2-column split beside its controls/legend/readouts!
  - Always include a **graphic scale bar** (e.g., `0 — 20 — 40 ft`) and **orientation marker** (`↑ N` or explicit view direction). If an elevation profile offers vertical exaggeration, default to true 1:1 (when readable) or provide an explicit `1:1 True Scale / 2× Exaggerated` toggle and label the ratio prominently.
- **Honest Data Charts:** Start bar charts at zero, use linear proportional lengths, keep all axis/value labels strictly inside the `viewBox` with generous margins, and never let SVG `<text>` collide or clip at box edges.
- **Primary Evidence & Lightbox:** Embed photos, scans, sketches, and maps offline as base64 data URIs (JPEG ~85–88% for photos/large scans to keep file size reasonable) with click-to-zoom full-screen lightbox (`Esc` or backdrop click to close).
- **Zero Emojis, Zero Slop:** No emojis in UI chrome or headings, no glowing borders, no gradient soup, no card clutter. Use hairline rules, typography hierarchy, and restrained semantic accents (`--accent`, `--ok`, `--warn`, `--blue`).

## 3. Design System, Dark Mode & Fluid Scaling

Copy the starter shell from adjacent [`template.html`](template.html) — it already implements all required baseline tokens and behavior:

- **Warm Paper Light + Warm Charcoal Dark (System-Aware + Manual Toggle):**
  - Default follows `@media (prefers-color-scheme: dark)` automatically via `:root:not([data-theme="light"])`, plus `:root[data-theme="dark"]` for explicit override.
  - Header includes a compact `Theme: Auto / Light / Dark` button persisted in `localStorage` (`explainer_theme`).
  - **Every color in CSS AND inline/JS-generated SVGs must use semantic CSS custom properties** (`var(--bg)`, `var(--surface)`, `var(--surface-2)`, `var(--ink)`, `var(--ink-2)`, `var(--ink-3)`, `var(--line)`, `var(--line-strong)`, `var(--accent)`, `var(--accent-bg)`, `var(--accent-bd)`, `var(--ok)`, `var(--ok-bg)`, `var(--ok-bd)`, `var(--warn)`, `var(--warn-bg)`, `var(--warn-bd)`, `var(--blue)`, `var(--blue-bg)`, `var(--blue-bd)`). Never hardcode `#ffffff`, `#161513`, `#edeae2`, `#f5faf7`, or dark-on-dark fills in SVG attributes or card styles!
  - Light-background scanned documents/sketches live inside `.media-frame.doc` (clean crisp white backing with subtle border; slight luminance dampening optional only when comfortable, full crisp rendering in lightbox).
- **Fluid Responsive Scaling (iPhone Portrait/Landscape ↔ 14" MacBook ↔ 27" Studio Display):**
  - Root font-size scales smoothly: `html { font-size: clamp(14.5px, 0.45vw + 9px, 19.5px); }`, with `viewport-fit=cover`, `height: 100dvh`, `grid-template-columns: minmax(0, 1fr)` on `.deck` (mandatory so nowrap header chrome never widens the mobile layout viewport!), and `env(safe-area-inset-*)` padding for iOS Safari portrait & landscape. Never redefine `.controls`, `.seg`, or `.callout` in deck-specific `extra_css` after `template.html`'s `@media` blocks.
  - Mobile portrait (`<= 860px`): single-row horizontally scrollable chapter strip (auto-scrolling active chapter into view), full-width touch-friendly wrapping segmented controls (`>=38px`), `margin: 0` top-aligned slide scrolling, horizontally scrollable `.table-wrap` & `.scroll-viz` containers for wide charts/tables, and touch swipe left/right navigation.
  - Mobile landscape (`max-height: 520px` + `orientation: landscape`): ultra-slim single-row header/footer so the stage retains >80% vertical height, side-by-side 2-column grids preserved, and unconstrained photo/diagram heights with smooth vertical scroll.
  - Stage container: `.slide-inner { width: 100%; max-width: min(1320px, 88vw); margin: auto 0; }` on desktop — vertically centered on tall displays while top-aligned and smoothly scrollable on mobile.
  - Cap diagram height with `max-height: 46vh` (or `clamp(...)` for side-by-side layouts) so SVGs never push captions off-screen.
- **Self-Contained Offline Single File & Safe DOM:**
  - Zero external CDN fonts, scripts, or stylesheets. Use system editorial font stacks (`Iowan Old Style / Palatino / Georgia`, `-apple-system / Inter`, `SF Mono / ui-monospace`).
  - Build dynamic DOM/SVG nodes safely (`createElement` / `createElementNS` / `textContent`), never interpolate untrusted strings into `innerHTML`.
  - Support `←` / `→` / `Space` / `Home` / `End` keyboard navigation (ignored while focused in `<input>`/`<textarea>` or when lightbox is open), `Esc` to close lightbox, chapter jump tabs, clickable progress dots, and `#N` URL hash deep-linking.

## 4. Mandatory Visual Verification & Reusable Scripts

Use the bundled scripts under `scripts/` for every deck:
- **Bundle & optimize offline assets:** `uv run --with pillow python ~/.agents/skills/interactive-explainer/scripts/pack_images.py manifest.json output.json`
- **Unified Desktop + Mobile + CSP Verification Gate:** `uv run --with playwright python ~/.agents/skills/interactive-explainer/scripts/verify_explainer.py /path/to/deck.html --screenshots /tmp/audit --max-words 190`

Never ship an explainer without passing `verify_explainer.py` AND visually reading captured screenshots across **desktop + mobile portrait/landscape and both color schemes**:

1. **Automated DOM, Geometry & Density Audit (every slide under real HTTP `CSP: sandbox`):**
   - `0` console errors, `0` uncaught page errors, `0` broken images (`img.complete && img.naturalWidth > 0`).
   - Desktop **1440×900** and **2560×1440** (Light & Dark): `slide.scrollHeight <= slide.clientHeight + 2`, `slide.scrollWidth <= slide.clientWidth + 1`, zero SVG `<text>` edge clips, zero SVG text overlaps.
   - Mobile **portrait (`390×844` Light & Dark)** and **landscape (`844×390`, `667×375`)** with `has_touch=True, is_mobile=True`: `window.innerWidth === viewport.width` (zero mobile shrink-to-fit zoom-out!), `docOvX <= 1`, `slide.scrollWidth <= slide.clientWidth + 2`, and every `.seg button` / `.choice-pill` clickable without interception or clipping.
   - Check average visible word density (`<=150` words/slide ideal) and tuck statutory citations/formulas inside `<details class="more">` to keep pages calm and scannable.
2. **Visual Inspection (Read Screenshots):**
   - Read representative desktop (`1440×900`) and mobile (`390×844` portrait + `844×390` landscape) screenshots to confirm generous whitespace, crisp contrast, zero clipped labels, and true-to-scale drawings before finishing.
3. **Publish & Share (personal machines only; never work material):** Publish every finished standalone HTML explainer to the versioned Library (`~/script/library-publish <file.html> --category <home-research|software|finance|general> --note "<summary>"`, which auto-detects `https://library.bry-guy.net` → Tailscale Serve → localhost and keeps full version history automatically), and print both the live Library URL and clickable `file://` link.
