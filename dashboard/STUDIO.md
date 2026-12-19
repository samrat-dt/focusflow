# FocusFlow workspace

Open the Mac app or use the dashboard link from npm run url. Option–Space toggles the floating composer. If that shortcut is already registered, use Control–Option–N. Return starts a task, Shift–Return adds a line and Escape dismisses the panel. Command–Enter sends a message, Command–Shift–Enter runs in the background. Save for later creates a task without starting a provider. Recent chats start collapsed. Use Command–K to jump to a task. Settings links to the advanced dashboard.

The workspace shares the renderer in prototype with the offline design preview. Only live.html loads the authenticated client. A deployment needs both the public and prototype directories. Build the Go CLI and Mac app together, then restart the local dashboard. The earlier dashboard remains at /?classic.

## What runs

Start and subsequent replies call the selected installed CLI in single-turn mode. Each call has a ten-minute timeout. The full available transcript is displayed, while the last 48,000 characters of conversation and up to 8,000 characters of task notes accompany the next request. Switching providers sends that context to the selected provider. Native terminal sessions retain their own provider state.

Background mode allows one active workflow per dashboard. Efficient skips planning. Balanced permits two sequential child tasks and Thorough permits four. Children share the working folder and provider. With Claude and no model override, simple steps use Haiku and complex steps use Sonnet. Each deliverable gets a separate verification call and at most one repair. A passing model verdict with evidence closes the task. This is a model assessment and can be wrong. The time limit is the shorter of the project limit and 30 minutes. There is no dollar cap. A stopped or interrupted workflow stays visible for manual recovery. Review existing files before retrying.

The working folder is the task directory override, then the project folder, then a new workspace under the task. Moving a task preserves an existing directory override. Attachments are saved under the FocusFlow data root and referenced by path. File access depends on agent permissions. Screenshots require macOS screen recording permission. Remove private files when no longer needed.

## Storage and checks

The dashboard stores messages and run status in dashboard/studio.sqlite under the FocusFlow data root. The CLI reads this database in read-only mode when merging transcripts. Back up the data root while idle. Prompts, task notes entered in the workspace, pins and drafts use local browser storage. Search includes Studio messages and loaded terminal conversations.

From the repository root run go test ./... and go vet ./... . From dashboard run node --test and node e2e/studio.mjs. The latter builds the CLI with a temporary data root and uses provider doubles. It does not require paid credentials.
