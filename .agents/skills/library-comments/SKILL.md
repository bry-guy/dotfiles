---
name: library-comments
description: Pick up, reply to, address, and resolve Notion-like highlight comments left on docs published to bry-guy's Library (https://library.bry-guy.net). Use whenever the user asks to check, address, or resolve comments on a Library doc or explainer.
---

# Addressing Library Doc Comments

Every doc hosted on `https://library.bry-guy.net` supports inline text-highlight comments stored in `library.db` alongside version history.

## Workflow

1. **Fetch open comments** (with exact doc slug, source repo/path, version, section, quoted text, and thread replies):
   ```bash
   ~/script/library-comments list                  # all open comments across all docs
   ~/script/library-comments list <slug>           # open comments for one doc
   ~/script/library-comments list <slug> --all     # include resolved comments
   ```
   Use `--json` if you need structured fields (`id`, `slug`, `version`, `quote`, `section_id`, `section_title`, `body`, `source_repo`, `source_path`, `replies`).

2. **Address the feedback in the source doc (or code):**
   - Check `source_repo` / `source_path` printed by `library-comments list` to find the local HTML source file (or fetch `/raw/<slug>/latest` if no local file exists).
   - If a comment is ambiguous and needs Bryan's clarification before editing, post a concise reply directly on the thread:
     ```bash
     ~/script/library-comments reply <id> "Question here..." --author agent
     ```
   - After editing the HTML doc, run `~/.agents/skills/interactive-explainer/scripts/verify_explainer.py` before publishing.

3. **Publish the new revision and resolve addressed comments with a revision link:**
   - **Preferred (one step — links comments to the newly published `vN` automatically):**
     ```bash
     ~/script/library-publish <file.html> --slug <slug> --note "<summary>" \
       --resolve 12,13 --resolve-note "<what changed to address these>"
     ```
   - **Or resolve individually** (e.g., with per-comment notes or a git commit/PR reference):
     ```bash
     ~/script/library-comments resolve 12 --version 6 --note "Clarified StartAfter retry behavior"
     ~/script/library-comments resolve 13 --version 6 --ref "https://github.com/bry-guy/mem/commit/abc1234" --note "Fixed in code and updated doc"
     ```
   - Resolved comments automatically show a clickable **`Resolved in vN →`** link in the Library drawer while keeping the original `vM` highlight link intact.
