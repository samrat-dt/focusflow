package app

import (
	"focusflow/internal/store"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGrokRoundTrip(t *testing.T) {
	setupRoot(t)
	seedTask(t, "tri")
	_, script := stubITerm(t)
	db := openTestDB(t)
	if cmdDo([]string{"tri", "--harness", "grok"}) != 0 || !strings.Contains(script(), "grok --session-id") {
		t.Fatal(script())
	}
	task, _ := store.GetTask(db, "tri")
	id := task.SessionID.String
	if id == "" || task.Harness.String != "grok" || !strings.Contains(script(), id) {
		t.Fatal(script())
	}
	dir := filepath.Join(os.Getenv("HOME"), ".grok/sessions/test", id)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	write := func(file, content string) {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("chat_history.jsonl", `{"type":"system","content":"excluded"}
{"type":"user","synthetic_reason":"context","content":"excluded"}
{"type":"user","content":[{"type":"text","text":"hello"}]}
{"type":"assistant","content":"hi"}
{"type":"tool_result","content":"excluded"}`)
	write("updates.jsonl", `{"timestamp_us":1796586060073498,"params":{"update":{"sessionUpdate":"user_message_chunk","content":{"text":"hello"}}}}`)
	h, err := historyFor(db, task)
	if err != nil || len(h.Turns) != 2 || h.Turns[0].Text != "hello" || !strings.HasPrefix(h.Turns[0].At, "2026") || h.Turns[1].Text != "hi" {
		t.Fatalf("%+v %v", h, err)
	}
	if cmdDo([]string{"tri", "--auto"}) == 0 {
		t.Fatal("unexpected automatic launch")
	}
	if cmdDo([]string{"tri", "--harness", "claude"}) != 0 {
		t.Fatal("Claude switch")
	}
	t.Setenv("CODEX_THREAD_ID", "codex-id")
	t.Setenv("CLAUDE_CODE_SESSION_ID", "")
	if cmdDo([]string{"tri", "--here", "--force", "--harness", "codex"}) != 0 {
		t.Fatal("Codex bind")
	}
	if cmdDo([]string{"tri", "--harness", "grok"}) != 0 || !strings.Contains(script(), "grok --resume") || !strings.Contains(script(), id) || !strings.Contains(script(), "--history") {
		t.Fatal(script())
	}
	task, _ = store.GetTask(db, "tri")
	h, err = historyFor(db, task)
	if err != nil || len(h.Turns) != 2 {
		t.Fatalf("%+v %v", h, err)
	}
}
