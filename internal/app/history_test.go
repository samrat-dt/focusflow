package app

import (
	"database/sql"
	"focusflow/internal/store"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestSharedChat(t *testing.T) {
	setupRoot(t)
	seedTask(t, "both")
	_, script := stubITerm(t)
	db := openTestDB(t)
	cx := t.TempDir()
	t.Setenv("CODEX_HOME", cx)
	if cmdDo([]string{"both", "--harness", "codex"}) != 0 {
		t.Fatal("launch")
	}
	task, _ := store.GetTask(db, "both")
	marker := task.SessionID.String
	if !strings.Contains(script(), marker) || !strings.HasPrefix(marker, "pending-") {
		t.Fatal(script())
	}
	index, e := sql.Open("sqlite", filepath.Join(cx, "state_5.sqlite"))
	if e != nil {
		t.Fatal(e)
	}
	defer index.Close()
	if _, e = index.Exec("CREATE TABLE threads(id TEXT,first_user_message TEXT,created_at INTEGER); INSERT INTO threads VALUES('wrong','other task',2),('correct','[FocusFlow " + marker + "] start',1)"); e != nil {
		t.Fatal(e)
	}
	save := func(path, body string) {
		t.Helper()
		if e := os.MkdirAll(filepath.Dir(path), 0700); e != nil {
			t.Fatal(e)
		}
		if e := os.WriteFile(path, []byte(body), 0600); e != nil {
			t.Fatal(e)
		}
	}
	path := filepath.Join(cx, "sessions/2026/12/19/rollout-2026-correct.jsonl")
	save(path, `{"timestamp":"2026-12-19T01:00:00Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"request"}]}}
{"timestamp":"2026-12-19T01:01:00Z","type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"answer"}]}}
{"type":"response_item","payload":{"type":"message","role":"developer","content":[{"type":"input_text","text":"exclude"}]}}`)
	h, e := historyFor(db, task)
	if e != nil || len(h.Turns) != 2 || task.SessionID.String != "correct" {
		t.Fatalf("%+v %v", h, e)
	}
	if cmdDo([]string{"both", "--harness", "claude"}) != 0 {
		t.Fatal("handoff")
	}
	task, _ = store.GetTask(db, "both")
	save(filepath.Join(os.Getenv("HOME"), ".claude/projects", EncodeCwdForClaude(task.WorkDir), task.SessionID.String+".jsonl"), `{"timestamp":"2026-12-19T01:02:00Z","type":"assistant","message":{"content":[{"type":"text","text":"continued"},{"type":"thinking","thinking":"exclude"}]}}`)
	if e = os.Remove(path); e != nil {
		t.Fatal(e)
	}
	h, e = historyFor(db, task)
	if e != nil || len(h.Turns) != 3 || h.Turns[2].Text != "continued" || len(h.Warnings) != 1 {
		t.Fatalf("%+v %v", h, e)
	}
}

func TestCodexQueue(t *testing.T) {
	setupRoot(t)
	seedTask(t, "queue-test")
	t.Setenv("CODEX_THREAD_ID", "cx-test")
	t.Setenv("CLAUDE_CODE_SESSION_ID", "")
	if cmdDo([]string{"queue-test", "--here"}) != 0 {
		t.Fatal("bind")
	}
	old := execCommand
	defer func() { execCommand = old }()
	var invoked bool
	execCommand = func(name string, args ...string) *exec.Cmd {
		invoked = true
		if name != "codex" || len(args) < 5 || strings.Join(args[:5], " ") != "queue --thread cx-test --message hello" {
			t.Fatalf("%s %v", name, args)
		}
		return exec.Command("true")
	}
	if cmdDo([]string{"queue-test", "--queue", "--with", "hello"}) != 0 || !invoked {
		t.Fatal("queue")
	}
}

func TestJournalRecoveryOnlyMatchingSession(t *testing.T) {
	setupRoot(t)
	path := filepath.Join(os.Getenv("HOME"), ".claude", "history.jsonl")
	if err := os.WriteFile(path, []byte(`{"sessionId":"other","display":"unrelated","timestamp":1000}
{"sessionId":"match","display":"mine","timestamp":2000}`), 0600); err != nil {
		t.Fatal(err)
	}
	got := recoveredInputs("match")
	if len(got) != 1 || got[0].Text != "mine" || got[0].Role != "user" {
		t.Fatal(got)
	}
}

func TestStudioHistory(t *testing.T) {
	root := t.TempDir()
	t.Setenv("FOCUSFLOW_ROOT", root)
	h := taskHistory{}
	if err := appendStudio(&h, "one"); err != nil || h.IncludesStudio {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, "dashboard"), 0700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", filepath.Join(root, "dashboard", "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = db.Exec("CREATE TABLE turns(id INTEGER PRIMARY KEY,at INTEGER,slug TEXT,agent TEXT,role TEXT,text TEXT); INSERT INTO turns VALUES(1,1000,'one','grok','assistant','saved'),(2,1000,'other','codex','user','private')"); err != nil {
		t.Fatal(err)
	}
	if err := appendStudio(&h, "one"); err != nil || !h.IncludesStudio || len(h.Turns) != 1 || h.Turns[0].Text != "saved" {
		t.Fatal(err, h)
	}
}
