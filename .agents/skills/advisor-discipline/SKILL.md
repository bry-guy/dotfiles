---
name: advisor-discipline
description: When and how to call the advisor (a costly stronger-model review by the `advisor` subagent, given a curated brief). Use when drafting a plan for multi-step work, facing a consequential ambiguous decision, or when a planned step fails unexpectedly.
---

# Advisor Discipline

Each advisor call starts a stronger model on a review. Treat it as expensive: a few calls per day, not per task.

**Never call the advisor when it would run on your own model.** That adds cost and no review. In Claude Code it is Fable 5.2. In pi it is Opus 5.6 on personal machines and Astra 6.2 at max on work machines. Lower models follow the rules below.

One exception, on personal machines in pi: when Opus 5.6 is used up, Gemini 4 Neon stands in, also if you run on Neon yourself. It still sees only the brief, so it can catch what you have talked yourself into. The advice then ends with a line saying so; give it less weight than Opus.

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

## Calling it

Spawn the `advisor` subagent with a brief: `Agent` in Claude Code (`~/.claude/agents/advisor.md`), `subagent` in pi (`~/.pi/agent/agents/advisor.md`). Tools that send it the whole conversation are off on purpose (Claude Code's built-in `advisor`, `rpiv-advisor` in pi), because they re-read all of it on every call. It sees only the brief, so write it to be checked, not agreed with:

1. The user's request and standing constraints, quoted verbatim.
2. The one decision you want reviewed.
3. Your plan, plus the options you rejected and why.
4. Evidence as pointers: paths, file:line, exact error text, commands run and their output.
5. What has failed so far.
6. What you are least certain of or have not verified.
7. Where to look up what the brief leaves out. In Claude Code, the session transcript path (`~/.claude/projects/<project>/<session-id>.jsonl`), so it can search it with `rg -F`. In pi, this session's id (`mem_brief` lists recent sessions), so it can use `mem_search` and `mem_show`.

Give it evidence, not your conclusions; it checks claims itself, and in Claude Code it can spawn `Explore`. To follow up on the same plan in pi, `resume` the same advisor instead of briefing a new one.

## Using the result

Put the advisor's key guidance in your next visible reply. It is review, not authority: prefer primary evidence when they conflict. If the advisor is unavailable, say so and proceed only with safe, reversible steps.
