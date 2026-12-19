# Contributing

## Report a bug

[Open an issue](https://github.com/samrat-dt/focusflow/issues/new) with what you did, what you expected and what
happened. Include the output of `focusflow version` and `focusflow doctor`. Remove anything private first: task names,
paths and transcripts can all give things away.

## Make a change

You need macOS, Go 1.25 or newer and Node.js 24 or newer.

```sh
git clone https://github.com/samrat-dt/focusflow.git
cd focusflow
make build      # builds ./focusflow without installing it
make check      # formatting, vet, staticcheck, Go tests with the race detector, workspace tests
```

To try your build without touching your own tasks, give it a separate home folder:

```sh
export HOME="$(mktemp -d)"
export FOCUSFLOW_ROOT="$HOME/.focusflow"
./focusflow init
```

Before you open a pull request:

- Run `make check`. CI runs the same checks and also requires 72% test coverage.
- Add a test for any behavior you change. Tests use a temporary folder and never open a real terminal or agent.
- If you change how agents should use FocusFlow, update `internal/app/skill/SKILL.md` too.
- Keep it dependency-light: no CGO, and no npm packages in the workspace.

[CLAUDE.md](CLAUDE.md) describes the code layout and conventions.
