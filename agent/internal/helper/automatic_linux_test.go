package helper

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"testing"
)

func TestBundledCatalog(t *testing.T) {
	var pins struct {
		Workers map[string]string `json:"workers"`
	}
	if err := json.Unmarshal(bundledCatalog, &pins); err != nil {
		t.Fatal(err)
	}
	for _, id := range official {
		if catalogCommit(bundledCatalog, id, pins.Workers[id]) == "" {
			t.Fatal(id)
		}
	}
}

func TestAutomaticWorkerVerification(t *testing.T) {
	const script = "echo hello"
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(script)))
	commit := strings.Repeat("b", 40)
	manifest := fmt.Sprintf(`{"abi":1,"commit":"%s","workers":{"sirena":"%s"}}`, commit, digest)
	tests := []struct {
		name, id, hash, index, worker string
		calls                         int
		ok                            bool
	}{
		{"new official version", "sirena", digest, manifest, script, 2, true},
		{"mismatched bytes", "sirena", digest, manifest, script + "!", 2, false},
		{"unlisted digest", "sirena", strings.Repeat("a", 64), manifest, script, 1, false},
		{"wrong plugin", "privatebin", digest, manifest, script, 1, false},
		{"invalid commit", "sirena", digest, strings.Replace(manifest, commit, "main", 1), script, 1, false},
		{"wrong ABI", "sirena", digest, strings.Replace(manifest, "1", "2", 1), script, 1, false},
		{"missing pin", "amneziawg", "", manifest, script, 0, false},
		{"unapproved plugin", "../sirena", digest, manifest, script, 0, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			calls := 0
			get := func(_ context.Context, path string) (io.ReadCloser, error) {
				calls++
				switch path {
				case "main/extensions.json":
					return io.NopCloser(strings.NewReader(tt.index)), nil
				case commit + "/plugins/sirena/worker.sh":
					return io.NopCloser(strings.NewReader(tt.worker)), nil
				default:
					t.Fatal(path)
					return nil, nil
				}
			}
			worker, err := fetchAutomatic(context.Background(), tt.id, tt.hash, get)
			if (err == nil) != tt.ok || (tt.ok && string(worker) != script) || calls != tt.calls {
				t.Fatal(calls, err)
			}
		})
	}
}
