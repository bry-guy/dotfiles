---
name: mem
description: Look up what earlier Claude Code and pi sessions decided, tried, abandoned or were redirected on, through Bryan's `mem` Ledger (github.com/bry-guy/mem), and publish a handoff Manifest. Use before proposing a design or redoing an investigation that may have been done before, when picking up or inspecting another session's work, and at a task's done, park or block point when Bryan asks for a handoff.
---

# mem

`mem` (`~/.local/bin/mem`) indexes every Claude Code and pi transcript on this machine into a Ledger. A Stop hook keeps
the current session in it. pi has these as native tools (`mem_brief`, `mem_search`, `mem_show`, `mem_report`); Claude
runs the same commands through Bash. Add `--json` for structured output.

- **Search prior work:** `mem search "QUERY" [--repo NAME] [--file PATH_SUBSTRING] [--limit 10]`. Use it for prior
  architectural decisions, Bryan's redirects, dead ends and a file's history before proposing new designs.
  `--mode fts` when the embed server (`127.0.0.1:8081`) is down.
- **Brief a session:** `mem brief --active` lists recent sessions; `mem brief SESSION_ID` prints its Manifest and the
  coordinates of its key turns. Brief before showing raw turns, to keep context lean.
- **Read a turn verbatim:** `mem show TURN_ID [--window N]`, with a turn id from `brief` or `search`.
- **Publish a handoff:** `mem report --session SESSION_ID --status DONE|DONE_ASSUMPTIONS|PARTIAL|PARKED|STOPPED|NEEDS_YOU|ACTIVE
  --goal "..." [--summary ... --decisions ... --assumptions ... --evidence ... --dead-ends ... --question ...]`
  (`mem report --help` for every field). Only when Bryan asks for one.

The Ledger holds transcripts verbatim: redact secrets from anything quoted out of it.
