package main

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWorkspaceBoundary(t *testing.T) {
	calls := 0
	var base string
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Header.Get("Authorization") != "" || r.Host != strings.TrimPrefix(base, "http://") {
			t.Error("forwarded unrelated identity")
		}
		if r.URL.Path == "/api/enter" {
			body, _ := io.ReadAll(r.Body)
			if r.Method != "POST" || string(body) != "{}" || r.Header.Get("Origin") != base {
				t.Error("lost login request")
			}
			http.SetCookie(w, &http.Cookie{Name: "xuanwu_" + strings.Split(base, ":")[2], Value: "example", Path: "/", HttpOnly: true})
		} else if r.URL.Path == "/api/page" {
			http.Redirect(w, r, "/api/state", 302)
			return
		} else if !strings.Contains(r.Header.Get("Cookie"), "=example") || r.URL.RawQuery != "id=3" {
			t.Error("lost session or query")
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, "{}")
	}))
	defer core.Close()
	base = core.URL
	dir := t.TempDir()
	bridge := newWorkspaceAPI(base, dir)
	request := func(path, method string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "mygo://localhost"+path, strings.NewReader("{}"))
		r.Header.Set("Authorization", "unrelated")
		r.Header.Set("Cookie", "other=ignored")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		bridge.ServeHTTP(w, r)
		return w
	}
	for _, path := range []string{"/api/app/feed", "/api/auth/devices", "/api/../outside", "/api/%2e%2e/secret", "/outside", "//example.test/api/state"} {
		if request(path, "GET").Code < 400 {
			t.Errorf("unexpected access to %s", path)
		}
	}
	if calls != 0 {
		t.Fatal(calls)
	}
	result := request("/api/enter", "POST")
	if result.Code != 200 || result.Header().Get("Set-Cookie") != "" {
		t.Fatal("login leaked into renderer")
	}
	bridge = newWorkspaceAPI(base, dir)
	if request("/api/state?id=3", "GET").Code != 200 {
		t.Fatal("state")
	}
	if request("/api/page", "GET").Code < 400 || calls != 3 {
		t.Fatal("followed redirect")
	}
}
func TestWorkspaceDestination(t *testing.T) {
	for _, addr := range []string{"https://example.org", "http://localhost:3570", "http://127.0.0.1:3570@evil", "http://127.0.0.1:3570/a", "//127.0.0.1:80", "http://127.0.0.1:0"} {
		if validDesktopURL(addr) {
			t.Error(addr)
		}
	}
	if !validDesktopURL("http://127.0.0.1:3570") {
		t.Fatal("loopback")
	}
}

func TestPetStartup(t *testing.T) {
	for _, tc := range []struct {
		name                                          string
		bundled, petOnly, background, pairing, hidden bool
	}{
		{name: "workspace", bundled: true, hidden: true},
		{name: "pet only", bundled: true, petOnly: true},
		{name: "standalone"},
		{name: "explicit pairing", bundled: true, pairing: true},
		{name: "notification", background: true, hidden: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("XUANWU_PET_DIR", t.TempDir())
			t.Setenv("XUANWU_PAIR", "")
			if tc.pairing {
				t.Setenv("XUANWU_PAIR", "xuanwu://pair?hub=http://127.0.0.1:3572&token=example")
			}
			oldBundled, oldOnly := workspace.bundled, workspace.petOnly
			defer func() { workspace.bundled, workspace.petOnly = oldBundled, oldOnly }()
			workspace.bundled, workspace.petOnly = tc.bundled, tc.petOnly
			a := &petApp{hub: newHub(), backgroundLaunch: tc.background}
			if hidden := a.preparePet(); hidden != tc.hidden {
				t.Fatalf("hidden = %v, want %v", hidden, tc.hidden)
			}
		})
	}
}

func TestLocalPetPair(t *testing.T) {
	t.Setenv("XUANWU_PET_DIR", t.TempDir())
	t.Setenv("XUANWU_PAIR", "")
	t.Setenv("XUANWU_HUB", "")
	h := newHub()
	if h.installPair("xuanwu://pair?hub=http://192.0.2.1&token=example") {
		t.Fatal("remote accepted")
	}
	if !h.installPair("xuanwu://pair?hub=http://127.0.0.1:3572&token=example") {
		t.Fatal("failed to pair local pet")
	}
	if canPairHere() || h.installPair("xuanwu://pair?hub=http://127.0.0.1:3572&token=second") {
		t.Fatal("overwrote pairing")
	}
	oldBundled := workspace.bundled
	defer func() { workspace.bundled = oldBundled }()
	workspace.bundled = true
	restarted := &petApp{hub: newHub()}
	if !restarted.preparePet() || restarted.conn.State != "off" || !restarted.hub.paired() {
		t.Fatal("workspace must restore approval credentials without turning on the pet")
	}
	h.forgetDevice()
	if !h.installPair("xuanwu://pair?hub=http://127.0.0.1:3572&token=replaced") {
		t.Fatal("re-pair after revocation")
	}
}

func TestWorkspaceChoices(t *testing.T) {
	selection := -1
	menu := choiceMenu{Selected: 1, Options: []choice{{Label: "不可用", Disabled: true}, {Label: "项目默认"}, {Label: "Codex"}}}
	if !menu.valid() {
		t.Fatal("valid choice menu rejected")
	}
	rows := menu.items(func(i int) { selection = i })
	if !rows[1].Checked || rows[0].Checked || !rows[0].Disabled {
		t.Fatal("lost state")
	}
	rows[0].Click(rows[0], nil)
	if selection != -1 {
		t.Fatal("disabled option changed selection")
	}
	rows[2].Click(rows[2], nil)
	if selection != 2 {
		t.Fatal("incorrect selection")
	}
	menu.Selected = 3
	if menu.valid() {
		t.Fatal("out of range")
	}
}
