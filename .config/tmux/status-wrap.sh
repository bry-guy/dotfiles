#!/usr/bin/env bash
# Wraps the window list onto a second status line when it doesn't fit beside status-left.
# Sets the session's @wrap_at (last window index on line 1) and `status` to on or 2; tmux.conf's status-format reads them.
set -euo pipefail
export LC_ALL="${LC_ALL:-en_US.UTF-8}"

session="${1:-$(tmux display -p '#{session_name}')}"
width="$(tmux display -p -t "$session" '#{client_width}' 2>/dev/null || true)"
[[ "$width" =~ ^[0-9]+$ ]] || exit 0

left="$(tmux display -p -t "$session" '#{pane_title}')"
max_left="$(tmux show -gv status-left-length)"
(( ${#left} > max_left )) && left="${left:0:max_left}"
sep="$(tmux show -gv window-status-separator)"
# The list is centred on the whole line, so it must clear status-left on both sides.
budget=$(( width - 2 * (${#left} + 1) ))

used=0
wrap_at=""
last=""
while IFS=$'\t' read -r index name; do
  item="$index. $name$sep"
  if [[ -z "$wrap_at" ]] && (( used + ${#item} > budget )) && [[ -n "$last" ]]; then
    wrap_at="$last"
  fi
  used=$(( used + ${#item} ))
  last="$index"
done < <(tmux list-windows -t "$session" -F $'#{window_index}\t#{window_name}')

if [[ -n "$wrap_at" ]]; then
  tmux set -t "$session" @wrap_at "$wrap_at" \; set -t "$session" status 2
else
  tmux set -t "$session" @wrap_at 99999 \; set -t "$session" status on
fi
