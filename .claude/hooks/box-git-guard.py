#!/usr/bin/env python3
"""PreToolUse(Bash) hook, run only on a Lumora box (settings.json checks for /box).

The box's ~/lumora-platform, ~/wattsonic-neo and ~/worktrees/* are synced from the Mac (Mutagen; .git not synced).
Git that changes their files or HEAD rewrites the Mac's working tree, or commits on a base the Mac doesn't have.
Box agents work in their own worktrees under ~/tasks; in a synced folder only git that leaves the tree alone runs
(status, diff, log, fetch, worktree, branch, ...). Exit 2 blocks the call and shows the agent why.
"""
import json
import os
import re
import shlex
import sys

HOME = os.path.expanduser("~")
SYNCED = [os.path.join(HOME, d) for d in ("lumora-platform", "wattsonic-neo", "worktrees")]
CHANGES_TREE = {"checkout", "switch", "reset", "stash", "restore", "merge", "rebase", "pull", "commit", "cherry-pick",
                "revert", "am", "apply", "clean", "rm", "mv", "add"}
# git options that take a separate value, so the value isn't mistaken for the subcommand
TAKES_VALUE = {"-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"}


def synced(path):
    path = os.path.realpath(path)
    return any(path == root or path.startswith(root + os.sep) for root in SYNCED)


def blocked(command, cwd):
    """The synced folder a git command in `command` would change, or None."""
    here = cwd
    for segment in re.split(r"&&|\|\||[;|\n]", command):
        try:
            words = shlex.split(segment)
        except ValueError:
            words = segment.split()
        if not words:
            continue
        if words[0] == "cd":
            here = os.path.join(here, os.path.expandvars(os.path.expanduser(words[1] if len(words) > 1 else "~")))
            continue
        git = next((i for i, w in enumerate(words) if os.path.basename(w) == "git"), None)
        if git is None:
            continue
        where, i = here, git + 1
        while i < len(words) and words[i].startswith("-"):
            if words[i] == "-C" and i + 1 < len(words):
                where = os.path.join(where, os.path.expanduser(words[i + 1]))
                i += 2
            else:
                i += 2 if words[i] in TAKES_VALUE else 1
        if i < len(words) and words[i] in CHANGES_TREE and synced(where):
            return os.path.realpath(where), words[i]
    return None


def self_test():
    t = os.path.join(HOME, "tasks", "x")
    p = os.path.join(HOME, "lumora-platform")
    assert blocked("git commit -m x", p)
    assert blocked("rtk git checkout main", p)
    assert blocked("cd ~/lumora-platform && git stash", t)
    assert blocked("git -C ~/worktrees/foo reset --hard", t)
    assert blocked("git -c user.name=x commit -m y", p)
    assert not blocked("git commit -m x", t)
    assert not blocked("git status && git log --oneline -3", p)
    assert not blocked("git fetch origin && git worktree add ~/tasks/y -b bryan/y origin/main", p)
    assert not blocked("git -C ~/tasks/x commit -m y", p)
    assert not blocked("cd ~/tasks/x && git add -A && git commit -m y", p)
    print("ok")


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        self_test()
        sys.exit(0)
    event = json.load(sys.stdin)
    hit = blocked(event.get("tool_input", {}).get("command", ""), event.get("cwd") or os.getcwd())
    if hit:
        print(f"Blocked: `git {hit[1]}` in {hit[0]}, a folder synced from the Mac. Git there rewrites the Mac's files "
              "or commits on a base the Mac doesn't have. Work in your own worktree under ~/tasks (skill box-tasks).",
              file=sys.stderr)
        sys.exit(2)
