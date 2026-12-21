package helper

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
)

type roundtrip func(*http.Request) (*http.Response, error)

func (f roundtrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestHelper(t *testing.T) {
	id := strings.Repeat("a", 64)
	mutations := 0
	d := docker{dir: t.TempDir(), client: &http.Client{Transport: roundtrip(func(r *http.Request) (*http.Response, error) {
		status := 200
		if r.Method == "POST" {
			if r.URL.Path != "/containers/"+strings.Repeat("a", 64)+"/restart" {
				t.Fatal("unapproved action")
			}
			status = 204
			mutations++
		} else if r.URL.Path != "/containers/svc/json" {
			t.Fatal("unexpected inspection")
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(fmt.Sprintf(`{"Id":"%s","Name":"/svc","State":{"Running":true}}`, id)))}, nil
	})}}
	ctx := context.Background()
	r := request{Plugin: "example", Container: "svc", Action: "restart"}
	if d.handle(ctx, r).Error != "denied" {
		t.Fatal("default deny")
	}
	if err := d.approve(ctx, request{"example", "svc", "allow"}); err != nil {
		t.Fatal(err)
	}
	if result := d.handle(ctx, r); !result.OK || result.State != "running" {
		t.Fatal(result)
	}
	for _, bad := range []request{{"example", "svc", "exec"}, {"example", "../svc", "start"}, {"other", "svc", "restart"}} {
		if d.handle(ctx, bad).Error != "denied" {
			t.Fatal(bad)
		}
	}
	id = strings.Repeat("b", 64)
	if d.handle(ctx, r).Error != "denied" {
		t.Fatal("container replacement")
	}
	if err := d.approve(ctx, request{"example", "svc", "revoke"}); err != nil {
		t.Fatal(err)
	}
	if mutations != 1 {
		t.Fatal(mutations)
	}
}

func TestUnitScope(t *testing.T) {
	if !unitAllowed(request{"sirena", "velafall-sirena.service", "status"}) {
		t.Fatal("expected plugin unit")
	}
	for _, bad := range []request{{"sirena", "ssh.service", "stop"}, {"sirena", "velafall-panel.service", "restart"}, {"agent", "velafall-agent.service", "stop"}, {"../other", "velafall-../other.service", "restart"}} {
		if unitAllowed(bad) {
			t.Fatal("invalid unit", bad)
		}
	}
}
