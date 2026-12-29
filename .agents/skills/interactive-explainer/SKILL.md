---
name: interactive-explainer
description: Build or upgrade standalone offline interactive HTML editorial documents for teaching complex architecture, decisions, audits, lookbooks, or analyses. Use whenever the user asks for an explainer, decision guide, visual spec, architecture doc, or to polish/rework an existing HTML doc.
---

# Interactive Editorial Explainers

Build self-contained, single-file offline HTML **scrollable editorial documents** that teach complex topics cleanly and lead the reader to concrete decisions — warm editorial print craft, never slide-deck chrome or neon dashboard slop.

## 1. Editorial Layout & Narrative Structure (Read This Before Writing HTML)

Never build fixed-height PowerPoint slides, bottom progress dots, footer navigation chrome, or boxed-card walls. Write calm, scrollable long-form documents modeled on [`template.html`](template.html):

1. **Single Minimal Sticky Topbar:** Document title left, `Contents ▾` popover (with `IntersectionObserver` scroll-spy across `section.chapter[id]`) and `◐` (`Auto / Light / Dark`) theme toggle right. No footer chrome, no slide counter, no progress bar.
2. **Narrow Reading Column (`680px`) + Wide Breakouts (`1040px`):**
   - Keep prose inside `.prose` (`max-width: 680px`) for effortless reading on both Mac and iPhone.
   - Break visuals, diagrams, comparisons, photo galleries, and wide tables out into `.wide` (`max-width: 1040px`) directly below the prose that introduces them — never squeeze a diagram next to a cramped prose sidebar.
3. **Zero Containeritis, Zero ALL-CAPS Kickers, Zero Emojis:**
   - Separate chapters with generous vertical whitespace and quiet hairline `<hr class="section-rule">` dividers instead of nested bordered cards, colored left bars, or stacked pill grids.
   - Tables use horizontal hairlines only (`.table-wrap` for horizontal scroll on mobile).
   - Tuck secondary citations, formulas, or methodology inside quiet `<details class="note">` disclosures.
4. **Pedagogy — Earn Every Concept:**
   - **Open with a calm Hero + 3-column hairline `.facts` strip:** What decision is on the table, what today looks like, and what is open.
   - **Build by concrete scenarios:** Introduce constraints, layers, or rules only after showing the real failure, cost, or Tuesday-afternoon workflow that forces them to exist.
   - **Purposeful interactivity only:** Underline `.tabs` (`role="tablist"`), interactive steppers/simulators, Before/After photo drag sliders (`.ba-wrap`), 2-up photo comparisons with `#lightbox` zoom, and an end-of-doc interactive decision/scope builder with a **"Copy my picks"** button. Never hide basic facts behind click-to-reveal boxes when a scannable table works better.

## 2. Visual & True-to-Scale Rules (Mandatory)

- **Visual-First:** Every major chapter should carry a purposeful SVG diagram, simulator, stepper, toggle, scaled chart, or embedded primary-source image that clarifies the prose — not decorative boxes.
- **Strict 1:1 Uniform Scale on Spatial Drawings:**
  - Any parcel map, architectural footprint, floor plan, site blueprint, elevation cross-section, or map overlay **MUST use identical pixels-per-unit on both X and Y axes (`px_per_ft_x === px_per_ft_y`)** verified against primary source measurements/imagery.
  - Always include a **graphic scale bar** and **orientation marker** (`↑ N` or view direction). If an elevation offers vertical exaggeration, default to `1:1` or provide an explicit `1:1 / 2×` toggle labeled prominently.
- **Honest Data Charts:** Start bar charts at zero, use linear proportional lengths, keep all axis/value labels strictly inside the `viewBox` with generous margins, and never let SVG `<text>` collide or clip. Wrap wide horizontal SVGs in `.svg-wrap` with a mobile `.svg-hint`.
- **Primary Evidence & Lightbox:** Embed photos, scans, and maps offline as base64 data URIs (JPEG ~85–88% via `scripts/pack_images.py`) with click-to-zoom `#lightbox` (`Esc` or backdrop click to close).

## 3. Design System, Dark Mode & Safe DOM

Start from adjacent [`template.html`](template.html):

- **Warm Paper Light (`#faf9f6`) + Warm Charcoal Dark (`#141311`):**
  - Default follows `@media (prefers-color-scheme: dark)` via `:root:not([data-theme="light"])`, plus `:root[data-theme="dark"]` for explicit override (`localStorage['editorial_theme']`).
  - **Every color in CSS and inline/JS-generated SVGs must use semantic CSS custom properties** (`var(--bg)`, `var(--surface)`, `var(--ink)`, `var(--ink-2)`, `var(--ink-3)`, `var(--line)`, `var(--line-strong)`, `var(--accent)`, `var(--ok)`, `var(--ok-soft)`, `var(--warn)`, `var(--warn-soft)`, `var(--blue)`, `var(--blue-soft)`). Never hardcode light/dark hex fills inside SVGs.
- **Mobile-First Fluidity:** `viewport-fit=cover`, `env(safe-area-inset-*)`, `overflow-x: hidden` on `body`, stacking multi-column grids below `720px`, and horizontally scrollable `.table-wrap` / `.svg-wrap` containers. Zero horizontal document overflow on iPhone portrait (`390×844`) or landscape (`844×390`).
- **Self-Contained Offline Single File & Safe DOM:** Zero external CDN fonts, scripts, or stylesheets. Build dynamic DOM/SVG nodes via `el()` / `svgEl()` (`createElement` / `createElementNS` / `textContent`), never interpolate untrusted strings into `innerHTML`.

## 4. Mandatory Visual Verification, Publishing & Comments

1. **Bundle & optimize offline assets:**
   ```bash
   uv run --with pillow python ~/.agents/skills/interactive-explainer/scripts/pack_images.py manifest.json output.json
   ```
2. **Unified Desktop + Mobile + CSP Verification Gate:**
   ```bash
   uv run --with playwright python ~/.agents/skills/interactive-explainer/scripts/verify_explainer.py /path/to/doc.html --screenshots /tmp/audit
   ```
   Confirm `0` console/page errors, `0` broken images, `0` document horizontal overflow across desktop (`1440×900`, `2560×1440` Light & Dark) and mobile (`390×844` Light & Dark, `844×390`, `667×375`), `0` SVG `<text>` clips/overlaps, and visually read representative desktop + mobile screenshots before finishing.
3. **Publish to the Library (personal machines only; never work material):**
   ```bash
   ~/script/library-publish /path/to/doc.html --slug <topic> --category <software|home-research|finance|general> --note "<what changed>"
   ```
   `library-publish` auto-infers `source_repo` and `source_path` from git and serves every doc with version history plus Notion-like text-highlight commenting. When updating a doc to address open Library comments, pass `--resolve 12,13 --resolve-note "<summary>"` (or use `~/script/library-comments` — see the `library-comments` skill) so each resolved thread links directly to the new revision.
