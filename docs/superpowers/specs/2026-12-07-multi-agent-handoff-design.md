# focusflow with Claude Code, Codex and Grok: design

## Why
When one agent's usage runs out, the user wants to continue the same task in another, with nothing lost and everything in sync.

## Goals
- Start and resume any task in Claude Code, Codex or Grok.
- Switch a task between them, even when the old agent has no usage left.
- On a usage limit, notify the user: "Continue in Codex?".

## Not in this version
- Switching without the user's say-so.
- Background (`--auto`) runs, owners and the project coordinator on Codex or Grok. They stay on Claude.
- Dashboard "working/idle" detection for Codex and Grok.
- Syncing across machines (`focusflow sync` is unchanged).

## Failure even if it works
Two agents working one task at once, or a switch that silently drops recent conversation.

## Approaches
- A. Manual switch only. Smallest; the user has to notice the limit.
- **B. Manual switch plus an offer on a usage limit. Chosen.**
- C. Automatic switch. Risks two agents editing the same files after a false detection.

## How it behaves

**Switching.** `focusflow do <task> --harness claude|codex|grok` (the existing flag). No flag means the agent last used. The dashboard task view gets the same choice. `run playbook` accepts the flag too.

**Handoff.** On a switch focusflow writes `tasks/<slug>/handoff.md` from the old session's file on disk, with no model call: the recent user and agent messages (newest kept, capped at about 30k characters, tool output left out), plus `git status` and `git diff --stat` of the work_dir. The new session is told to read the brief, updates and handoff before doing anything. If the old session file cannot be read, say so and ask before continuing without it.

**One session per agent per task.** Store a session id for each agent, not one per task. Switching back resumes that agent's own session and points it at the new handoff.

**One at a time.** If the old session's terminal is still open, tell the user it is no longer the task's agent. Its focusflow hooks must say the task has moved.

**Usage limit offer.**
- Claude and Grok: a `StopFailure` hook with `rate_limit`.
- Codex: the dashboard reads `rate_limits.rate_limit_reached_type` from the session file.
- The notification names the task and offers the next agent that is installed and not itself limited (order: claude, codex, grok). It also shows on the task in the dashboard.

**Same setup in each agent.** `focusflow skill install` also installs the skill and hooks for Codex. Grok already reads Claude's skills and hooks. The skill says to ask in plain text where `AskUserQuestion` does not exist. Skip-permissions maps to each CLI's own flag.

## To verify before building on it
- Codex: no flag to choose a session id. Plan: the new session binds itself with `do <task> --here`; confirm `CODEX_THREAD_ID` is set and the sandbox can write `~/.focusflow` (`--add-dir`).
- Codex: where it reads user skills and hooks, and what `rate_limit_reached_type` holds when a limit is hit (only seen as null).
- Grok: SessionStart hook output may not reach the model, so the opening prompt must carry the context.
- Claude: that `StopFailure` fires on the 5-hour limit. Fallback: the "You've hit your ... limit" record in the session file.

## Left to the builder
Table layout and migration, handoff formatting, notification wording.
