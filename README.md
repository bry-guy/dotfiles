# bry-guy's dotfiles

This repo manages my machine setup with:
- `yadm` for tracked dotfiles in `$HOME`
- `mise` for cross-platform global CLIs (macOS + Linux) and project-local toolchains
- `brew` (macOS) for OS/shell primitives, native libraries, services, and GUI apps/casks
- `1Password` for secrets, SSH, and identity material

A machine should be reproducible, composable, and scoped to a domain like `personal` or `work`.

> macOS and Linux (Ubuntu, Debian, Amazon Linux, Fedora, and non-root containers such as `pi-web` workers) share the same `yadm` + `mise` CLI stack. Linux does not use Linuxbrew.

## Important model

There are three layers here:

1. **Tracked home files**
   - this repo is laid out like `$HOME`
   - `yadm` tracks the shared dotfiles directly
   - examples: `.gitconfig`, `.zshrc`, `.config/nvim`, `.pi/agent/settings.json`
2. **Bootstrap/ops scripts**
   - tracked under `~/script`
   - used for setup, package management, identity helpers, and audits
3. **Local-only machine state**
   - identity files, secrets, and machine-specific overrides
   - intentionally not committed

That means `~/script` is part of the tracked home layout and is expected to be available on every machine after `yadm clone`.

## Bootstrap and setup

On a fresh macOS machine:

```sh
brew install yadm
yadm clone git@github.com:bry-guy/dotfiles.git
yadm bootstrap personal-macos
```

Or for a work-scoped macOS machine:

```sh
yadm bootstrap work-macos
```

On a fresh Linux machine (Ubuntu, Debian, Amazon Linux, Fedora, or non-root container):

```sh
# Install yadm (or download single-file yadm into ~/.local/bin/yadm)
yadm clone https://github.com/bry-guy/dotfiles.git
yadm bootstrap personal-linux   # or: yadm bootstrap work-linux
```

`yadm bootstrap` is a thin wrapper around `~/script/setup`, so the explicit form below also works:

```sh
~/script/setup personal-macos   # macOS
~/script/setup work-linux       # Linux
```

Running `~/script/setup [profile]` does the following:
- **macOS (`personal-macos`, `work-macos`):** installs Homebrew if needed, installs baseline and role Brew manifests (OS primitives, native libraries, services, GUI apps/casks), persists `~/.config/dotfiles/brew-profile`, refreshes `yadm` alternates for the profile class, runs `mise install` for shared global CLIs, and syncs user services via `~/script/user-services sync` (`launchd`)
- **Linux (`personal-linux`, `work-linux`):** installs a minimal distro package base (`apt-get`/`dnf`/`yum` when root/sudo is available; skipped in non-root containers), installs user-local `mise`, `yadm`, and `antidote` (no Linuxbrew, no root required), sets `yadm local.class` and refreshes alternates (`~/.config/mise/conf.d/`), runs `mise install`, and syncs user services via `~/script/user-services sync` (`systemd --user` when available; containers use `~/script/user-services supervise`)
- bootstraps SSH `known_hosts` for `github.com`

Running `~/script/setup` without a profile performs the OS baseline setup and `mise install` without selecting a role profile.

> Tip: On a cold machine, export `GITHUB_TOKEN` (or run `gh auth login` / `load-gh-token` in zsh) before `mise install` / `mise upgrade` to avoid GitHub's 60 req/hr unauthenticated API limit.

## Brew manifests and profiles

Homebrew state is tracked via small reusable manifests under:
- `~/script/brew/manifests/`

Machine profiles are tracked under:
- `~/script/brew/profiles/`

The old top-level legacy files like `~/.brewfile.*` are no longer used and should not exist.

### Current profiles

Profiles represent the intended machine role and decide which Brew manifest groups get applied beyond the baseline bootstrap.

- `personal-macos`
  - intended for a personal macOS workstation
  - includes personal infrastructure, personal AI tooling, and personal GUI apps
- `work-macos`
  - intended for a work-scoped macOS workstation
  - includes work infrastructure, work AI tooling, and work-scoped GUI apps
  - currently does **not** include `apps.personal`

If no profile is selected, `~/script/setup` still performs the baseline bootstrap, but it does **not** persist `~/.config/dotfiles/brew-profile` and does **not** apply a role-specific package set.

### Current profile composition

#### `personal-macos`
- `auth.1password`
- `base.core`
- `base.desktop-macos`
- `fonts.coding`
- `dev.common`
- `infra.common`
- `infra.personal`
- `ai.common`
- `ai.personal`
- `virtual.colima`
- `apps.common`
- `apps.personal`

#### `work-macos`
- `auth.1password`
- `base.core`
- `base.desktop-macos`
- `fonts.coding`
- `dev.common`
- `infra.common`
- `infra.work`
- `ai.common`
- `ai.work`
- `virtual.colima`
- `apps.common`
- `apps.work`

### Current manifest layout
- `auth.1password`
- `base.core`
- `base.desktop-macos`
- `fonts.coding`
- `dev.common`
- `infra.common`
- `infra.personal`
- `infra.work`
- `ai.common`
- `ai.personal`
- `ai.work`
- `virtual.colima`
- `apps.common`
- `apps.personal`
- `apps.work`

`ai.common` currently includes macOS-native AI tooling (`llama.cpp`, `claude-code`, `codex`); cross-platform AI CLIs (`herdr`, `pi`, `ccusage`, `skills`) are managed globally by `mise`.

`fonts.coding` provides a shared set of legible coding fonts with intermediate weights, including SF Mono, Google Sans Code, JetBrains Mono, Iosevka Term, Maple Mono, Monaspace, Recursive Mono, Caskaydia Cove, Commit Mono, and Atkinson Hyperlegible Mono.

Ghostty can switch among Regular/Medium and Medium/Bold mappings for Liga SFMono, Google Sans Code, and the experimental, locally installed Hack Medium trial without changing tracked configuration:

```sh
~/script/ghostty-font sfmono       # Regular text, Medium emphasis
~/script/ghostty-font sfmono-thick # Medium text, Bold emphasis
~/script/ghostty-font google       # Regular text, Medium emphasis
~/script/ghostty-font google-thick # Medium text, Bold emphasis
~/script/ghostty-font hack         # Regular text, Medium emphasis
~/script/ghostty-font hack-thick   # Medium text, Bold emphasis
~/script/ghostty-font status
```

The Hack profiles use Hack Nerd Font Mono for Regular text, symbols, or both. The active profile override is machine-local; Hack Medium is not part of the Brew manifest while it lacks a stable upstream release.

### Useful commands

Apply a full profile:
```sh
~/script/brew-apply-profile personal-macos
```

### Pi profiles

The default Pi profile uses Ponytail in `lite` mode through `~/.config/ponytail/config.json`.
New sessions on personal machines start on `tier/main` (`~/.pi/agent/extensions/model-tiers.ts`): Gemini 4 Neon at `high` thinking on `google-ai-ultra`, then on `antigravity`, then Claude Opus 5.5 on `antigravity`. It moves on by itself when a model hits a limit, loses its login, or is retired; `/tiers` shows the state. When all of them are used up, it stops and says when each one is back.
Subagents have two tiers. `tier/subagent` is the cheap, fast one for searches, fetches and scripts (`Explore`): Gemini Helium at `medium`, then DeepSeek at `low`. `tier/worker` is for agents that do real work under a lead (`general-purpose`, or `pi --model tier/worker`): Opus 5.5 at `medium` on `antigravity` until its quota runs out, then Helium at `xhigh`, then DeepSeek at `max`.
Both also make the week's Gemini quota on Antigravity last, so that `tier/main` keeps Neon. Their budget is what's left of it minus what main is on track to use before the reset, worked out again at each reading: a heavy day on main shrinks it and a quiet one grows it. Once it's spent, agents move from Helium to DeepSeek, and they return when it's back to about a day of their use. They also move when under 20% of the 5-hour limit is left, or when the readings keep failing.

Readings come from `agy usage --json` (agy 1.5.22 or later), shared by every Pi on the machine and at most every 5 minutes. They say how much was used but not by whom, so Pi splits each drop by what main's and the agents' own requests would have cost. Use it can't explain, such as another machine's, counts as main's. Main's forecast is its average day over the last week, or over the last 3 days if those were busier. Until there are 3 days of history, a guess of 10% a day fills in, and `/tiers` says so.

Running agents move with their next request, except inside an Antigravity turn (one job, with all its tool calls), which ends on the model it started with. Every open session shows a warning when a tier falls back, with the reason and when the better model returns, and a note when it does. The figures are in `PACE` in `model-tiers.ts`, and `~/.pi/agent/model-tiers-log-<month>.jsonl` has every switch with its reason and each charge on an API key.

`/tiers` shows what each tier uses, when that runs out and what comes next, then what every plan and API key has used. "Runs out" goes by the use over the last 30 minutes, and "no" means it lasts until the limit resets. For main, anything over 12 hours goes by its average day instead. When nothing is running, the pace is the last run's. "Workers stop at" is the budget of `tier/worker` and `tier/subagent` together. The Claude plan's figures come with each answer on that login, so they're as old as the last one, and use elsewhere shows only then. OpenRouter reports its key's total itself, for every machine, in UTC days. Google doesn't for `GEMINI_API_KEY`, so that's what Pi spent on this machine at list prices. Pi's own Google sign-in has a monthly allowance that nothing reports. After editing it, run `node --test ~/.pi/agent/tests/model-tiers.test.ts`.
On work machines, Pi uses Codex: Astra 6.2 (max) for the `advisor` agent, Sol 6.2 (high) for general-purpose, Terra 6.1 (high) for Explore, and Luna 6 (low) for memory with Terra as fallback. Elsewhere, the `advisor` agent runs on `tier/advisor`: `anthropic/claude-opus-5-6`, then Gemini 4 Neon on `google-ai-ultra`, then on `antigravity`, all at `xhigh`. No other tier uses Opus 5.6. When Neon answers instead, the advice ends with a line saying so and why.
The `advisor` agent (`.pi/agent/agents/advisor.md`) gets a short brief, as in Claude Code, and looks up the rest in the files or with `mem`; the `advisor-discipline` skill says when to call it and what goes in the brief. It replaced `rpiv-advisor`, which resends the whole conversation on every call. Only the RPIV profile still loads that package, and only it reads `~/.config/rpiv-advisor/advisor.json`.
The isolated RPIV profile lives at `~/.pi/profiles/rpiv`; run it with the `rpiv` shell alias.
Yadm selects `settings.json##class.work` on work machines (no Antigravity bridge or models) and `settings.json##default` elsewhere. Work Pi uses a 300,000 observed-source-token threshold for proactive compaction. Pi's native window limit still applies; Astra uses a smaller native reserve to make more of its context window available. Apply shared settings changes to both alternates. Only these declarative settings are tracked—credentials, installed packages, generated agents, and sessions remain machine-local.

pi-lens starts language servers per session and per repo, which can fill a small machine. `.pi-lens/config.json##default` runs one TypeScript server per repo and turns off the opengrep, ast-grep and typos servers; `##class.work` keeps them on. `.zshenv` stops idle servers after 5 minutes on every machine (`PI_LENS_LSP_IDLE_EVICT_MS`).
The Pi settings alternates go through a `pi-settings` git clean filter (`.pi/agent/.gitattributes`, configured by `yadm bootstrap`) that drops the keys Pi rewrites itself: `lastChangelogVersion`, `extensionChangelogVersions`, `defaultProvider`, `defaultModel`, `defaultThinkingLevel`. They stay in the file locally but never show up in `yadm status` or commits.
`~/.claude/settings.json` uses a `claude-settings` filter the same way for `model` and `effortLevel` (written by `/model` and `/effort`); Claude's defaults (Opus 5.5, low effort) are pinned through `ANTHROPIC_MODEL` and `CLAUDE_CODE_EFFORT_LEVEL` in its `env` block.
`git:github.com/bry-guy/pi-reload-all` registers `/reload-all` (and `~/script/pi-reload-all` triggers it from the shell) by writing `$XDG_STATE_HOME/pi/reload-all.trigger` so every live Pi session reloads when idle. It also adds `/restart` and `/restart-all`, which quit Pi and reopen the session in the same terminal to pick up Pi updates and code that survives a reload. The `pi()` function in `.zshrc` does the reopening, so a terminal needs `source ~/.zshrc` once before they work there.
On personal machines, `.zshrc` sets `AGY_BRIDGE_TOOLS=codemode`, so Antigravity models call Pi's tools from `codemode` scripts instead of one at a time. The variable wins over `/agy bridge`, which saves its value but has no effect while the variable is set; use `AGY_BRIDGE_TOOLS=all pi` for one session. An agent in `.pi/agent/agents/` needs `codemode` in its `tools:` list, or Antigravity models can't call its file and shell tools.

### Pi and Claude DMs

Both Pi profiles load the private [`bry-guy/switchboard`](https://github.com/bry-guy/switchboard) package (formerly `dms`). After `yadm pull --ff-only`, start Pi once to install it. Pi-to-Pi DMs (`/dm-to`) work out of the box with Homebrew Python 3.11+; they don't need Claude or launchd.

For Pi-to-Claude DMs on a Mac, first run the disposable native checks with the installed Claude Code executable. They use normal Claude startup authentication and network access, but do not ask the model to take a turn. Repeat them after Claude Code upgrades.

```sh
switchboard="$HOME/.pi/agent/git/github.com/bry-guy/switchboard"
brew_bin="$(brew --prefix)/bin"
"$brew_bin/python3" -B "$switchboard/tests/integration.py" --native --claude-bin "$brew_bin/claude" &&
  "$brew_bin/python3" -B "$switchboard/tests/dm_queue.py" --native --claude-bin "$brew_bin/claude"
```

After both pass, quit Pi sessions using the broker and let it go idle. If replacing an existing LaunchAgent, stop it first with `launchctl bootout "gui/$(id -u)/net.bryguy.switchboard"` (or `net.bryguy.dms`, its old name; also delete `~/Library/LaunchAgents/net.bryguy.dms.plist`); restarting a broker loses queued DMs. Only load the new agent once the socket is free:

```sh
agent="$HOME/Library/LaunchAgents/net.bryguy.switchboard.plist"
test ! -e "/tmp/cc-socks-$(id -u)/bridge.sock" &&
  mkdir -p "${agent%/*}" &&
  install -m 644 "$HOME/.config/switchboard/net.bryguy.switchboard.plist" "$agent" &&
  launchctl bootstrap "gui/$(id -u)" "$agent"
```

The installed agent starts the Pi-managed broker and derives its paths from `$HOME` and the current UID. The tracked template doesn't start anything just because you pulled yadm. Reopen Pi and use `cc:<name>` to reach Claude.

### User background services

Cross-platform background daemons and interval jobs are declared once in `~/.config/user-services/services.toml` (scoped by `platforms`, `identities` from `~/.config/dotfiles/identity-profile` / `yadm local.class` for `personal` vs `work`, and executable `requires`) and managed by `~/script/user-services`:
- **macOS (`launchd`):** generates `~/Library/LaunchAgents/net.bryguy.<name>.plist` and loads/reloads via `launchctl` (unloading any service that does not match this host's platform/identity)
- **Linux with `systemd --user`:** generates `~/.config/systemd/user/bryguy-<name>.service` (plus `.timer` for interval jobs) and enables via `systemctl --user enable --now` (disabling non-matching managed units)
- **Headless containers without `systemd` (such as `tau`):** runs `~/script/user-services supervise` to manage matching daemons and interval jobs in one process
- **Automatic sync on pull:** `~/.config/yadm/hooks/post_pull` (and `post_merge`) runs `~/script/user-services sync` automatically after every `yadm pull`
- **Automatic pull on `tau`:** `dotfiles-pull` fast-forwards personal headless Linux machines to `origin/master` every 10 minutes over HTTPS, without an SSH key. It changes nothing if local edits are in the way, and logs why in `~/log/dotfiles-pull.log`

```sh
~/script/user-services list --all
~/script/user-services list --all --identity work
~/script/user-services sync
~/script/user-services status
~/script/user-services render --backend systemd --platform linux --identity work
```

### herdr tab names

herdr tabs are named like tmux windows (`command:repo`) and numbered by position (`2. cc:dx`, the tab prefix+2 switches to); these names always win over a name given by hand:
- `~/.zshrc` (`herdr_tab_name`) — names a tab after the command it runs, or `zsh:<repo>` at the prompt
- `~/script/herdr-tab-names` — names agent tabs after their session title (`cc:<title>`) from herdr's `pane.updated` events, and renumbers every tab on tab and pane events (and every 5s, as a closed tab can go unreported)
- `~/script/herdr-todo` (`prefix+t`) — toggles a manual `⚑` todo marker on the focused herdr pane via `pane report-metadata` (`custom:todo`)
- `~/Library/LaunchAgents/net.bryguy.herdr-tab-names.plist` — keeps that watcher running (`launchctl bootstrap gui/$(id -u) <plist>` once per machine)
- `~/script/library-publish` — publishes a standalone HTML page (with the images beside it) to the tailnet-only Library at `https://library.bry-guy.net`, keeping versions; a copy of `bin/library-publish` in `bry-guy/library`
- `~/script/tau` (`~/.local/bin/tau`) — creates or reattaches to a real tab inside `tau`'s `herdr server` via `herdr terminal attach --takeover` so sessions opened from a Local Mac split still live under `tau` in Herdr (`tau`, `tau pi`, `tau ls`, `tau <name>`; detach with `Ctrl+B q`)
- `~/script/pi-sync-host` (`net.bryguy.pi-sync-host`, personal macOS only) — connects outbound to `pi-syncd` (loading `PI_SYNC_TOKEN` from macOS Keychain) so `pi-web` can browse local history, view local projects, and spawn/resume `pi` sessions inside Herdr tabs

### Idle language servers

Each Claude Code session runs its own language servers (`typescript-language-server`, `gopls`, `lua-language-server`, `jdtls` from the LSP plugins), and an idle TypeScript one holds a gigabyte or more:
- `~/script/lsp-reaper` — stops the language servers of sessions whose terminal has had no input for an hour (`IDLE` seconds); Claude starts them again on its next LSP request. Sessions without a terminal are left alone.
- `~/Library/LaunchAgents/net.bryguy.lsp-reaper.plist` — runs it every 10 minutes, logging to `~/log/lsp-reaper.log` (`launchctl bootstrap gui/$(id -u) <plist>` once per machine)

### mem

[`mem`](https://github.com/bry-guy/mem) indexes every Claude Code and pi transcript into a searchable Ledger. Clone it to `~/dev/mem` and run `mise run install` (to `~/.local/bin/mem`) once per machine; its config and data stay machine-local in `~/.local/share/mem/` (`config.json`: judge on `127.0.0.1:8082`, embeddings on `127.0.0.1:8081`).
- pi: the `git:github.com/bry-guy/mem` package in `.pi/agent/settings.json` (both profiles) adds the `mem_*` tools and ingests each run
- Claude Code: `~/.claude/hooks/mem-ingest.sh` (a `Stop` hook) ingests each session as its turns end, and judges or embeds it when `MEM_AUTO_JUDGE` / `MEM_AUTO_EMBED` are `1`; `~/.claude/skills/mem` teaches the CLI
- herdr: `prefix+alt+m` opens `mem ui` in a popup (`.config/herdr/config.toml`)

### Local embeddings (llama-embed)

Work machines run a local `llama-server` for `Qwen3-Embedding-0.6B` on `127.0.0.1:8081` (used by `mem`; personal machines use Gemini embeddings instead), sleeping to ~110 MB RSS after 5 minutes idle and waking automatically on the next request:
- `~/Library/LaunchAgents/net.bryguy.llama-embed.plist` — LaunchAgent running `llama-server` (`-c 16384 -ub 16384 -np 1 --sleep-idle-seconds 300`; `launchctl bootstrap gui/$(id -u) <plist>` once per machine)
- `~/script/llama-embed` — manual toggle (`on` | `off` | `status`) to start, stop to 0 MB, or check RSS

### Automatic theme sync

The tracked theme sync pieces are:
- `~/script/theme-sync` — publishes the current `dark` / `light` appearance and display state, updates adaptive theme projections, reloads tmux and Ghostty, and coordinates display-aware font switching; light mode uses Sunfly and dark mode uses Moonfly
- `~/script/sunfly-install <extra...>` — updates tracked local Sunfly config files from `github.com/bry-guy/sunfly` or `SUNFLY_SOURCE_DIR`; required extras are explicit (`ghostty`, `pi`, `posting`, `tmux`, `claude`, `harlequin`, or `all`)
- `~/script/theme-watch` — macOS watcher combining `dark-notify` appearance events with Studio Display polling
- `~/Library/LaunchAgents/net.bryguy.theme-sync.plist` — user launch agent for automatic macOS syncing
- `~/.local/share/darkman/{dark-mode.d,light-mode.d}/50-theme-sync` — Linux darkman hooks
- `~/.local/share/posting/themes/{moonfly,sunfly}.yaml` — tracked explicit Posting themes; ignored `adaptive.yaml` is the live selected projection
- `~/.pi/agent/themes/{moonfly,sunfly}.json` — tracked local Pi themes
- `~/.config/tmux/theme.dark.conf` and `~/.config/tmux/theme.light.conf` — tracked complete tmux templates; `theme-sync` atomically copies the active template to `~/.config/tmux/theme.conf`
- `~/.config/ghostty/themes/Sunfly` — tracked Ghostty light theme with dark ANSI ink and paper-tint ANSI white slots
- `~/.config/ghostty/font-size.auto.conf` — ignored display-aware font-size projection: 14pt on Studio Display, 12pt on laptop/other displays
- `~/.claude/themes/{moonfly,sunfly}.json` — explicit Claude Code themes; ignored `adaptive.json` is the live selected projection
- `~/.config/harlequin/sunfly_textual_themes.py`, `~/.local/bin/harlequin`, and `~/.harlequin.toml` — Harlequin support that registers Moonfly/Sunfly, follows the shared state file while running in adaptive mode, adds previous-buffer support, and layers a terminal-safe `pane-nav` keymap (`Ctrl-Left/Down/Up/Right` for pane focus and `Ctrl-H/L` for tabs when distinguishable from Backspace) over the default `vscode` keymap
- `~/.config/nvim/lua/plugins/sunfly.lua` — tracked Neovim Sunfly loader glue; the current Sunfly Neovim implementation still uses Moonfly under the hood, so `bluz71/vim-moonfly-colors` remains a required dependency
- `~/docs/plans/light-theme-follow-up.md` — follow-up bug plan for remaining light-mode polish and automation issues

Useful commands:
```sh
~/script/sunfly-install all
~/script/theme-sync auto
~/script/theme-sync status
~/script/ghostty-font auto
~/script/ghostty-font sfmono-thick  # manual override; pauses display switching
~/script/ghostty-font sync            # reconcile automatic font after display changes
~/script/theme-sync-enable
~/script/theme-sync-disable
```

### Claude Vim cursor shapes

`~/.local/bin/claude` points to the tracked `~/script/claude` launcher. For interactive sessions, the launcher proxies the terminal while `~/script/claude-statusline` forwards Claude's `vim.mode` over a local socket: block for Normal/Visual and bar for Insert. The proxy also uses a bar while Claude's slash-command line is open and restores the block when it closes. Noninteractive Claude invocations pass straight through to the installed executable. Ghostty defaults to a nonblinking bar for shell input. This is a local workaround for [anthropics/claude-code#32469](https://github.com/anthropics/claude-code/issues/32469). The status line itself shows the model, the session's cost and its context use from what Claude passes in, and today's and the current 5-hour block's cost from `ccusage`. Those two figures are shared by every session, so one background `ccusage` run refreshes them in `~/.cache/claude-statusline/usage.json` at most once a minute, and drawing the line never waits for it.

`brew-apply-profile` automatically taps any required taps declared by the manifests and will continue past a failing manifest, then report a skipped-manifest summary at the end.

Apply one or more manifests directly:
```sh
~/script/brew-apply-manifest base.core ai.common ai.personal
```

Show the fully merged desired Brewfile for a profile:
```sh
~/script/brew-wanted personal-macos
```

Audit installed Homebrew state against a profile:
```sh
~/script/brew-audit personal-macos
```

Ignore a local-only package explicitly by adding a Brewfile-style entry to:
- `~/.config/dotfiles/brew-ignore`

Example:
```sh
cat >> ~/.config/dotfiles/brew-ignore <<'EOF'
brew "foo"
cask "bar"
tap "homebrew/cask-fonts"
EOF
```

`brew-audit` treats ignored entries as intentional local exceptions. It also reports stale ignores so the file stays tidy.

### Current local machine selection
To avoid passing a profile every time, set one of:
- `DOTFILES_BREW_PROFILE=personal-macos`, or
- `~/.config/dotfiles/brew-profile` containing the selected profile name

Normally, `~/script/setup personal-macos` or `~/script/setup work-macos` writes this file automatically.
On this machine, the local profile file is used.

## Remembering Brew drift

Interactive shells wrap `brew` and mark package state dirty after successful mutating commands such as:
- `brew install`
- `brew uninstall`
- `brew tap`
- `brew upgrade`

When state is dirty, the shell reminds me to run:

```sh
~/script/brew-audit
```

The intended workflow is:
1. install something normally when needed
2. run `~/script/brew-audit`
3. either add it to the right tracked manifest or explicitly add it to `~/.config/dotfiles/brew-ignore`
4. uninstall it if it was temporary or accidental

## Package ownership

### mise owns (macOS + Linux)
- cross-platform self-contained global CLIs in `~/.config/mise/config.toml` (e.g. `neovim`, `ripgrep`, `fd`, `fzf`, `gh`, `jq`, `yq`, `xq`, `just`, `jj`, `uv`, `direnv`, `age`, `sops`, `opentofu`, `kubectl`, `helm`, `kubectx`, `duckdb`, `glow`, `hugo`, `marp-cli`, `pandoc`, `tree-sitter`, `herdr`, `pi`, `ccusage`, `skills`, `node`)
- OS- and role-scoped global CLIs via `yadm` alternates under `~/.config/mise/conf.d/`:
  - `15-linux.toml##os.Linux` (`eza`, since upstream publishes Linux binaries only)
  - `20-work.toml##class.work` (`awscli`, `aws-vault`, `todoist`)
- project-local tooling and versioned runtimes in repo `mise.toml` files (which override global versions automatically)

Upgrade global CLIs on any OS with `mise upgrade` (or pin a single tool version in `~/.config/mise/config.toml` when needed). Temporary machine-local exceptions can live in untracked `~/.config/mise/conf.d/99-local.toml` or `~/.mise.local.toml`.

### Brew owns (macOS only)
- OS/shell primitives and package managers (`antidote`, `bash-completion`, `coreutils`, `curl`, `eza`, `mas`, `mise`, `parallel`, `tmate`, `tmux`, `tree`, `watch`, `wget`, `yadm`)
- native C libraries, database services, and compile helpers (`imagemagick`, `libpq`, `pgcli`, `postgresql@16`, `ruby-build`, `llama.cpp`, `ollama`, `ansible`, `flyway`)
- GUI apps, fonts, and macOS desktop utilities/casks

### Distro package manager owns (Linux only)
- minimal OS base (`ca-certificates`, `curl`, `git`, `openssh-client`, `tar`, `tmux`, `tree`, `unzip`, `wget`, `zsh`) when root/sudo is available; non-root containers rely on the base image plus user-local `mise` + `yadm` + `antidote`

## Identity selection

Machine identity is selected locally, not committed.

### Commands
Apply machine-local identity files:
```sh
~/script/identity-apply personal
```

On a work-scoped machine, this also works and records the machine profile as `work`:
```sh
script/identity-apply work
```

Inspect the current generated identity files:
```sh
~/script/identity-current
```

### What identity apply writes locally
- `~/.config/dotfiles/identity-profile`
- yadm's `local.class` (the profile), which selects `##class.work` alternates such as `~/.config/just/justfile`
- `~/.gitconfig.identity.local`
- `~/.gitconfig.identity.work`
- `~/.ssh/config.identity`
- `~/.ssh/git-personal.pub`
- `~/.ssh/git-work.pub` (when available)

Tracked git config sets the personal identity (`Bryan Smith <bryan@bry-guy.net>`) as the default on every machine, then includes:
- `~/.gitconfig.identity.local` as an optional machine-local override (written by identity apply)
- `~/.gitconfig.identity.work` for repos whose remote points at `lumora.ghe.com`

Tracked SSH config includes `~/.ssh/config.identity` and uses the 1Password SSH agent.

Two things on a personal Mac skip 1Password, so agents and reconnects don't wait on Touch ID:
- **`bry-guy` GitHub repos** use the `gh` login over HTTPS (`.gitconfig.darwin-personal`, selected by `local.class`). Pushes to this dotfiles repo still go over SSH with 1Password, because tau runs what lands here.
- **`ssh tau`** uses `~/.ssh/tau`, an untracked key that only opens tau, on machines that have it. Agent-role shells don't use it.

### Host-based identity behavior
- `github.com` uses the personal SSH key and personal git email
- `lumora.ghe.com` uses the work SSH key and work git email

That means the same tracked dotfiles can be used on personal and work machines without changing committed config.
The machine-local files are generated from 1Password and kept out of the repo.

### Personal identity defaults
- git name: `Bryan Smith`
- git email: `bryan@bry-guy.net`
- 1Password account: `my.1password.com`
- 1Password vault: `Private`
- key item title: `git-personal`
- legacy fallback key item title: `brainbook.local`

### Work identity defaults
- git name: `Bryan Smith`
- git email: `bryan@lumoratech.com`
- 1Password account: `my.1password.com`
- 1Password vault: `Lumora`
- key item title: `git-work`

Both personal and work defaults can be overridden with environment variables before running `script/identity-apply`.

## Secrets

Secrets should live in 1Password, not in a sourced `~/.secrets` file.

Current shell behavior already loads some secrets from 1Password when available. For example, `GEMINI_API_KEY` is now loaded from:

```text
op://bry-guy/GEMINI_API_KEY/credential
```

The direction is:
- no new secrets in `~/.secrets`
- prefer `op read`, `op run`, or targeted shell loading
- keep machine-global secrets in the appropriate 1Password vault

`OPENROUTER_API_KEY` comes from the macOS Keychain on personal Macs (`.zshrc`), and from the environment the cluster sets on machines such as `tau`.
