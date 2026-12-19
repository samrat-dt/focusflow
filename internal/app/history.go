package app

import (
	"bufio"
	"database/sql"
	"encoding/json"
	"fmt"
	"focusflow/internal/store"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

type chatTurn struct {
	At    string `json:"at"`
	Agent string `json:"agent"`
	Role  string `json:"role"`
	Text  string `json:"text"`
}
type taskHistory struct {
	IncludesStudio bool       `json:"includes_studio,omitempty"`
	Turns          []chatTurn `json:"turns"`
	Warnings       []string   `json:"warnings"`
}

func initHistory(db *sql.DB) error {
	_, err := db.Exec(`CREATE TABLE IF NOT EXISTS flow_sessions(
 task TEXT NOT NULL REFERENCES tasks(slug) ON DELETE CASCADE ON UPDATE CASCADE,
 agent TEXT NOT NULL, sid TEXT NOT NULL, cwd TEXT NOT NULL,
 snapshot TEXT NOT NULL DEFAULT '[]', PRIMARY KEY(task,sid))`)
	return err
}

func agentOf(t *store.Task) string {
	if t.Harness.String == "grok" {
		return "grok"
	}
	if t.Harness.String == "codex" {
		return "codex"
	}
	return "claude"
}
func codexHome() string {
	if dir := os.Getenv("CODEX_HOME"); dir != "" {
		return dir
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".codex")
}

var safeSession = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

// Codex allocates its own thread ID. Match our unique first prompt, never
// "the latest thread" (another task may start in the same directory).
func resolveLaunch(db *sql.DB, t *store.Task) error {
	sid := t.SessionID.String
	if !strings.HasPrefix(sid, "pending-") {
		return nil
	}
	marker := "[FocusFlow " + sid + "]"
	id := indexedThread(marker)
	if id == "" {
		// Older Codex builds and interrupted index updates may leave only a rollout.
		files, _ := filepath.Glob(filepath.Join(codexHome(), "sessions", "*", "*", "*", "rollout-*.jsonl"))
		started, _ := time.Parse(time.RFC3339Nano, t.SessionStarted.String)
		for i := len(files) - 1; i >= 0; i-- {
			info, e := os.Stat(files[i])
			if e != nil || info.ModTime().Before(started.Add(-time.Minute)) {
				continue
			}
			name := strings.TrimSuffix(filepath.Base(files[i]), ".jsonl")
			if len(name) < 36 {
				continue
			}
			messages, _ := readChat(files[i], "codex")
			for _, m := range messages {
				if m.Role != "user" {
					continue
				}
				if strings.HasPrefix(m.Text, marker) {
					id = name[len(name)-36:]
				}
				break
			}
			if id != "" {
				break
			}
		}
	}
	if id == "" {
		return nil
	}
	if !safeSession.MatchString(id) {
		return fmt.Errorf("invalid Codex thread id")
	}
	if _, err := db.Exec("UPDATE tasks SET session_id=? WHERE slug=? AND session_id=?", id, t.Slug, sid); err != nil {
		return err
	}
	t.SessionID.String = id
	return nil
}

func chatFile(agent, id, cwd string) (string, error) {
	if !safeSession.MatchString(id) {
		return "", fmt.Errorf("invalid session ID")
	}
	if agent == "grok" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		paths, err := filepath.Glob(filepath.Join(home, ".grok", "sessions", "*", id, "chat_history.jsonl"))
		if err != nil {
			return "", err
		}
		if len(paths) != 1 {
			return "", os.ErrNotExist
		}
		return paths[0], nil
	}
	if agent == "claude" {
		path, err := sessionJSONLPath(&store.Task{WorkDir: cwd, SessionID: sql.NullString{String: id, Valid: true}})
		if err == nil {
			return path, nil
		}
		home, _ := os.UserHomeDir()
		matches, _ := filepath.Glob(filepath.Join(home, ".claude", "projects", "*", id+".jsonl"))
		if len(matches) == 1 {
			return matches[0], nil
		}
		return "", os.ErrNotExist
	}
	for _, pattern := range []string{"sessions/*/*/*/rollout-*-", "archived_sessions/rollout-*-"} {
		files, _ := filepath.Glob(filepath.Join(codexHome(), pattern+id+".jsonl"))
		if len(files) == 1 {
			return files[0], nil
		}
	}
	return "", os.ErrNotExist
}

func readChat(path, agent string) ([]chatTurn, error) {
	if agent == "grok" {
		return readGrok(path)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var turns, events []chatTurn
	s := bufio.NewScanner(f)
	s.Buffer(nil, 128<<20)
	for s.Scan() {
		var r struct {
			Timestamp string
			Type      string
			IsMeta    bool
			Message   jsonlMessage
			Payload   struct {
				Type, Message, Role string
				Content             []contentBlock
			}
		}
		if json.Unmarshal(s.Bytes(), &r) != nil || r.IsMeta {
			continue
		}
		var role, body string
		if agent == "codex" {
			if r.Type == "event_msg" {
				switch r.Payload.Type {
				case "user_message":
					role = "user"
				case "agent_message":
					role = "assistant"
				default:
					continue
				}
				events = append(events, chatTurn{r.Timestamp, agent, role, r.Payload.Message})
				continue
			}
			if r.Type != "response_item" || r.Payload.Type != "message" {
				continue
			}
			role = r.Payload.Role
			if role != "user" && role != "assistant" {
				continue
			}
			var parts []string
			for _, b := range r.Payload.Content {
				if b.Type == "input_text" || b.Type == "output_text" {
					parts = append(parts, b.Text)
				}
			}
			body = strings.Join(parts, "\n")
			if role == "user" && (strings.HasPrefix(body, "<environment_context>") || strings.HasPrefix(body, "# AGENTS.md instructions for ") || strings.HasPrefix(body, "<turn_aborted>")) {
				continue
			}
		} else {
			if r.Type != "user" && r.Type != "assistant" {
				continue
			}
			role = r.Type
			if json.Unmarshal(r.Message.Content, &body) != nil {
				var blocks []contentBlock
				if json.Unmarshal(r.Message.Content, &blocks) != nil {
					continue
				}
				var parts []string
				for _, b := range blocks {
					if b.Type == "text" {
						parts = append(parts, b.Text)
					}
				}
				body = strings.Join(parts, "\n")
			}
		}
		if body != "" {
			turns = append(turns, chatTurn{r.Timestamp, agent, role, body})
		}
	}
	if len(turns) == 0 {
		turns = events
	}
	return turns, s.Err()
}

func historyFor(db *sql.DB, t *store.Task) (taskHistory, error) {
	var h taskHistory
	if err := initHistory(db); err != nil {
		return h, err
	}
	if err := resolveLaunch(db, t); err != nil {
		h.Warnings = append(h.Warnings, err.Error())
	}
	if id := t.SessionID.String; strings.HasPrefix(id, "pending-") {
		h.Warnings = append(h.Warnings, "Waiting for Codex to save the new thread.")
	} else if id != "" {
		if _, err := db.Exec("INSERT OR IGNORE INTO flow_sessions(task,agent,sid,cwd) VALUES(?,?,?,?)", t.Slug, agentOf(t), id, t.WorkDir); err != nil {
			return h, err
		}
	}
	rows, err := db.Query("SELECT agent,sid,cwd,snapshot FROM flow_sessions WHERE task=? ORDER BY rowid", t.Slug)
	if err != nil {
		return h, err
	}
	defer rows.Close()
	updates := map[string]string{}
	for rows.Next() {
		var agent, id, cwd, snapshot string
		if err := rows.Scan(&agent, &id, &cwd, &snapshot); err != nil {
			return h, err
		}
		var saved []chatTurn
		if err := json.Unmarshal([]byte(snapshot), &saved); err != nil {
			return h, err
		}
		path, e := chatFile(agent, id, cwd)
		var current []chatTurn
		if e == nil {
			current, e = readChat(path, agent)
		}
		if e != nil {
			if agent == "claude" && len(saved) == 0 {
				current = recoveredInputs(id)
			}
			note := "Showing saved messages only."
			if len(saved)+len(current) == 0 {
				note = "No messages could be recovered."
			} else {
				replies := false
				for _, m := range saved {
					if m.Role == "assistant" {
						replies = true
						break
					}
				}
				if !replies {
					note = "Only user inputs were recovered. Replies are unavailable."
				}
			}
			h.Warnings = append(h.Warnings, agent+" log unavailable. "+note)
		}
		// Preserve previously captured turns even after native log rotation.
		// The Grok updates journal can arrive later than the matching chat row.
		// Keep the first timestamp for an unchanged prefix to avoid double imports.
		if agent == "grok" {
			for i := 0; i < len(saved) && i < len(current); i++ {
				if saved[i].Role != current[i].Role || saved[i].Text != current[i].Text {
					break
				}
				current[i].At = saved[i].At
			}
		}
		seen := map[chatTurn]int{}
		for _, m := range saved {
			seen[m]++
		}
		changed := false
		for _, m := range current {
			if seen[m] > 0 {
				seen[m]--
				continue
			}
			saved = append(saved, m)
			changed = true
		}
		if changed {
			b, _ := json.Marshal(saved)
			updates[id] = string(b)
		}
		h.Turns = append(h.Turns, saved...)
	}
	if err := rows.Err(); err != nil {
		return h, err
	}
	for id, s := range updates {
		if _, err := db.Exec("UPDATE flow_sessions SET snapshot=? WHERE task=? AND sid=? AND length(snapshot)<length(?)", s, t.Slug, id, s); err != nil {
			return h, err
		}
	}
	if err := appendStudio(&h, t.Slug); err != nil {
		h.Warnings = append(h.Warnings, "Workspace history unavailable: "+err.Error())
	}
	sort.SliceStable(h.Turns, func(i, j int) bool {
		a, _ := time.Parse(time.RFC3339Nano, h.Turns[i].At)
		b, _ := time.Parse(time.RFC3339Nano, h.Turns[j].At)
		return a.Before(b)
	})
	return h, nil
}

// Claude retains an input journal separately from project transcripts.
// Only use it for an exact session match when the full conversation is gone.
func recoveredInputs(id string) []chatTurn {
	home, _ := os.UserHomeDir()
	f, err := os.Open(filepath.Join(home, ".claude", "history.jsonl"))
	if err != nil {
		return nil
	}
	defer f.Close()
	var out []chatTurn
	s := bufio.NewScanner(f)
	s.Buffer(nil, 32<<20)
	for s.Scan() {
		var r struct {
			SessionID, Display string
			Timestamp          int64
		}
		if json.Unmarshal(s.Bytes(), &r) == nil && r.SessionID == id && r.Display != "" {
			out = append(out, chatTurn{time.UnixMilli(r.Timestamp).UTC().Format(time.RFC3339Nano), "claude", "user", r.Display})
		}
	}
	return out
}

func indexedThread(marker string) string {
	path := filepath.Join(codexHome(), "state_5.sqlite")
	if _, err := os.Stat(path); err != nil {
		return ""
	}
	cx, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		return ""
	}
	defer cx.Close()
	var id string
	if err = cx.QueryRow("SELECT id FROM threads WHERE first_user_message LIKE ? ORDER BY created_at LIMIT 1", marker+"%").Scan(&id); err != nil {
		return ""
	}
	return id
}

// The dashboard owns this database. Reading in mode=ro leaves CLI-only installations untouched.
func appendStudio(h *taskHistory, slug string) error {
	root, err := dataRoot()
	if err != nil {
		return err
	}
	file, err := filepath.Abs(filepath.Join(root, "dashboard", "studio.sqlite"))
	if err != nil {
		return err
	}
	if _, err = os.Stat(file); os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	dsn := url.URL{Scheme: "file", Path: file, RawQuery: "mode=ro&_pragma=busy_timeout(3000)"}
	db, err := sql.Open("sqlite", dsn.String())
	if err != nil {
		return err
	}
	defer db.Close()
	rows, err := db.Query("SELECT at,agent,role,text FROM turns WHERE slug=? ORDER BY id", slug)
	if err != nil {
		return err
	}
	defer rows.Close()
	var turns []chatTurn
	for rows.Next() {
		var ms int64
		var m chatTurn
		if err := rows.Scan(&ms, &m.Agent, &m.Role, &m.Text); err != nil {
			return err
		}
		m.At = time.UnixMilli(ms).UTC().Format(time.RFC3339Nano)
		turns = append(turns, m)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	h.IncludesStudio = true
	h.Turns = append(h.Turns, turns...)
	return nil
}
