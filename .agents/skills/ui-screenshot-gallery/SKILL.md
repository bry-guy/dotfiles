---
name: ui-screenshot-gallery
description: Use for any user-visible UI change or visual feedback iteration. Deliver a local screenshot review site with current views visible and expandable, vertically stacked previous revisions.
---

# UI screenshot gallery

Give Bryan a stable local URL where he can review what changed without setting up the app or remembering what the last revision looked like.

1. **Save the before state.** Before editing, capture each affected view or interaction from the existing local preview, or use Bryan’s supplied screenshots. On later rounds the gallery’s current image is already your baseline: keep the original file and caption. Never overwrite it with the new capture. If a baseline is unavailable, show current only and say why; don’t invent a before.
2. **Capture the change in context.** Use the actual changed UI and a reproducible state. Match route, viewport, crop, theme, data, flags and selection across versions. Wait for fonts and charts to settle. Prefer one overview and focused captures that prove the feedback was addressed, including an interaction’s result when relevant. Use safe fixed data if needed, label it illustrative, and call out mismatches in user-provided captures. Don’t load customer data, start a paid job or deploy to get a picture.
3. **Build or update the same local page.** Use `~/Desktop/prs/<change-slug>/index.html`. For a new page, copy the adjacent `gallery.html`; replace the examples with real titles, relative image links, captions and section anchors. Add one link to the parent index without replacing other galleries; create a minimal index if none exists. Use immutable image names such as `selector-v3.png`. On updates, keep the URL, section anchors and unaffected sections.
4. **Stack versions, never columns.** Each section shows the current screenshot at reading width. A native `<details>` below it starts closed. When opened it reveals the last version, then the one before it, newest to oldest in **one vertical column at every viewport width**. On revision, move the outgoing figure to the top of that section’s history. Label revisions with what changed, make images link to their originals, and omit empty disclosures.
5. **Serve and check.** Reuse the loopback gallery server if it already serves this directory. Otherwise start `python3 -m http.server 8766 --bind 127.0.0.1 --directory "$HOME/Desktop/prs"` in the background. If the port belongs to another service, leave it alone and pick a free port. Open the actual gallery URL, check that images load at full size, and expand a comparison at desktop and narrow widths: history must appear below current in order. Return the URL, preferably with a link directly to the updated section.

Keep screenshots and generated pages local, outside the product repository and dotfiles. This is a working review artifact, not a PR upload. For formal UI PR approval use `pr-screenshots` and Bryan’s manual captures; the local gallery does not replace that workflow.
