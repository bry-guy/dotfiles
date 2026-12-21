#!/usr/bin/env python3
"""
Automated Playwright DOM, Overflow, Image, SVG-Clip, SVG-Text-Overlap & Visual Verification
for Home Due-Diligence Decks.

Run:
  uv run python ~/.agents/skills/home-due-diligence/scripts/verify_deck.py /path/to/deck.html --screenshots /tmp/verify_home
"""
import argparse, os, sys
from playwright.sync_api import sync_playwright

CHECK_JS = """() => {
    const s = document.querySelector('section.slide.active');
    const ovY = s.scrollHeight - s.clientHeight;
    const ovX = s.scrollWidth - s.clientWidth;
    const brokenImgs = [...s.querySelectorAll('img')].filter(im => !im.complete || im.naturalWidth === 0).map(im => im.id || im.alt);
    const clips = [];
    const overlaps = [];
    for (const svg of s.querySelectorAll('svg')) {
        const vb = svg.viewBox.baseVal;
        if (!vb || !vb.width) continue;
        const boxes = [];
        for (const t of svg.querySelectorAll('text')) {
            const txt = (t.textContent || '').trim();
            if (!txt) continue;
            // Use client rect in screen pixels for true rendered collision (handles transforms/rotations!)
            const r = t.getBoundingClientRect();
            const bb = t.getBBox();
            if (!bb.width || !r.width) continue;
            if (!t.getAttribute('transform')) {
                if (bb.x < vb.x - 2 || bb.x + bb.width > vb.x + vb.width + 2 || bb.y < vb.y - 2 || bb.y + bb.height > vb.y + vb.height + 2) {
                    clips.push(txt);
                }
            }
            boxes.push({ txt, r });
        }
        // Pairwise rendered bounding-box overlap check (ignore tiny <=2px touch)
        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                const a = boxes[i].r, b = boxes[j].r;
                const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                if (ox > 3 && oy > 3) {
                    overlaps.push(`${boxes[i].txt} <> ${boxes[j].txt}`);
                }
            }
        }
    }
    return { ovY, ovX, brokenImgs, clips, overlaps };
}"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("html_path", help="Path to generated standalone HTML deck")
    ap.add_argument("--screenshots", help="Optional directory to save Light & Dark screenshots of key slides")
    ap.add_argument("--key-slides", default="1,2,3,4,6,7,10,12,17,last", help="Comma-separated 1-based slide numbers (or 'last') to screenshot")
    args = ap.parse_args()

    abs_path = os.path.abspath(args.html_path)
    url = "file://" + abs_path
    if args.screenshots:
        os.makedirs(args.screenshots, exist_ok=True)

    failed = False
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        for vp in [(1440, 900), (2560, 1440)]:
            for scheme in ["light", "dark"]:
                ctx = b.new_context(viewport={"width": vp[0], "height": vp[1]}, color_scheme=scheme)
                page = ctx.new_page()
                errs = []
                page.on("pageerror", lambda e: errs.append(str(e)))
                page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
                page.goto(url, wait_until="load")
                page.wait_for_timeout(180)
                n = page.evaluate("document.querySelectorAll('section.slide').length")
                issues = []
                for i in range(n):
                    page.evaluate(f"go({i})")
                    page.wait_for_timeout(35)
                    st = page.evaluate(CHECK_JS)
                    if st["ovY"] > 2 or st["ovX"] > 1 or st["brokenImgs"] or st["clips"] or st["overlaps"]:
                        issues.append((i + 1, st))
                print(f"{os.path.basename(abs_path)} | {vp[0]}x{vp[1]} {scheme:5s} | slides={n} | errs={errs} | issues={issues}")
                if errs or issues:
                    failed = True

                # Interactive smoke + alternate-state SVG check on 1440x900 light
                if vp == (1440, 900) and scheme == "light":
                    alt_issues = []
                    for i in range(n):
                        page.evaluate(f"go({i})")
                        page.wait_for_timeout(20)
                        btns = page.locator("section.slide.active .seg button, section.slide.active .choice-pill")
                        cnt = btns.count()
                        for bi in range(min(cnt, 6)):
                            try:
                                btns.nth(bi).click(timeout=500)
                                page.wait_for_timeout(25)
                                st2 = page.evaluate(CHECK_JS)
                                if st2["ovY"] > 2 or st2["ovX"] > 1 or st2["brokenImgs"] or st2["clips"] or st2["overlaps"]:
                                    lbl = btns.nth(bi).inner_text().strip()
                                    alt_issues.append((i + 1, lbl, st2))
                            except Exception:
                                pass
                        # Reset first segmented button active so screenshots start on default state
                        first_seg = page.locator("section.slide.active .seg button").first
                        if first_seg.count() > 0:
                            try:
                                first_seg.click(timeout=300)
                            except Exception:
                                pass
                    if errs or alt_issues:
                        print("  Interactive state issues:", errs, alt_issues)
                        failed = True

                # Capture visual inspection screenshots at 1440x900
                if args.screenshots and vp == (1440, 900):
                    picks = []
                    for tok in args.key_slides.split(","):
                        tok = tok.strip()
                        if tok == "last":
                            picks.append(n)
                        elif tok.isdigit() and 1 <= int(tok) <= n:
                            picks.append(int(tok))
                    for snum in sorted(set(picks)):
                        page.evaluate(f"go({snum - 1})")
                        page.wait_for_timeout(320)
                        page.screenshot(path=os.path.join(args.screenshots, f"s{snum:02d}_{scheme}.png"))
                ctx.close()
        b.close()
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
