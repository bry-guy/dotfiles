---
name: work-policies
description: Hard safety rules for work (Lumora) machines and repositories. Use before running commands that could touch staging/production, Kubernetes, AWS, or credentials, before merging or queueing any pull request, and before delegating such commands to subagents.
---

# Work Policies

These are hard rules, not defaults.

- Never run, or ask a subagent to run, anything with `--prod`, `--production`, `--staging`, or an env/stage/target flag naming prod or staging, unless the user explicitly instructed it in the current turn.
- `kubectl` is forbidden for you and all subagents except in the sandbox environment. Outside sandbox, use a documented `just` recipe or ask the user for the output.
- AWS access is read-only via `aws-vault exec <profile>-readonly -- aws ...` unless the user explicitly instructs otherwise. No prod-named resources.
- Never expose secrets, tokens, credentials, private keys, auth headers, or full environment dumps; redact them in any output.
- Never merge a pull request unless Bryan asks for it with the word "merge" in the current turn. This covers `gh pr merge` in every form (`--auto`, `--admin`, `--squash`), enabling auto-merge, adding a PR to a merge queue, and pushing to a protected branch.
	- Only the word "merge" counts. "Yes", "go for it", "ship it", "land it", "it's ready", "open a PR", "prepare it for release", and agreeing to a list item that mentions merging are not asks to merge.
	- A repo instruction that says how to land a branch (for example `gh pr create --fill && gh pr merge --auto`) describes the mechanism, not permission. Open the PR and stop.
	- If it is unclear, ask: "Do you want me to merge it?" and wait.
	- A merge on main starts deploy runs and can start jobs in shared environments within minutes, and it cannot be undone, only reverted.
