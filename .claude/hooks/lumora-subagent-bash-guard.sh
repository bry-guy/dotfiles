#!/usr/bin/env bash
set -euo pipefail

mode="${1:-unknown}"
input="$(cat)"

# Lumora work guard: off only on machines explicitly marked personal; a missing or unknown profile stays enforced.
[ "$(cat "$HOME/.config/dotfiles/identity-profile" 2>/dev/null)" = personal ] && exit 0

block() {
  echo "Blocked by Lumora subagent Bash guard: $*" >&2
  exit 2
}

if command -v jq >/dev/null 2>&1; then
  cmd="$(printf '%s' "$input" | jq -r '.tool_input.command // empty')" || block "could not parse hook JSON with jq."
else
  command -v python3 >/dev/null 2>&1 || block "jq/python3 unavailable; cannot safely inspect Bash command."
  cmd="$(python3 -c 'import json,sys; print(json.load(sys.stdin).get("tool_input",{}).get("command", ""))' <<< "$input")" || block "could not parse hook JSON with python3."
fi

# Trim leading/trailing whitespace.
cmd="$(printf '%s' "$cmd" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
[ -z "$cmd" ] && exit 0

# Global remote-environment guard: no subagent may target staging/prod.
if printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])--(prod|production|staging)(=|[[:space:]]|$)'; then
  block "--prod/--production/--staging must be run only by Claude with explicit user instruction."
fi

if printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])--(env|environment|stage|target)(=|[[:space:]])[^[:space:]]*(prod|production|staging)[^[:space:]]*([[:space:]]|$)'; then
  block "prod/staging environment flags must be run only by Claude with explicit user instruction."
fi

if printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])(AWS_PROFILE|AWS_ENV|ENV|ENVIRONMENT|STAGE|TARGET_ENV|DEPLOY_ENV)=[^[:space:]]*(prod|production|staging)[^[:space:]]*([[:space:]]|$)'; then
  block "prod/staging environment variables must be run only by Claude with explicit user instruction."
fi

# Global kubectl prohibition: no subagent may run kubectl. Claude is also instructed to avoid it (see CLAUDE.md).
if printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])kubectl([[:space:]]|$)'; then
  block "kubectl is forbidden for all subagents. Claude must avoid it as well (see CLAUDE.md)."
fi

# explore: one agent for all evidence gathering; route each command to the matching guard below.
if [ "$mode" = "explore" ]; then
  case "$cmd" in
    gh\ *|GH_HOST=*) mode=gh-fetcher ;;
    aws-vault\ *|python3\ -c\ *|python\ -c\ *) mode=remoter ;;
    *) mode=basher ;;
  esac
fi

# gh-fetcher may run read-only GitHub/GHE commands only.
if [ "$mode" = "gh-fetcher" ]; then
  case "$cmd" in
    *$'\n'*) block "gh-fetcher may only run one-line gh commands." ;;
  esac

  if printf '%s\n' "$cmd" | grep -Eq '[;&|<>`]|\$\('; then
    block "gh-fetcher may not use shell operators, pipes, redirection, or command substitution."
  fi

  stripped="$cmd"
  stripped="${stripped#GH_HOST=lumora.ghe.com }"

  case "$stripped" in
    gh\ pr\ comment\ *|gh\ pr\ review\ *|gh\ pr\ merge\ *|gh\ pr\ checkout\ *|gh\ pr\ create\ *|gh\ pr\ edit\ *|gh\ pr\ close\ *|gh\ pr\ reopen\ *|gh\ workflow\ run\ *|gh\ repo\ fork\ *|gh\ auth\ login\ *)
      block "gh-fetcher may only run read-only gh commands."
      ;;
  esac

  if printf '%s\n' "$stripped" | grep -Eiq '(^|[[:space:]])(-X|--method)(=|[[:space:]]|$)'; then
    block "gh-fetcher may not override gh api HTTP methods."
  fi

  case "$stripped" in
    gh\ api\ graphql\ *)
      if printf '%s\n' "$stripped" | grep -Eiq '(^|[^[:alnum:]_])mutation([^[:alnum:]_]|$)'; then
        block "gh-fetcher may not run GraphQL mutations."
      fi
      ;;
    gh\ api\ *)
      if printf '%s\n' "$stripped" | grep -Eiq '(^|[[:space:]])(-f|--field|-F|--raw-field|--input)(=|[[:space:]]|$)'; then
        block "gh-fetcher may not send REST gh api fields or request bodies."
      fi
      ;;
  esac

  case "$stripped" in
    gh\ pr\ view\ *|gh\ pr\ diff\ *|gh\ pr\ checks\ *|gh\ pr\ list|gh\ pr\ list\ *|gh\ search\ *|gh\ api\ repos/*/pulls/*|gh\ api\ repos/*/issues/*/comments*|gh\ api\ repos/*/commits/*/status*|gh\ api\ repos/*/commits/*/check-runs*|gh\ api\ graphql\ *) exit 0 ;;
  esac

  block "gh-fetcher command is outside the read-only gh allowlist."
fi

# Basher has two tiers:
#   * Scratchpad sandbox (relaxed) — commands operating inside the session
#     scratchpad get a throwaway local sandbox: chaining, pipes, redirection,
#     file mutation, and local build/test tooling are all allowed.
#   * Everywhere else (strict) — narrow default-deny allowlist of diagnostics and
#     safe local lifecycle commands, plus a single pipe chain into read-only
#     filters and redirection into the scratchpad.
# The global prod/staging + kubectl guards above apply to BOTH tiers.
if [ "$mode" = "basher" ]; then
  case "$cmd" in
    *$'\n'*) block "basher may only run one-line commands." ;;
  esac

  # A session's scratchpad, or a background job's temp folder ($CLAUDE_JOB_DIR/tmp).
  scratch_re="((/private)?/tmp/claude-[^[:space:]]+/scratchpad|${HOME//./\\.}/\\.claude/jobs/[^/[:space:]]+/tmp)"

  # --- Scratchpad sandbox (relaxed) -----------------------------------------
  # Entered when the command sets cwd into the scratchpad via a leading
  # `cd <scratchpad>`, or is a `pnpm -C/--dir <scratchpad> ...` invocation.
  # Inside, arbitrary local commands are permitted; we still block network,
  # remote, privileged, remote-git, and package-publish egress (dangerous
  # regardless of cwd). Confinement is best-effort: a relaxed command could
  # still name an absolute path outside the scratchpad. This is an accepted
  # tradeoff for a cooperative agent working on ephemeral, gitignored files.
  if printf '%s\n' "$cmd" | grep -Eq "^cd[[:space:]]+${scratch_re}" \
     || printf '%s\n' "$cmd" | grep -Eq "^pnpm[[:space:]]+(-C|--dir)[[:space:]]+${scratch_re}/"; then
    if printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])(sudo|aws|curl|wget|ssh|scp|sftp|rsync|nc|telnet)([[:space:]]|$)'; then
      block "basher may not run privileged, network, or remote-service commands, even in the scratchpad."
    fi
    if printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])git[[:space:]]+(push|pull|fetch|clone|remote)([[:space:]]|$)'; then
      block "basher may not run remote git operations, even in the scratchpad."
    fi
    if printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])(pnpm|npm|npx|yarn)[[:space:]]+publish([[:space:]]|$)'; then
      block "basher may not publish packages, even in the scratchpad."
    fi
    exit 0
  fi

  # --- Strict tier (real repos) ---------------------------------------------
  # Allowed operators: a single pipe chain into read-only filters, redirection (>/>>) targeting a scratchpad path, a
  # leading `cd <dir> &&`, and 2>&1 or >/dev/null. Everything else is blocked.
  # Operators are read with quoted text removed, so a search pattern such as 'a|b' or "x;y" is not taken for a pipe or a
  # chained command. $( and backticks still run inside double quotes, so only single-quoted text hides those.
  sq="$(printf '%s' "$cmd" | sed -E "s/'[^']*'/''/g")"
  uq="$(printf '%s' "$sq" | sed -E 's/"[^"]*"/""/g; s/[0-9]?>&[0-9]//g; s/[0-9]?>[[:space:]]*\/dev\/null//g')"
  uq="$(printf '%s' "$uq" | sed -E 's/^cd[[:space:]]+[^[:space:];&|<>]+[[:space:]]*&&[[:space:]]*//')"

  if printf '%s\n' "$sq" | grep -Eq '`|\$\('; then
    block "basher may not use command substitution."
  fi

  # A chain (&&, ||, ;) is judged one command at a time, each by this whole guard as if run alone.
  if printf '%s\n' "$uq" | grep -Eq '&&|\|\||;'; then
    # System python first: a mise shim fails in any folder whose mise config is untrusted.
    py=/usr/bin/python3; [ -x "$py" ] || py=python3
    segs="$("$py" -c '
import json, sys
s, out, cur, q, i = sys.argv[1], [], "", None, 0
while i < len(s):
    c = s[i]
    if q:
        cur += c
        if c == q: q = None
        elif c == "\\" and q == "\"" and i + 1 < len(s): cur += s[i + 1]; i += 1
    elif c in "\"'"'"'": q = c; cur += c
    elif c == "\\" and i + 1 < len(s): cur += c + s[i + 1]; i += 1
    elif s.startswith("&&", i) or s.startswith("||", i): out.append(cur); cur = ""; i += 1
    elif c == ";": out.append(cur); cur = ""
    else: cur += c
    i += 1
for seg in out + [cur]: print(json.dumps({"tool_input": {"command": seg.strip()}}))
' "$cmd")" || block "could not split the command chain."
    while IFS= read -r seg; do
      printf '%s' "$seg" | "${BASH_SOURCE[0]}" "$1" || exit 2
    done <<< "$segs"
    exit 0
  fi

  if printf '%s\n' "$uq" | grep -Eq '[;&<]'; then
    block "basher may not use command chaining (;, &&, &), backgrounding, or input redirection, except a leading cd <dir> &&."
  fi

  # Redirection: every > / >> target must be a scratchpad path.
  if printf '%s\n' "$uq" | grep -Eq '>'; then
    redir_all=$(printf '%s\n' "$uq" | grep -oE '>>?' | wc -l | tr -d ' ' || true)
    redir_ok=$(printf '%s\n' "$uq" | grep -oE ">>?[[:space:]]*${scratch_re}[^[:space:]]*" | wc -l | tr -d ' ' || true)
    if [ "$redir_all" != "$redir_ok" ]; then
      block "basher redirection may target only a scratchpad path."
    fi
  fi

  # Pipes: stages after the first must be read-only filters. The first stage is
  # validated against the allowlist below.
  cmd_head="$uq"
  if printf '%s\n' "$uq" | grep -q '|'; then
    IFS='|' read -ra _stages <<< "$uq" || true
    _i=1
    while [ "$_i" -lt "${#_stages[@]}" ]; do
      _stage="$(printf '%s' "${_stages[$_i]}" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
      _bin="$(printf '%s' "$_stage" | awk '{print $1}')"
      case "$_bin" in
        grep|rg|head|tail|wc|sort|uniq|jq|cut|tr|nl|column) ;;
        *) block "basher pipe stage '$_bin' is not a read-only filter (allowed: grep rg head tail wc sort uniq jq cut tr nl column)." ;;
      esac
      _i=$((_i + 1))
    done
    cmd_head="$(printf '%s' "${_stages[0]}" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  fi

  if printf '%s\n' "$uq" | grep -Eq '^[A-Za-z_][A-Za-z0-9_]*='; then
    block "basher may not set environment variables."
  fi

  if printf '%s\n' "$uq" | grep -Eiq '(^|[[:space:]])(sudo|rm|rmdir|mv|cp|chmod|chown|aws|curl|wget|ssh|scp|sftp|kubectl|mysql|redis-cli|brew|npx|npm|yarn)([[:space:]]|$)'; then
    block "basher may not run mutating, network, remote-service, package-manager, or privileged commands outside the scratchpad."
  fi

  if printf '%s\n' "$uq" | grep -Eiq '(^|[[:space:]])git[[:space:]]+(add|commit|push|pull|fetch|merge|rebase|reset|checkout|switch|restore|clean|stash)([[:space:]]|$)'; then
    block "basher may only run read-only git status/diff commands."
  fi

  if printf '%s\n' "$uq" | grep -Eiq '(^|[[:space:]])just[[:space:]]+(fix|run|serve|server|release|deploy)([[:space:]]|$)'; then
    block "basher may not run mutating, remote lifecycle, release, or deploy just recipes."
  fi

  if printf '%s\n' "$uq" | grep -Eiq '(^|[[:space:]])(--write|format)(=|[[:space:]]|$)'; then
    block "basher may not run formatter/write commands."
  fi

  if printf '%s\n' "$uq" | grep -Eq '(^|[[:space:]])find([[:space:]]|$)' && \
      printf '%s\n' "$uq" | grep -Eq '(^|[[:space:]])-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)([[:space:]]|$)'; then
    block "basher may not run mutating or exec-style find actions."
  fi

  if printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])psql([[:space:]]|$)'; then
    if printf '%s\n' "$cmd" | grep -Eiq 'postgres(ql)?://|(^|[[:space:]])(host|hostaddr|service)='; then
      block "basher psql may not use connection URLs or libpq remote connection strings."
    fi

    if printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])(--host|-h)(=|[[:space:]])' && \
        ! printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])(--host|-h)(=|[[:space:]])['"'"'\"]?(localhost|127\.0\.0\.1|::1|/tmp|/var/run/postgresql|/opt/homebrew/var/run/postgresql)['"'"'\"]?([[:space:]]|$)'; then
      block "basher psql may connect only to local sockets or localhost."
    fi

    if printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])-h[^[:space:]]+' && \
        ! printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])-h(localhost|127\.0\.0\.1|::1|/tmp|/var/run/postgresql|/opt/homebrew/var/run/postgresql)([[:space:]]|$)'; then
      block "basher psql may connect only to local sockets or localhost."
    fi

    if printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]_./-])(prod|production|staging)([[:space:]_./-]|$)'; then
      block "basher psql may not target staging/prod-like databases or paths."
    fi

    if ! printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])(-c|--command)(=|[[:space:]])|(^|[[:space:]])(-l|--list|--version)([[:space:]]|$)'; then
      block "basher psql must be non-interactive: use -c/--command, -l/--list, or --version."
    fi

    if printf '%s\n' "$cmd" | grep -Eiq '(^|[[:space:]])(-f|--file)(=|[[:space:]]|$)|(^|[^[:alnum:]_])(insert|update|delete|merge|drop|alter|truncate|create|replace|grant|revoke|comment|copy|vacuum|analyze|reindex|cluster|refresh|listen|notify|call|do)([^[:alnum:]_]|$)|\\(copy|gexec|!|o)([[:space:]]|$)'; then
      block "basher psql may run only read-only local inspection commands."
    fi
  fi

  if printf '%s\n' "$uq" | grep -Eq '(^|[[:space:]|])sort[[:space:]][^|]*(-o|--output)'; then
    block "basher sort may not write a file with -o."
  fi

  # git log/show can write files (--output) or run external diff/textconv programs.
  if printf '%s\n' "$uq" | grep -Eiq '(^|[[:space:]])git[[:space:]]' && \
      printf '%s\n' "$uq" | grep -Eiq '(^|[[:space:]])--(output|ext-diff|textconv)(=|[[:space:]]|$)'; then
    block "basher git may not use --output, --ext-diff, or --textconv."
  fi

  # `rtk proxy X` runs X unchanged and `rtk <tool>` runs that tool with filtered output; git -C <dir> and --no-pager
  # only pick the repository and pager. Each is judged as the command it runs.
  cmd_head="$(printf '%s' "$cmd_head" | sed -E 's/^rtk[[:space:]]+(proxy[[:space:]]+)?//; s/^git[[:space:]]+((-C[[:space:]]+[^[:space:]]+|--no-pager)[[:space:]]+)+/git /')"

  case "$cmd_head" in
    git\ branch*)
      if printf '%s\n' "$cmd_head" | grep -Eq '[[:space:]](-[a-zA-Z]*[dDmMcCfu]|--(delete|move|copy|force|set-upstream-to|unset-upstream|edit-description|track))'; then
        block "basher may only list git branches."
      fi
      exit 0 ;;
    git\ log|git\ log\ *|git\ show|git\ show\ *|git\ blame\ *|git\ grep\ *|git\ shortlog*|git\ describe*|git\ name-rev\ *) exit 0 ;;
    git\ rev-parse\ *|git\ merge-base\ *|git\ cat-file\ *|git\ ls-tree\ *|git\ for-each-ref*|git\ worktree\ list*|git\ cherry\ *|git\ range-diff\ *) exit 0 ;;
    just\ --list|just\ status|just\ lint|just\ build|just\ build\ *|just\ test|just\ test\ *|just\ up|just\ up\ *|just\ down|just\ down\ *|just\ restart|just\ restart\ *) exit 0 ;;
    pnpm\ typecheck|pnpm\ typecheck\ *) exit 0 ;;
    pnpm\ exec\ biome\ check|pnpm\ exec\ biome\ check\ *) exit 0 ;;
    git\ status|git\ status\ *|git\ diff|git\ diff\ *|git\ ls-files|git\ ls-files\ *) exit 0 ;;
    cd|cd\ *|rg|rg\ *|grep|grep\ *|find|find\ *|ls|ls\ *|pwd|tail|tail\ *|head|head\ *|wc|wc\ *|lsof|lsof\ *|ps|ps\ *|pgrep|pgrep\ *) exit 0 ;;
    cat\ *|read\ *|diff\ *|cmp\ *|jq\ *|which\ *|command\ -v\ *|shasum\ *|stat\ *|du\ *|echo|echo\ *|printf\ *|date|date\ *|realpath\ *|basename\ *|dirname\ *) exit 0 ;;
    sort\ *|cut\ *|nl\ *|column\ *) exit 0 ;;
    mutagen\ sync\ list*|mutagen\ sync\ flush*) exit 0 ;;
    docker\ ps|docker\ ps\ *|docker\ logs|docker\ logs\ *|docker\ inspect|docker\ inspect\ *) exit 0 ;;
    flyway\ info|flyway\ info\ *|flyway\ validate|flyway\ validate\ *|flyway\ *\ info|flyway\ *\ info\ *|flyway\ *\ validate|flyway\ *\ validate\ *) exit 0 ;;
    psql\ --version|psql\ -l|psql\ --list|psql\ -l\ *|psql\ --list\ *|psql\ *\ -c\ *|psql\ *\ --command\ *|psql\ *\ --command=*|psql\ -c\ *|psql\ --command\ *|psql\ --command=*) exit 0 ;;
  esac

  # sed prints a line range only; its w and e commands write files and run programs.
  if printf '%s\n' "$cmd_head" | grep -Eq '^sed -n ' && \
      printf '%s\n' "$cmd" | grep -Eq "(^|&&[[:space:]]*|proxy[[:space:]]+)sed -n ['\"]?[0-9\$]+(,[0-9\$]+)?p(;[0-9\$]+(,[0-9\$]+)?p)*['\"]?[[:space:]]"; then
    exit 0
  fi

  # A Python script the agent wrote in its scratchpad, run with the system or the project's Python.
  if printf '%s\n' "$cmd_head" | grep -Eq "^(uv run( --(with|project|directory) [^[:space:]]+| --quiet| -q)* )?python3? ${scratch_re}/[^[:space:]]+\.py([[:space:]]|$)"; then
    exit 0
  fi

  # Builds, tests and data commands run on the dev box, where a mistake stays on the box. Its synced folders take no
  # git writes, and the shared stack and lake are left as other sessions use them.
  if printf '%s\n' "$cmd_head" | grep -Eq '^uv run( --project [^[:space:]]+| --quiet| -q)* dev box exec '; then
      if printf '%s\n' "$cmd" | grep -Eiq '(^|[^[:alnum:]_-])git[[:space:]]+(-C[[:space:]]+[^[:space:]]+[[:space:]]+)?(add|commit|push|pull|fetch|merge|rebase|reset|checkout|switch|restore|clean|stash|cherry-pick|am|apply|rm|mv)([[:space:]]|$)'; then
        block "box exec may not run git writes: the box's folders are synced from the Mac."
      fi
      if printf '%s\n' "$cmd" | grep -Eiq 'dev[[:space:]]+stack[[:space:]]+(down|up|restart|init)|ercot-lake[[:space:]]+pull|(^|[^[:alnum:]_-])(deploy|sudo|aws)([[:space:]]|$)'; then
        block "box exec may not restart the shared stack, pull the lake, deploy, use sudo, or call aws."
      fi
      exit 0
  fi

  block "basher command is outside the allowed diagnostic command set."
fi

# Remoter runs read-only AWS diagnostics via aws-vault with -readonly profiles only.
if [ "$mode" = "remoter" ]; then
  case "$cmd" in
    *$'\n'*) block "remoter may only run one-line commands." ;;
  esac

  if printf '%s\n' "$cmd" | grep -Eq '&&|;|\$\(|`'; then
    block "remoter may not chain commands or use substitution."
  fi
  if printf '%s\n' "$cmd" | grep -Eq '&[[:space:]]*$'; then
    block "remoter may not background commands."
  fi

  # At most one pipe, and the target must be a filter utility.
  pipe_count=$(printf '%s\n' "$cmd" | awk -F'|' '{print NF-1}')
  if [ "$pipe_count" -gt 1 ]; then
    block "remoter may use at most one pipe (to a filter utility)."
  fi
  if [ "$pipe_count" -eq 1 ]; then
    tail_cmd="$(printf '%s\n' "$cmd" | sed -E 's/^.*\|[[:space:]]*//')"
    pipe_target="$(printf '%s\n' "$tail_cmd" | awk '{print $1}')"
    case "$pipe_target" in
      grep|head|tail|wc|awk|sort|uniq|jq|cut|tr|sed) ;;
      *) block "remoter pipe target '$pipe_target' is not in {grep,head,tail,wc,awk,sort,uniq,jq,cut,tr,sed}." ;;
    esac
    head_cmd="$(printf '%s\n' "$cmd" | sed -E 's/[[:space:]]*\|[[:space:]]*[^|]+$//')"
  else
    head_cmd="$cmd"
  fi

  # Redirection only to /tmp/remoter-*.
  if printf '%s\n' "$head_cmd" | grep -Eq '>'; then
    if ! printf '%s\n' "$head_cmd" | grep -Eq '>[[:space:]]*/tmp/remoter-[^[:space:]]+'; then
      block "remoter redirection must target /tmp/remoter-* only."
    fi
  fi

  case "$head_cmd" in
    aws-vault\ exec\ *)
      profile="$(printf '%s\n' "$head_cmd" | awk '{print $3}')"
      case "$profile" in
        *-readonly) ;;
        *) block "remoter aws-vault profile must end in -readonly (got '$profile')." ;;
      esac

      if ! printf '%s\n' "$head_cmd" | grep -Eq '^aws-vault[[:space:]]+exec[[:space:]]+[^[:space:]]+[[:space:]]+--[[:space:]]+aws[[:space:]]'; then
        block "remoter must invoke aws as: aws-vault exec <profile>-readonly -- aws <subcommand>."
      fi

      after_aws="$(printf '%s\n' "$head_cmd" | sed -E 's/^aws-vault[[:space:]]+exec[[:space:]]+[^[:space:]]+[[:space:]]+--[[:space:]]+aws[[:space:]]+//')"
      service="$(printf '%s\n' "$after_aws" | awk '{print $1}')"
      verb="$(printf '%s\n' "$after_aws" | awk '{print $2}')"

      case "$service" in
        logs)
          case "$verb" in
            describe-log-groups|describe-log-streams|start-query|get-query-results|filter-log-events|get-log-events|describe-queries|describe-resource-policies|describe-subscription-filters|describe-metric-filters|test-metric-filter) ;;
            *) block "remoter aws logs verb '$verb' is not in the allowed read-only set." ;;
          esac
          ;;
        rds)
          case "$verb" in
            describe-*|download-db-log-file-portion) ;;
            *) block "remoter aws rds verb '$verb' is not allowed (use describe-* or download-db-log-file-portion)." ;;
          esac
          ;;
        s3)
          case "$verb" in
            ls) ;;
            *) block "remoter aws s3 verb '$verb' is not allowed (only ls)." ;;
          esac
          ;;
        s3api)
          case "$verb" in
            list-*|head-object|head-bucket|get-object-acl|get-bucket-*) ;;
            *) block "remoter aws s3api verb '$verb' is not allowed (read-only only)." ;;
          esac
          ;;
        sts)
          case "$verb" in
            get-caller-identity) ;;
            *) block "remoter aws sts verb '$verb' is not allowed (only get-caller-identity)." ;;
          esac
          ;;
        *)
          case "$verb" in
            describe-*|list-*|get-*) ;;
            *) block "remoter aws verb '$verb' for service '$service' is not in the read-only verb set (describe-*/list-*/get-*)." ;;
          esac
          ;;
      esac

      exit 0
      ;;
    python3\ -c\ *|python\ -c\ *)
      script_body="$(printf '%s\n' "$head_cmd" | sed -E 's/^python3?[[:space:]]+-c[[:space:]]+//')"
      if printf '%s\n' "$script_body" | grep -Eiq '(^|[^[:alnum:]_])(kubectl|subprocess|requests|urllib|socket|paramiko|fabric)([^[:alnum:]_]|$)'; then
        block "remoter python3 -c may not import subprocess/network libs or reference kubectl."
      fi
      if printf '%s\n' "$script_body" | grep -Eiq 'os\.(system|exec|popen|spawn|fork)'; then
        block "remoter python3 -c may not call os.system/exec/popen/spawn/fork."
      fi
      if ! printf '%s\n' "$script_body" | grep -Eiq '(boto3|botocore|aws_)'; then
        block "remoter python3 -c must use boto3 / botocore for AWS access."
      fi
      exit 0
      ;;
    *)
      block "remoter command must start with 'aws-vault exec <profile>-readonly -- aws ...' or 'python3 -c <boto3-script>'."
      ;;
  esac
fi

block "unknown guard mode '$mode'."
