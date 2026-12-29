#!/usr/bin/env python3
"""
Unified Playwright Verification Gate for Interactive Editorial Docs (and legacy slide decks).
Checks Desktop (1440x900, 2560x1440 Light & Dark), Mobile Portrait (390x844 Light & Dark),
Mobile Landscape (844x390, 667x375), real HTTP `CSP: sandbox` compatibility,
zero broken images, zero SVG text clips/overlaps, zero horizontal overflow / mobile zoom-out,
and clickable interactive controls.

Usage:
  uv run --with playwright python ~/.agents/skills/interactive-explainer/scripts/verify_explainer.py /path/to/doc.html [--screenshots /tmp/audit]
"""
import argparse
import glob
import http.server
import os
import sys
import threading
from playwright.sync_api import sync_playwright

EDITORIAL_CHECK_JS = r"""() => {
  const innerW = window.innerWidth;
  const docClientW = document.documentElement.clientWidth;
  const docScrollW = document.documentElement.scrollWidth;
  const visImgs = [...document.querySelectorAll('img')].filter(im => {
    if (im.closest('#lightbox')) return false;
    const cs = getComputedStyle(im);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  });
  const brokenImgs = visImgs
    .filter(im => !im.complete || im.naturalWidth === 0)
    .map(im => im.id || im.alt || 'img');

  const clips = [];
  const overlaps = [];
  for (const svg of document.querySelectorAll('svg')) {
    const sr = svg.getBoundingClientRect();
    if (sr.width === 0 || sr.height === 0) continue;
    const boxes = [];
    for (const t of svg.querySelectorAll('text')) {
      const txt = (t.textContent || '').trim();
      if (!txt) continue;
      const r = t.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.left < sr.left - 2 || r.right > sr.right + 2 || r.top < sr.top - 2 || r.bottom > sr.bottom + 2) {
        clips.push(`${svg.id || 'svg'}:${txt.slice(0, 24)}`);
      }
      boxes.push({ txt: txt.slice(0, 20), r });
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].r, b = boxes[j].r;
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox > 4 && oy > 4) {
          overlaps.push(`${boxes[i].txt} x ${boxes[j].txt}`);
        }
      }
    }
  }
  const chapters = document.querySelectorAll('section.chapter').length;
  return { innerW, docClientW, docScrollW, ovX: docScrollW - docClientW, brokenImgs, clips, overlaps, chapters, imgs: visImgs.length };
}"""

SLIDE_DESKTOP_CHECK_JS = r"""() => {
  const s = document.querySelector('section.slide.active');
  const ovY = s.scrollHeight - s.clientHeight;
  const ovX = s.scrollWidth - s.clientWidth;
  const brokenImgs = [...s.querySelectorAll('img')].filter(im => !im.complete || im.naturalWidth === 0).map(im => im.id || im.alt);
  const clips = [];
  const overlaps = [];
  for (const svg of s.querySelectorAll('svg')) {
    const sr = svg.getBoundingClientRect();
    if (sr.width === 0 || sr.height === 0) continue;
    const boxes = [];
    for (const t of svg.querySelectorAll('text')) {
      const txt = (t.textContent || '').trim();
      if (!txt) continue;
      const r = t.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.left < sr.left - 2 || r.right > sr.right + 2 || r.top < sr.top - 2 || r.bottom > sr.bottom + 2) {
        clips.push(`${svg.id || 'svg'}:${txt.slice(0, 24)}`);
      }
      boxes.push({ txt: txt.slice(0, 20), r });
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].r, b = boxes[j].r;
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox > 4 && oy > 4) {
          overlaps.push(`${boxes[i].txt} x ${boxes[j].txt}`);
        }
      }
    }
  }
  const clone = s.cloneNode(true);
  clone.querySelectorAll('svg, details:not([open]) .more-body, .mobile-scroll-hint, .media-badge, .zoom-hint').forEach(n => n.remove());
  const words = (clone.textContent || '').trim().split(/\s+/).filter(Boolean).length;
  return { ovY, ovX, brokenImgs, clips, overlaps, words };
}"""

SLIDE_MOBILE_CHECK_JS = """() => {
  const s = document.querySelector('section.slide.active');
  return {
    innerW: window.innerWidth,
    docClientW: document.documentElement.clientWidth,
    docScrollW: document.documentElement.scrollWidth,
    ovX: s.scrollWidth - s.clientWidth,
    brokenImgs: [...s.querySelectorAll('img')].filter(im => !im.complete || im.naturalWidth === 0).length,
  };
}"""


def serve_dir(directory: str):
    class SandboxHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=directory, **kwargs)

        def end_headers(self):
            self.send_header(
                "Content-Security-Policy",
                "sandbox allow-scripts allow-downloads allow-popups allow-forms allow-modals",
            )
            super().end_headers()

        def log_message(self, format, *args):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), SandboxHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def launch_browser(p):
    # Prefer cached Chromium if Playwright's default version differs from installed binary
    try:
        return p.chromium.launch()
    except Exception:
        cands = sorted(glob.glob(os.path.expanduser("~/Library/Caches/ms-playwright/chromium-*/**/Google Chrome for Testing"), recursive=True))
        if cands:
            return p.chromium.launch(executable_path=cands[-1])
        raise


def verify_editorial(browser, url: str, screenshots_dir: str | None) -> bool:
    failed = False
    viewports = [
        ("desk_1440_light", {"width": 1440, "height": 900}, "light", False, True),
        ("desk_1440_dark", {"width": 1440, "height": 900}, "dark", False, False),
        ("desk_2560_light", {"width": 2560, "height": 1440}, "light", False, False),
        ("desk_2560_dark", {"width": 2560, "height": 1440}, "dark", False, False),
        ("mob_390_light", {"width": 390, "height": 844}, "light", True, True),
        ("mob_390_dark", {"width": 390, "height": 844}, "dark", True, False),
        ("mob_844_light", {"width": 844, "height": 390}, "light", True, False),
        ("mob_667_light", {"width": 667, "height": 375}, "light", True, False),
    ]

    for name, vp, scheme, mobile, click_controls in viewports:
        ctx = browser.new_context(viewport=vp, color_scheme=scheme, is_mobile=mobile, has_touch=mobile)
        page = ctx.new_page()
        errs = []
        page.on("pageerror", lambda e: errs.append(str(e)))
        page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        page.goto(url, wait_until="load")
        page.wait_for_timeout(200)

        r = page.evaluate(EDITORIAL_CHECK_JS)
        issues = []
        if r["innerW"] != vp["width"]:
            issues.append(f"zoomOut({r['innerW']}!={vp['width']})")
        if r["ovX"] > 1:
            issues.append(f"docOvX({r['docScrollW']}>{r['docClientW']})")
        if r["brokenImgs"]:
            issues.append(f"brokenImgs={r['brokenImgs'][:4]}")
        if r["clips"]:
            issues.append(f"svgClip={r['clips'][:3]}")
        if r["overlaps"]:
            issues.append(f"svgOverlap={r['overlaps'][:3]}")

        if click_controls:
            # Verify TOC opens/closes if present
            toc_btn = page.locator("#tocBtn")
            if toc_btn.count() > 0:
                toc_btn.click(timeout=2000)
                page.keyboard.press("Escape")
            # Click tab buttons & option chips
            for sel in (".tabs button", ".opt-chip", ".choice-pill"):
                btns = page.locator(sel)
                for bi in range(min(btns.count(), 12)):
                    btn = btns.nth(bi)
                    if btn.is_visible():
                        btn.scroll_into_view_if_needed(timeout=2000)
                        btn.click(timeout=2000)
            page.evaluate("window.scrollTo(0, 0)")
            page.wait_for_timeout(120)

        if screenshots_dir and name in ("desk_1440_light", "desk_1440_dark", "mob_390_light", "mob_390_dark", "mob_844_light"):
            page.screenshot(path=os.path.join(screenshots_dir, f"{name}_top.png"))
            chaps = page.locator("section.chapter")
            if chaps.count() > 0 and name in ("desk_1440_light", "mob_390_light"):
                for idx in {0, chaps.count() // 2, chaps.count() - 1}:
                    chaps.nth(idx).scroll_into_view_if_needed()
                    page.wait_for_timeout(150)
                    page.screenshot(path=os.path.join(screenshots_dir, f"{name}_ch{idx+1:02d}.png"))

        status = "PASS" if (not errs and not issues) else "FAIL"
        if status == "FAIL":
            failed = True
        print(f"[{status}] editorial {name:16s} | chapters={r['chapters']} imgs={r['imgs']} | errs={errs} | issues={issues}")
        ctx.close()
    return failed


def verify_slides(browser, url: str, screenshots_dir: str | None, snap_set: set[int], max_words: int) -> bool:
    failed = False
    word_counts = []
    for vp_name, vp in [("1440x900", {"width": 1440, "height": 900}), ("2560x1440", {"width": 2560, "height": 1440})]:
        for scheme in ("light", "dark"):
            ctx = browser.new_context(viewport=vp, color_scheme=scheme)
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
                page.wait_for_timeout(260 if (screenshots_dir and vp_name == "1440x900" and (i + 1) in snap_set) else 60)
                r = page.evaluate(SLIDE_DESKTOP_CHECK_JS)
                if vp_name == "1440x900" and scheme == "light":
                    word_counts.append((i + 1, r["words"]))
                if r["ovY"] > 2:
                    issues.append(f"S{i+1:02d}:ovY={r['ovY']}")
                if r["ovX"] > 2:
                    issues.append(f"S{i+1:02d}:ovX={r['ovX']}")
                if r["brokenImgs"]:
                    issues.append(f"S{i+1:02d}:broken={r['brokenImgs']}")
                if r["clips"]:
                    issues.append(f"S{i+1:02d}:svgClip={r['clips'][:3]}")
                if r["overlaps"]:
                    issues.append(f"S{i+1:02d}:svgOverlap={r['overlaps'][:3]}")
                if screenshots_dir and vp_name == "1440x900" and (i + 1) in snap_set:
                    page.screenshot(path=os.path.join(screenshots_dir, f"d1440_{scheme}_s{i+1:02d}.png"))
            status = "PASS" if (not errs and not issues) else "FAIL"
            if status == "FAIL":
                failed = True
            print(f"[{status}] desktop {vp_name:9s} {scheme:5s} | slides={n} | errs={errs} | issues={issues}")
            ctx.close()

    for vp_name, vp, scheme, click_all in [
        ("p390_light", {"width": 390, "height": 844}, "light", True),
        ("l844_light", {"width": 844, "height": 390}, "light", True),
        ("p390_dark", {"width": 390, "height": 844}, "dark", False),
        ("l667_light", {"width": 667, "height": 375}, "light", False),
    ]:
        ctx = browser.new_context(viewport=vp, has_touch=True, is_mobile=True, color_scheme=scheme)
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
            page.wait_for_timeout(260 if (screenshots_dir and click_all and (i + 1) in snap_set) else 60)
            st = page.evaluate(SLIDE_MOBILE_CHECK_JS)
            if st["innerW"] != vp["width"]:
                issues.append(f"S{i+1:02d}:zoomOut({st['innerW']}!={vp['width']})")
            if st["docScrollW"] > st["docClientW"] + 1:
                issues.append(f"S{i+1:02d}:docOvX({st['docScrollW']}>{st['docClientW']})")
            if st["ovX"] > 2:
                issues.append(f"S{i+1:02d}:slideOvX({st['ovX']})")
            if st["brokenImgs"] > 0:
                issues.append(f"S{i+1:02d}:brokenImgs({st['brokenImgs']})")
            if screenshots_dir and click_all and (i + 1) in snap_set:
                page.screenshot(path=os.path.join(screenshots_dir, f"{vp_name}_s{i+1:02d}.png"))
            if click_all:
                btns = page.locator("section.slide.active .seg button, section.slide.active .choice-pill")
                for bi in range(btns.count()):
                    btn = btns.nth(bi)
                    btn.scroll_into_view_if_needed(timeout=2000)
                    btn.click(timeout=2000)
        status = "PASS" if (not errs and not issues) else "FAIL"
        if status == "FAIL":
            failed = True
        print(f"[{status}] mobile  {vp_name:10s} | slides={n} | errs={errs} | issues={issues}")
        ctx.close()

    if word_counts:
        avg_w = sum(w for _, w in word_counts) / len(word_counts)
        heavy = [(s, w) for s, w in word_counts if w > max_words]
        print(f"[INFO] word density: avg={avg_w:.0f} words/slide | max={max(w for _, w in word_counts)} | >{max_words}w={heavy}")
    return failed


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("html_path")
    ap.add_argument("--screenshots", default=None)
    ap.add_argument("--snap-slides", default="1,2,3,6,10,11,13,14,16,17,19,20")
    ap.add_argument("--max-words", type=int, default=220, help="Legacy slide mode: warn if slide prose exceeds N words")
    args = ap.parse_args()

    abs_path = os.path.abspath(args.html_path)
    srv = serve_dir(os.path.dirname(abs_path))
    url = f"http://127.0.0.1:{srv.server_address[1]}/{os.path.basename(abs_path)}"
    snap_set = {int(x) for x in args.snap_slides.split(",") if x.strip().isdigit()}
    if args.screenshots:
        os.makedirs(args.screenshots, exist_ok=True)

    with sync_playwright() as p:
        browser = launch_browser(p)
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        probe = ctx.new_page()
        probe.goto(url, wait_until="load")
        has_slides = probe.evaluate("document.querySelectorAll('section.slide').length > 0")
        ctx.close()

        if has_slides:
            failed = verify_slides(browser, url, args.screenshots, snap_set, args.max_words)
        else:
            failed = verify_editorial(browser, url, args.screenshots)
        browser.close()
    srv.shutdown()
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
