# FocusFlow

**Your agents never start from zero.** FocusFlow is a local task manager for people who work with AI coding agents. It
keeps the brief, the notes and the conversation for every task, and hands them to Claude Code, Codex or Grok each time
you sit down to work.

[![CI](https://github.com/samrat-dt/focusflow/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/samrat-dt/focusflow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-0d0d0f)](LICENSE)
![Platform: macOS](https://img.shields.io/badge/platform-macOS-0d0d0f)

https://github.com/user-attachments/assets/7aa397b3-85a6-4559-8bf2-e7321390edb1

[Install](#install) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Reference](#reference) · [Contributing](CONTRIBUTING.md)

## Why

A new agent session knows nothing about last night's work, your repo's conventions, or what "done" means. So you
explain it again, every time, to every agent.

FocusFlow keeps that context in one place and loads it for you.

- **One brief per task.** What, why, where, and what done looks like.
- **Sessions you can return to.** `focusflow do <task>` reopens the same conversation in the same folder.
- **Three agents, one history.** Start with Claude Code, get a second opinion from Codex, finish with Grok.
- **Decisions stick.** Say it once. FocusFlow remembers it for the task, the project, or everywhere.
- **Your data stays in files you own.** SQLite and markdown under `~/.focusflow`. No FocusFlow account, no FocusFlow server.

## The workspace

Type a task, pick an agent and a project, and start. Or send it to the background and carry on.

![The workspace: a new task box with the agent and project chosen](docs/media/workspace.png)

**Switch agents without starting over.** The next agent gets the conversation, the brief and your notes.

![A task begun with Claude Code and continued with Codex, with its brief and notes alongside](docs/media/handoff.png)

**Delegate to a team.** In Team mode, a lead agent splits the task into steps and FocusFlow gives each one to an
installed agent, based on how its earlier work checked out. A different agent verifies each piece when one is available.

![A finished team task, showing the steps, the agents chosen and the final check](docs/media/team.png)

**See all of it in one list.** Every task, whichever agent has it.

![The task list, with projects, agents and status](docs/media/tasks.png)

<sub>Screens show demo data.</sub>

## Install

You need:

- macOS
- At least one of [Claude Code](https://claude.com/claude-code), Codex or Grok, installed and signed in
- [Go](https://go.dev/dl/) 1.25 or newer, to build
- [Node.js](https://nodejs.org) 24 or newer, for the workspace
- iTerm2, or set `FOCUSFLOW_TERM=Terminal.app`

```sh
git clone https://github.com/samrat-dt/focusflow.git
cd focusflow
make install        # builds, installs to ~/.local/bin, adds the agent skill and hooks
focusflow init      # creates ~/.focusflow
```

Then set up the workspace:

```sh
make dashboard              # runs the local server at login
focusflow dashboard open    # opens the workspace in your browser
make app                    # optional: builds ~/Applications/Focusflow.app
```

## Quick start

```sh
focusflow add project "My App" --work-dir ~/code/my-app --slug my-app
focusflow add task "Add auth" --project my-app --slug auth

focusflow do auth                       # opens Claude Code on the task (the default)
focusflow do auth --harness codex       # hands the same task to Codex
focusflow do auth                       # resumes whichever agent you used last

focusflow review auth                   # ready for your approval
focusflow done auth
```

Or talk to your agent. The bundled skill runs the commands for you.

| Say | What happens |
|---|---|
| "what should I work on" | Shows your tasks in order of priority |
| "add a task" | Interviews you, then saves a brief |
| "resume auth" | Opens that task's session |
| "save a note" | Logs progress under the task |
| "mark done" | Closes the task |

## How it works

1. **You create a task.** FocusFlow writes a markdown brief and ties the task to a folder.
2. **You open it.** `focusflow do` starts the agent in a terminal tab and records its session, so the next `do` resumes
   that conversation.
3. **Hooks load the context.** At the start of a session, the agent is told to read the brief and notes, and is given
   the decisions you have already made.
4. **You switch when you want to.** A new agent reads the shared conversation first. Each agent also keeps its own
   native history.
5. **You approve.** Tasks move through `backlog → next → in-progress ⇄ paused → review → done`.

### What to know before you rely on it

- FocusFlow stores its data on your Mac. The agents are separate products: whatever you share with one goes to its provider.
- Team mode shares the task's context and folder with every agent it uses, and can use paid quota on each. There is no spending cap.
- `focusflow do <task> --auto` runs Claude in the background with permission prompts turned off. Use it on work you can review or undo.
- One agent checking another is a model's judgment, and it can be wrong. Read the result before you ship it.
- Avoid having two agents edit the same files at once.
- Backups contain your conversations. Treat them as private.

## Reference

### Everyday commands

```sh
focusflow list tasks --status in-progress
focusflow show task auth
focusflow search "rate limit"
focusflow remember "Postgres, not Redis" --project my-app
focusflow transcript auth --history     # the shared conversation, all agents
focusflow stats --since 30d
```

### Looking after your data

```sh
focusflow doctor [--fix]                # checks hooks, skill, database and backups
focusflow backup                        # full snapshot, keeps the latest 10
focusflow restore <archive> --force
```

`focusflow --help` lists everything else, including playbooks, messaging and scheduled agents.

### Where things live

```
~/.focusflow/
  focusflow.db                 projects, tasks, sessions, memory
  projects/<slug>/             project briefs and notes
  tasks/<slug>/brief.md        what the task is
  tasks/<slug>/updates/        progress notes
  kb/                          what your agents should know about you and your work
  dashboard/                   workspace state
```

### Settings

| Variable | Purpose |
|---|---|
| `FOCUSFLOW_ROOT` | Data folder. Default: `~/.focusflow` |
| `FOCUSFLOW_TERM` | `iTerm2` (default) or `Terminal.app` |
| `FOCUSFLOW_STALE_DAYS` | Days before a task is marked stale. Default: 3 |

### More documentation

- [Workspace guide](dashboard/STUDIO.md): shortcuts, background runs, delegation
- [Workspace server](dashboard/README.md): setup and troubleshooting
- [Code conventions](CLAUDE.md): project structure and house rules

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
