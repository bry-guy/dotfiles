# Claude agents on my Lumora box (LUMORA_BOX, default bryan), each in its own worktree ~/tasks/NAME, branch bryan/NAME.

name := env("LUMORA_BOX", "bryan")
host := "box-" + name
platform := home_directory() / "lumora/lumora-platform"
dx := home_directory() / "lumora/dx"

# A Claude on the box working on BRIEF (the task, all it knows), from BASE (a pushed branch); then sweeps finished tasks
delegate name brief base="origin/main": && sweep
    "{{ dx }}/box-delegate.sh" {{ quote(name) }} {{ quote(brief) }} {{ quote(base) }}

# A task off the box, worktree and branch (refuses while it has uncommitted changes): for work dropped without a PR
rm name:
    #!/usr/bin/env bash
    set -euo pipefail
    ws=$(herdr --machine box workspace list </dev/null | jq -r --arg n {{ quote(name) }} '.. | objects | select(.label? == $n) | .workspace_id' | head -1)
    [[ -n $ws ]] || { echo "No box workspace {{ name }}" >&2; exit 1; }
    herdr --machine box worktree remove --workspace "$ws" </dev/null >/dev/null
    ssh -n {{ host }} git -C '~/lumora-platform' branch -D {{ quote("bryan/" + name) }}

# Tasks whose PR is merged or closed at the box's commit, with nothing uncommitted, off the box
sweep:
    #!/usr/bin/env bash
    set -uo pipefail
    rows=$(ssh -n {{ host }} 'for d in ~/tasks/*/; do [ -d "$d" ] && echo "$(basename "$d") $(git -C "$d" rev-parse HEAD) $(git -C "$d" status --porcelain | wc -l)"; done')
    while read -r name head dirty <&3; do
      [[ -n $name && $dirty == 0 ]] || continue
      pr=$(GH_HOST=lumora.ghe.com gh pr view "bryan/$name" --repo Lumora/lumora-platform --json state,headRefOid \
        --jq 'select(.state != "OPEN") | .headRefOid' 2>/dev/null)
      if [[ -n $pr && $pr == "$head" ]]; then {{ just_executable() }} -g box rm "$name" && echo "Swept $name: its PR is closed"; fi
    done 3<<<"$rows"

# My Claude setup onto the box (safe to re-run: it's how the box catches up)
setup:
    "{{ dx }}/box-setup.sh"

# The box kept up for DURATION (as 30m, 4h) though nothing runs on it, e.g. for Remote Control while away; ~$1/h
awake duration:
    uv run --project {{ quote(platform) }} dev box run-job --box {{ name }} --name "awake-$(date +%H%M%S)" -- sleep {{ quote(duration) }}
