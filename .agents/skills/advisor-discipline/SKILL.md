---
name: advisor-discipline
description: When and how to call the advisor (a costly stronger-model review; in Claude Code, the `advisor` subagent given a curated brief). Use when drafting a plan for multi-step work, facing a consequential ambiguous decision, or when a planned step fails unexpectedly.
---

# Advisor Discipline

Each advisor call starts a stronger model on a review. Treat it as expensive: a few calls per day, not per task.

**If you are Fable 5.2, never call the advisor.** It is your own model, so a call adds cost and no review. Lower models follow the rules below.

## Call it

- **Plans:** once, after drafting the plan for non-trivial multi-step work and before executing it.
- **Decisions:** once, before answering, when a choice is both consequential (architecture, data, security, money, hard to reverse) and genuinely ambiguous.
- **Failures:** only when the fix would change scope or approach, bypass a safeguard, or be destructive; or after two distinct fix attempts failed.
- **Irreversible steps:** before a destructive or irreversible action not already covered by a reviewed plan.

## Don't call it

- For routine, mechanical, or clearly specified work.
- To confirm a task is done, or to re-review a settled plan.
- For preference questions you can answer with stated tradeoffs, factual lookups, or choices forced by user constraints or tool output.
- For obvious failures (typo, wrong path, missing flag): fix them and continue.
- From subagents: they return uncertainty to the parent instead.

## Failure rules (always, advisor or not)

- An unexpected failure is a decision point, not permission to improvise. Diagnose read-only first.
- Never repeat an unchanged failed action.
- Don't silently change scope, bypass safeguards, or clean up destructively.
- Ask the user about credentials, security, data loss, or semantic merge conflicts.

## Calling it in Claude Code

The built-in `advisor` tool is off because it re-reads the whole conversation on every call. Instead, spawn the `advisor` subagent (Fable, defined in `~/.claude/agents/advisor.md`) with a brief. It sees only the brief, so write it to be checked, not agreed with:

1. The user's request and standing constraints, quoted verbatim.
2. The one decision you want reviewed.
3. Your plan, plus the options you rejected and why.
4. Evidence as pointers: paths, file:line, exact error text, commands run and their output.
5. What has failed so far.
6. What you are least certain of or have not verified.
7. The session transcript path (`~/.claude/projects/<project>/<session-id>.jsonl`), so it can search it with `rg -F`.

Give it evidence, not your conclusions; it checks claims itself and can spawn `Explore`.

## Using the result

Put the advisor's key guidance in your next visible reply. It is review, not authority: prefer primary evidence when they conflict. If the advisor is unavailable, say so and proceed only with safe, reversible steps.
