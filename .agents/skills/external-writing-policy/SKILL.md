---
name: external-writing-policy
description: Apply before any write action in GitHub, Linear, Slack, Notion, or another external service (e.g. `gh pr create --body`, `gh pr edit --body`). Never author or publish external prose for the user, except bodies of Bryan's own PRs, which agents write and keep current without asking, and PRs on bry-guy's personal repositories.
---

# No External Prose

This is a standing user preference.

Never compose, edit, populate, or publish user-facing prose in an external
service. This includes comments, replies, reviews, messages, issue
descriptions, and PR bodies except as [Bryan's PR bodies](#bryans-pr-bodies)
allows. Do not create drafts inside the service, use templates or `--fill`, or
derive prose from commits.

**Once a body or comment field is non-empty — whether the user wrote it,
someone else wrote it, or it was left over from an earlier mistake — it is
not touched without approval.** No editing, no clearing, no overwriting, no
"fixing" it to be empty in order to comply with this policy after the
fact. Discovering unauthorized prose already sitting in a field (including
prose this agent previously wrote there, or a footer a tool added) is not
license to modify that field — surface it to the user and let them act on it,
or ask for approval. A body of Bryan's own PR is the exception: see below.

## Bryan's PR bodies

PR bodies are the one kind of external prose an agent may write on a work
repository. Bryan has pre-approved every body of his own PRs (PRs he authored,
or that an agent opened for him): write them without asking.

- **Keep each body current with its PR.** Whenever a push changes what a PR
  does, how it was verified, or what it measured, rewrite the body (and the
  title, if it no longer fits) in the same step as the push. A body that
  describes an older version of the branch is a bug.
- Write it with the `pr-body` skill. On work machines an AI attribution line is
  welcome; on personal machines, add none.
- Tell Bryan what changed in each body, in a line or two, after writing it.
- When a claim or wording is uncertain, consult the advisor rather than asking
  Bryan.
- Never replace a body a person other than Bryan wrote: point it out instead.

## Exception: personal PRs

On a personal machine (`~/.config/dotfiles/identity-profile` is not `work`),
acting as GitHub user `bry-guy` on a repository owned by `bry-guy`, you may
write a pull request's title and body: create it with a body, and edit the
body of a PR you opened. Keep it short and factual: what changed and why,
how it was tested. This covers PR titles and bodies only; comments, reviews,
replies, issues, and every other service keep the rules below. Never edit a
body someone else wrote.

**Drafts in the conversation are allowed.** When the user asks, write the
message/comment/description text in the chat (or a local file) for them to
copy and post themselves. What stays forbidden is writing that prose into the
external service — sending, posting, filling a body field, or creating a
draft inside Slack/GitHub/Linear/Notion.

Allowed: read and summarize existing external content; write a PR title; and
create a draft PR with no authored description/body. If a client requires a
body solely to suppress an editor or template, use an explicitly empty value
only, and only at creation time before any content exists. Otherwise stop
and ask the user to do that step.

## PR titles

Use a conventional-commit-style action and a short title of five to ten words:

```text
$action: $ticket | $short_title
```

Use a lowercase action such as `fix`, `feat`, `refactor`, `test`, `docs`, or
`chore`; a more precise domain action such as `schema` is also valid. Use the
Linear ticket clearly associated with the work, preserving its canonical key.
Do not guess or invent a ticket.

If no Linear ticket is obviously associated, explicitly complain to the user
that the work lacks one (except for personal PRs, which have none), then omit
both the ticket and separator:

```text
$action: $short_title
```

This applies to external-service prose, not source-code comments.

## Screenshots are not prose

Adding image-only content to a PR body is allowed and is not covered by the
"never touched again" rule above — it applies whether the body is currently
empty or already holds a description. Embed each screenshot as bare
markdown image syntax (`![](url)`), nothing else: no caption, no alt text,
no heading, no surrounding sentence, no commentary on what the image shows.
The moment any authored word goes into that body alongside or instead of an
image, the ordinary no-prose rule applies in full.

## Resolving threads is not prose

Resolving a review thread (e.g. `resolveReviewThread`) is a state change, not
authored text — this policy's "never author prose" rule doesn't block it on
its own. It's still a mutation with its own authorization rule, defined in
`pr-review`: resolve a non-Bryan thread only by explicit, current-turn
instruction from Bryan (or a standing durable preference), never by inferring
from code state alone. Resolving still must never come with a reply.
