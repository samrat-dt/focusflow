# FocusFlow

**A task manager for people who work with AI agents.** FocusFlow tracks your projects and tasks, and gives
Claude Code, Codex and Grok the context they need, every session, so you stop re-explaining yourself.

```sh
focusflow add task "Add auth" --project my-app --slug auth
focusflow do auth --harness claude      # opens a session with the brief, notes and knowledge base loaded
focusflow do auth --harness codex       # switch agents; they read the same shared conversation
focusflow do auth                       # resume whichever agent you used last
```

## Why

Every new agent session starts as a stranger: no memory of last night's work, your repo's conventions, or what
"done" means. FocusFlow keeps that context in one place and injects it automatically.

- **One brief per task.** What, why, where and done-when, captured by a short interview.
- **Sessions persist.** `focusflow do <task>` resumes the same conversation, in the same directory.
- **Three agents, one history.** Claude Code, Codex and Grok share a task's conversation.
- **Context compounds.** Append-only progress notes and a five-file knowledge base grow with you.
- **Everything is local.** SQLite plus markdown under `~/.focusflow`. Nothing leaves your machine.

## Features

| | |
|---|---|
| **CLI** | Projects, tasks, playbooks, stages (`backlog → next → in-progress ⇄ paused → review → done`) |
| **Dashboard** | A local web app for the board, task pages, inbox, memory and background runs. See [dashboard/](dashboard/README.md) |
| **Agent skill** | Say "what should I work on" or "add a task" and the skill runs the right command |
| **Hooks** | SessionStart, UserPromptSubmit and Stop hooks re-inject the task brief on every turn |
| **Background runs** | `focusflow do <task> --auto` resumes a Claude session headlessly |
| **Operations** | `doctor`, `backup`, `restore`, `stats`, schema-versioned SQLite in WAL mode |

## Install

Requires macOS and at least one of [Claude Code](https://claude.ai/claude-code), Codex or Grok. iTerm2 is used for
new terminal tabs. The dashboard needs Node 24+. Go is needed to build.

```sh
git clone https://github.com/samrat-dt/focusflow.git
cd focusflow
make install        # builds, installs to ~/.local/bin, installs the skill and hooks
focusflow init      # creates ~/.focusflow
```

Then open an agent and say **"let's get to work"**. Optionally run `make dashboard` to install the dashboard login item.

Local builds are tagged `dev` and skip the auto-upgrade check. `make check` runs formatting, vet, staticcheck, race
tests and the dashboard tests.

## Everyday use

Talk to your agent, or use the CLI directly.

```sh
focusflow add project "My App" --work-dir ~/code/my-app
focusflow list tasks --status in-progress
focusflow show task auth
focusflow review auth        # ready for approval
focusflow done auth
```

| Say | Result |
|---|---|
| "what should I work on" | Shows your ranked task list |
| "add a task" | Interviews you and saves a brief |
| "resume auth" | Opens the task's session |
| "save a note" | Logs progress under the task |
| "mark done" | Closes the task |

## Working across agents

```sh
focusflow transcript auth --history     # the shared conversation from all three agents
```

- Switching agents asks the new one to read the shared conversation first. Each terminal keeps its own native history.
- Avoid editing the same files from two active sessions.
- Codex assigns its thread ID on its first turn. Wait for that turn to save before switching.
- Dashboard messages go to Codex through `codex queue`, and to Grok through the FocusFlow inbox.
- Background `--auto` runs are Claude only.
- Backups contain chat text and may include sensitive content. Tool output, hidden reasoning and attachments are not shared.

## Where things live

```
~/.focusflow/                  (or $FOCUSFLOW_ROOT)
  focusflow.db                 SQLite database
  kb/                          knowledge base, five markdown files
  projects/<slug>/             project briefs and updates
  tasks/<slug>/brief.md        task brief
  tasks/<slug>/updates/        append-only progress notes
  dashboard/                   dashboard state and event log
```

Everything is private to your user (0700/0600).

## Configuration

| Variable | Purpose |
|---|---|
| `FOCUSFLOW_ROOT` | Data directory (default `~/.focusflow`) |
| `FOCUSFLOW_TASK`, `FOCUSFLOW_PROJECT` | Set by `focusflow do`: the current task and project |
| `FOCUSFLOW_STALE_DAYS` | Days before a task counts as stale (default 3) |
| `FOCUSFLOW_TERM` | `iTerm2` (default) or `Terminal.app` |

## Operations

```sh
focusflow doctor [--fix]          # hooks, skill, binary drift, DB integrity, dead work dirs, backups
focusflow backup [--out <dir>]    # consistent snapshot (keeps 10)
focusflow restore <archive> --force
focusflow stats [--since 30d]
focusflow project message <slug> "…" [--fanout]   # message a project's coordinator session
focusflow --help                  # everything else
```

## How sessions work

`focusflow do <task>` pre-allocates a session UUID, stores it on the task, and opens a terminal tab running the agent
with `FOCUSFLOW_TASK` set. The next `do` resumes that same session. The SessionStart hook re-injects the brief, recent
updates and repo conventions on every resume. A database newer than the binary is refused rather than opened.

## License

MIT. See [LICENSE](LICENSE).
