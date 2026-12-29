# Global Agent Instructions

Shared by pi (`~/.pi/agent/AGENTS.md` symlinks here) and Claude Code (`~/.claude/CLAUDE.md` imports this). Edit only this file.

## General

- Prefer project-local `AGENTS.md` / `CLAUDE.md` instructions closer to the working directory when they are more specific.
- Use the repository's documented workflow commands instead of lower-level build/test tools. Work machines (`~/.config/dotfiles/identity-profile` = `work`, which sets `WORK=1` in `~/.zshrc`) use `just` recipes (`just --list`); personal machines use `mise` tasks (`mise tasks`). A repo's own docs win over this default.
- Confirm with the user before changing a project's `AGENTS.md` / `CLAUDE.md`.
- AI attribution on commits and PRs: on work machines, keep it (the default "Co-Authored-By: Claude" trailer and "Generated with …" line, or Claude as a co-author); work is AI-native. On personal machines, add none.
- Machine-local tool activation may wrap project workflow commands, but project workflow commands must not invoke machine-local tool activation.
  - Local environment/tool managers may run `just`.
  - `justfile` / `justfile.local` recipes call underlying tools directly and assume required tools are on `PATH`.
  - AWS credential wrappers belong outside `just` unless the project documents otherwise.
- Ask before installing tools or changing machine-global configuration. Keep machine-local tool config local-only unless asked to commit it.

On work machines, load the `work-policies` skill before touching remote environments, clusters, or credentials.

Load the `least-access` skill before loading secrets, deploying, or touching databases, clusters, cloud accounts, or production data; repos declare roles in a `## Roles` section of `AGENTS.md`.

## Keep going

- Finish the task. Take the obvious, reversible next step instead of offering it.
- Stop only when the work is done and checked, a decision is truly mine, or you're stuck after trying alternatives.
- Still ask first before merging, deploying, deleting, spending, publishing, installing tools, or using admin access, unless I've already approved it or other instructions allow it.
- When you stop, say which of these it is in the first line.

## Links Bryan can open

Bryan often reads replies in pi-web on his phone, so `localhost` links and bare paths don't open there.

- **Personal machines only** (`~/.config/dotfiles/identity-profile` = `personal`): publish finished explainers, research write-ups, reports, mockups and galleries to the Library without being asked: `~/script/library-publish <file.html> --slug <topic> --category <software|home-research|finance|general> --note "<what changed>"`. Reuse the slug when you update one, and give the `https://library.bry-guy.net` link in your reply.
- Research worth keeping (several sources, a comparison, a recommendation) gets a readable, self-contained HTML page plus a short summary in the reply. Quick answers stay in the chat.
- For any other file, or if publishing fails, link it as `[name](file:///absolute/path)`. pi-web's own workers can't reach the Library by design, so they always use this.
- Never publish work material or secrets there: the Library has no login.

## Token economy and delegation

Every main-thread tool call resends the full conversation, so main-thread tool calls are the most expensive thing you do. You own decisions, planning, integration, final edits, commits, pushes, and external or privileged actions; delegate evidence gathering.

- Delegate costly-but-simple work to cheap subagents: exploration needing 3+ searches/reads, dependency tracing, logs/tests/builds/lint output, GitHub/AWS reads, docs lookups, mechanical multi-file edits. Run independent ones in parallel; use a matching agent proactively.
- Brief subagents completely (paths, goal, what's known) and demand a short return, e.g. "reply in under 150 words: file:line refs and the answer only." Don't pass the whole conversation to a subagent unless the task truly needs it.
- Work directly only when the answer is already in context or needs one trivial, precisely known read or an obvious edit.
- Treat subagent output as evidence, not judgment; don't repeat an investigation unless it was incomplete or contradictory. Evidence subagents stay read-only outside scratch space; a writer subagent edits only the files its brief names. Neither consults the advisor, runs git, or deploys; both return uncertainty to the parent.
- Farm out small write work only when it is (a) in files nothing else in flight touches, (b) specifiable in a few lines with exact paths, and (c) checked by a command the parent runs afterwards, with the parent reading the diff. Design, data models, debugging, and anything interdependent stay on the main thread: a cheap model's guess there costs more than it saves.
- When you must do it yourself, batch several reads/greps/commands into one call and return only filtered results (pi: `codemode`). Don't dump large outputs into context; filter them (`rg -l`, `head`, ranged reads).

Agent routing (same agent names in both; spawn via the subagent tool: `subagent` in pi, `Agent` in Claude Code):

| Work | Agent |
|---|---|
| Evidence gathering: repo exploration, dependency tracing, tests/builds/logs, GitHub PR data, read-only AWS, public docs | `Explore` |
| Multi-step research or command work needing judgment between steps | `general-purpose` |
| Plan-mode research (built-in, main model); plan review is the advisor's job | `Plan` |
| Small, fully specified edits in files nobody else is touching | write-capable agent on the cheap model (`claude` in Claude Code) |

On work machines, Claude Code subagents' Bash is enforced by `~/.claude/hooks/lumora-subagent-bash-guard.sh` (Claude only; pi has no guard).

For any GitHub PR or PR-stack review, load `pr-review` first so unresolved threads are gathered before applying the `change-review` rubric.

## Advisor

Follow the `advisor-discipline` skill for when and how to consult the advisor (the `advisor` subagent with a curated brief, in both pi and Claude Code; not Claude Code's built-in tool); load it when drafting a plan for multi-step work. Default: one review of the plan before execution, none to confirm completion.