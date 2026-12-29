#!/usr/bin/env python3
"""
Delegates verification to the unified interactive-explainer Playwright gate
(supports scrollable editorial docs and legacy slide decks).
"""
from __future__ import annotations

import os
import subprocess
import sys


def main() -> None:
    target = os.path.expanduser("~/.agents/skills/interactive-explainer/scripts/verify_explainer.py")
    # Strip legacy --key-slides flag if present
    cleaned: list[str] = []
    skip_next = False
    for a in sys.argv[1:]:
        if skip_next:
            skip_next = False
            continue
        if a == "--key-slides":
            skip_next = True
            continue
        if a.startswith("--key-slides="):
            continue
        cleaned.append(a)
    raise SystemExit(subprocess.call([sys.executable, target, *cleaned]))


if __name__ == "__main__":
    main()
