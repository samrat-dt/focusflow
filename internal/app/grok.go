package app

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Grok stores the durable chat separately from its timestamped UI updates.
// Match visible text only. Older sessions may lack an updates journal.
func readGrok(path string) ([]chatTurn, error) {
	dir := filepath.Dir(path)
	var summary struct {
		Created string `json:"created_at"`
	}
	raw, _ := os.ReadFile(filepath.Join(dir, "summary.json"))
	_ = json.Unmarshal(raw, &summary)
	at := summary.Created
	if at == "" {
		if info, e := os.Stat(path); e == nil {
			at = info.ModTime().UTC().Format(time.RFC3339Nano)
		}
	}
	type key struct{ role, text string }
	times := map[key][]string{}
	if f, err := os.Open(filepath.Join(dir, "updates.jsonl")); err == nil {
		defer f.Close()
		s := bufio.NewScanner(f)
		s.Buffer(nil, 32<<20)
		for s.Scan() {
			var ev struct {
				US     int64 `json:"timestamp_us"`
				Params struct {
					Update struct {
						SessionUpdate string
						Content       struct{ Text string }
					}
				}
			}
			if json.Unmarshal(s.Bytes(), &ev) != nil || ev.US == 0 {
				continue
			}
			u := ev.Params.Update
			role := ""
			switch u.SessionUpdate {
			case "user_message_chunk":
				role = "user"
			case "agent_message_chunk":
				role = "assistant"
			default:
				continue
			}
			k := key{role, u.Content.Text}
			times[k] = append(times[k], time.UnixMicro(ev.US).UTC().Format(time.RFC3339Nano))
		}
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var out []chatTurn
	s := bufio.NewScanner(f)
	s.Buffer(nil, 128<<20)
	for s.Scan() {
		var r struct {
			Type      string
			Content   json.RawMessage
			Synthetic string `json:"synthetic_reason"`
		}
		if json.Unmarshal(s.Bytes(), &r) != nil || r.Synthetic != "" || (r.Type != "user" && r.Type != "assistant") {
			continue
		}
		var body string
		if json.Unmarshal(r.Content, &body) != nil {
			var blocks []contentBlock
			if json.Unmarshal(r.Content, &blocks) != nil {
				continue
			}
			var parts []string
			for _, b := range blocks {
				if b.Type == "text" || b.Type == "input_text" || b.Type == "output_text" {
					parts = append(parts, b.Text)
				}
			}
			body = strings.Join(parts, "\n")
		}
		if body == "" {
			continue
		}
		k := key{r.Type, body}
		if ts := times[k]; len(ts) > 0 {
			at = ts[0]
			times[k] = ts[1:]
		}
		out = append(out, chatTurn{at, "grok", r.Type, body})
	}
	return out, s.Err()
}
