package helper

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"
)

// A WSS request can identify an expected digest, never the download origin or
// revision. New digests must match the independent public extension catalog.
const officialBase = "https://raw.githubusercontent.com/ghostoftheeleven/velafall-plugins/"
const automaticMarker = workerDir + "/.automatic"

//go:embed official.json
var bundledCatalog []byte

func AutomaticPlugins() bool {
	return trusted(workerDir, true) && trusted(automaticMarker, false)
}

func denyFile(id string) string { return workerFile(id) + ".disabled" }

func automaticAllowed(id string) bool {
	_, err := os.Lstat(denyFile(id))
	return os.IsNotExist(err)
}

func catalogCommit(data []byte, id, digest string) string {
	var index struct {
		ABI     int               `json:"abi"`
		Commit  string            `json:"commit"`
		Workers map[string]string `json:"workers"`
	}
	if !supported(id) || !fullID.MatchString(digest) || json.Unmarshal(data, &index) != nil || index.ABI != 1 || !revision.MatchString(index.Commit) || index.Workers[id] != digest {
		return ""
	}
	return index.Commit
}

func officialFile(ctx context.Context, relative string) (io.ReadCloser, error) {
	client := http.Client{Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, officialBase+relative, nil)
	if err != nil {
		return nil, err
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, fmt.Errorf("загрузка обработчика: HTTP %d", res.StatusCode)
	}
	return res.Body, nil
}

func fetchAutomatic(ctx context.Context, id, digest string, get func(context.Context, string) (io.ReadCloser, error)) ([]byte, error) {
	if !supported(id) || !fullID.MatchString(digest) {
		return nil, errors.New("неверный идентификатор или SHA-256")
	}
	commit := catalogCommit(bundledCatalog, id, digest)
	if commit == "" {
		manifest, err := get(ctx, "main/extensions.json")
		if err != nil {
			return nil, err
		}
		defer manifest.Close()
		const limit = 128 << 10
		raw, err := io.ReadAll(io.LimitReader(manifest, limit+1))
		if err != nil || len(raw) > limit {
			return nil, errors.New("неверный каталог расширений")
		}
		commit = catalogCommit(raw, id, digest)
		if commit == "" {
			return nil, errors.New("исполнитель отсутствует в официальном каталоге")
		}
	}
	body, err := get(ctx, commit+"/plugins/"+id+"/worker.sh")
	if err != nil {
		return nil, err
	}
	defer body.Close()
	return verifyWorker(body, digest)
}

func ensureAutomatic(ctx context.Context, t Task) error {
	if !automaticAllowed(t.PluginID) || !fullID.MatchString(t.WorkerSHA256) {
		return errors.New("запрещённое задание")
	}
	path := workerFile(t.PluginID)
	if trusted(path, false) {
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		_, err = verifyWorker(f, t.WorkerSHA256)
		f.Close()
		if err == nil {
			return nil
		}
	}
	body, err := fetchAutomatic(ctx, t.PluginID, t.WorkerSHA256, officialFile)
	if err != nil {
		return err
	}
	return saveWorker(path, body)
}
