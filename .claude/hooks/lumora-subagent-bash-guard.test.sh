#!/usr/bin/env bash
# Regression tests for lumora-subagent-bash-guard.sh. Feeds hook JSON only; never runs payload commands.
set -uo pipefail

guard="$(cd "$(dirname "$0")" && pwd)/lumora-subagent-bash-guard.sh"
fake_home="$(mktemp -d)"
trap 'rm -rf "$fake_home"' EXIT
mkdir -p "$fake_home/.config/dotfiles" "$fake_home/bin"
# mise's jq shim refuses untrusted configs under a fake HOME; use the real binary.
ln -s "$(PATH=/usr/bin:/bin command -v jq)" "$fake_home/bin/jq"
ln -s "$(PATH=/usr/bin:/bin command -v python3)" "$fake_home/bin/python3"
fail=0

run() { # profile mode command -> exit code
  if [ "$1" = none ]; then rm -f "$fake_home/.config/dotfiles/identity-profile"
  else printf '%s\n' "$1" > "$fake_home/.config/dotfiles/identity-profile"; fi
  python3 -c 'import json,sys; print(json.dumps({"tool_input":{"command":sys.argv[1]}}))' "$3" |
    HOME="$fake_home" PATH="$fake_home/bin:$PATH" "$guard" "$2" >/dev/null 2>&1
  echo $?
}
expect() { # want profile mode command
  local got; got="$(run "$2" "$3" "$4")"
  if [ "$got" != "$1" ]; then echo "FAIL want=$1 got=$got [$2/$3] $4"; fail=1; fi
}
allow() { expect 0 work explore "$1"; }
deny() { expect 2 work explore "$1"; }

# Local reads
allow 'rg -n foo src'
allow 'git log --oneline -20'
allow 'git show HEAD~1 --stat'
allow 'git blame src/a.ts'
allow 'git diff main | head -50'
allow 'just test'
# GitHub reads
allow 'gh pr view 12'
allow 'GH_HOST=lumora.ghe.com gh pr diff 12'
# AWS reads
allow 'aws-vault exec dev-readonly -- aws logs describe-log-groups'
allow 'aws-vault exec dev-readonly -- aws sts get-caller-identity'
# Quoted shell metacharacters, git -C, rtk, plain reads
allow "rg -n 'foo|bar' src"
allow 'grep -rn "a;b" .'
allow 'git -C /x log --oneline'
allow 'rtk proxy git status'
allow 'cat a.txt'
allow "sed -n '1,20p' f"
allow 'cd /repo && rg x'
allow 'rg x 2>&1 | head'
allow 'jq . f.json'
allow 'git branch -a'
# Chains are judged one command at a time
allow 'ls a && wc -l b'
allow 'cd /repo && rg x; echo ---; rg y 2>/dev/null | head'
allow 'ls x || echo none'
allow "rg 'a;b' f && head f"
allow 'ls && gh pr view 12'
# Scratchpad python, box exec
allow 'uv run --project /x dev box exec -- ls /tmp'

allow 'python3 /tmp/claude-1/scratchpad/a.py'
allow "uv run dev box exec -- bash -c 'cd /home/dev/lumora-platform && bazel test //x'"

# Writes, remote, prod
deny 'rm -rf src'
deny 'git push origin main'
deny 'git log --output=/tmp/x'
deny 'git show --ext-diff HEAD'
deny 'gh pr comment 12 -b hi'
deny 'gh api -X POST repos/o/r/pulls'
deny 'aws-vault exec dev -- aws s3 ls'
deny 'aws-vault exec dev-readonly -- aws s3 rm s3://b/k'
deny 'just deploy --prod'
deny 'just test --env=staging'
deny 'kubectl get pods'
deny 'curl https://example.com'
# Shell operators and scratch escapes
deny 'rg foo; rm x'
deny 'rg foo && rm x'
deny 'echo $(id)'
deny 'rg foo > src/out.txt'
deny 'cd /tmp/claude-1/scratchpad && curl https://example.com'
deny 'git diff | sh'
deny 'rg "$(id)"'
deny 'sed -i s/a/b/ f'
deny "sed -n 'w out' f"
deny 'git -C /x push'
deny 'git branch -D x'
deny 'python3 src/a.py'
deny 'uv run dev box exec -- git commit -m x'
deny 'uv run dev box exec -- uv run dev stack restart'
deny 'uv run dev box exec -- ls; rm -rf x'
deny 'sort -o out f'
deny 'cd /x && rm y'
deny 'ls && rm x'
deny 'rg x; curl https://example.com'
deny 'ls || git push'
deny 'cd /x && git -C /y push'
deny "rg 'a' && sed -i s/a/b/ f"
deny 'ls & rm x'
deny 'ls && echo $(id)'
deny 'ls; python3 -c "import os"'
# Unknown mode fails closed
expect 2 work bogus 'ls'
# Profile gate
expect 0 personal explore 'rm -rf src'
expect 2 none explore 'rm -rf src'
expect 2 garbage explore 'rm -rf src'

[ "$fail" = 0 ] && echo "all guard tests passed"
exit "$fail"
