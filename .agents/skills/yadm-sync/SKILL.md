---
name: yadm-sync
description: Keep Bryan's yadm dotfiles in sync on personal and work machines. Use when making machine-level developer tooling, shell, or agent configuration changes, and when Bryan approves those changes or asks to sync dotfiles.
---

# Sync approved dotfiles

- Work from `$HOME` and verify that `yadm introspect repo` points to the dotfiles repository. Use yadm, not the project checkout's Git repository.
- Edit tracked home-relative files and the right yadm alternate for each profile. Check the effect of shared changes on both work and personal machines. Never track credentials, secrets, or machine-local state.
- When Bryan says he's happy with the changes, treat that as approval to commit and push those dotfiles changes. Do it in the same turn; don't leave approved config sitting locally or ask for separate push permission. This applies only to his yadm dotfiles, not product repositories.
- Fetch before publishing and inspect the branch, upstream, index, and working tree. Pull fast-forward-only when behind and safe to do so. Ask before resolving conflicts, stashing or overwriting local changes, or including unrelated edits or local commits. Never force-push.
- Commit only the approved paths, push to the configured upstream, and verify the commit is on the remote. If unsure about scope, profile impact, or how to reconcile history safely, ask Bryan. If blocked, report what is still local and why.
