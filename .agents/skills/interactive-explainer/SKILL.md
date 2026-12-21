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
3. **One Clear Idea Per Slide — Decompose Ruthlessly.**
   - Target **80–160 words of prose per slide**; treat >200 words or >4 text cards without a primary visual as a smell that must be split into two slides.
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
- **Fluid Responsive Scaling (14" MacBook ↔ 27" Studio Display):**
  - Root font-size scales smoothly: `html { font-size: clamp(14.5px, 0.45vw + 9px, 19.5px); }`.
  - Use `rem` / `em` / `clamp(...)` for typography, padding, gaps, radii, and controls so decks feel balanced on a 14" laptop AND comfortably large (never tiny) on a 27" Studio Display.
  - Stage container: `.slide-inner { width: 100%; max-width: min(1320px, 88vw); margin: auto 0; }` — vertically centered on tall displays while scrolling cleanly inside `section.slide` if a shorter viewport needs it.
  - Cap diagram height with `max-height: 46vh` (or `clamp(...)` for side-by-side layouts) so SVGs never push captions off-screen.
- **Self-Contained Offline Single File & Safe DOM:**
  - Zero external CDN fonts, scripts, or stylesheets. Use system editorial font stacks (`Iowan Old Style / Palatino / Georgia`, `-apple-system / Inter`, `SF Mono / ui-monospace`).
  - Build dynamic DOM/SVG nodes safely (`createElement` / `createElementNS` / `textContent`), never interpolate untrusted strings into `innerHTML`.
  - Support `←` / `→` / `Space` / `Home` / `End` keyboard navigation (ignored while focused in `<input>`/`<textarea>` or when lightbox is open), `Esc` to close lightbox, chapter jump tabs, clickable progress dots, and `#N` URL hash deep-linking.

## 4. Mandatory Visual Verification (Playwright Pass)

Never ship an explainer without visually verifying it in headless Chromium (e.g., via `uv run python` or Node Playwright) across **both viewports and both color schemes**:

1. **Automated DOM & Geometry Audit (every slide):**
   - `0` console errors, `0` uncaught page errors, `0` broken images (`img.complete && img.naturalWidth > 0`).
   - Check overflow at **1440×900** (14" MacBook) and **2560×1440** (27" Studio Display): `slide.scrollHeight <= slide.clientHeight + 2` (ideal zero-scroll fit on every slide) and `slide.scrollWidth <= slide.clientWidth + 1`.
   - Check SVG text bounding boxes (`getBoundingClientRect()` of every `<text>` stays strictly inside its parent `<svg>` box and never clips!).
   - Click interactive controls (tabs, simulators, toggles, decision pills, lightbox, theme toggle) and assert zero errors and visible DOM updates.
2. **Visual Inspection (Read Screenshots):**
   - Capture screenshots in **Light** and **Dark** modes at `1440×900` (plus representative wide checks at `2560×1440`), and **actually read the images** to verify contrast, spacing, alignment, zero clipped labels, and true-to-scale drawings before finishing.
3. **Open for the User:** Print the clickable `file://` link (and `open <path>` command when helpful).
