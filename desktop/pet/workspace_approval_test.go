package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWorkspaceApproval(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
	}{
		{"approve", 200}, {"cancel", 200}, {"unpaired", 409}, {"remote", 409},
		{"expired login", 401}, {"stale", 409}, {"other instance", 409},
		{"countdown", 409}, {"not approvable", 409}, {"changed during confirmation", 409},
		{"revoked", 409}, {"invalid ref", 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			prompts, posts := 0, 0
			core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/api/state":
					if r.Header.Get("Authorization") != "" || !strings.Contains(r.Header.Get("Cookie"), "=session") {
						t.Error("wrong workspace identity")
					}
					if tc.name == "expired login" {
						w.WriteHeader(401)
						return
					}
					fmt.Fprint(w, `{"real":true,"subjectsVersion":"v1","waiting":[{"ref":"A61","kind":"card","text":"发送原文"}]}`)
				case "/api/app/feed":
					if r.Header.Get("Authorization") != "Bearer device" || r.Header.Get("Cookie") != "" {
						t.Error("wrong device identity")
					}
					version, intent, decision := "v1", "confirm", "approve"
					if tc.name == "other instance" {
						version = "v2"
					}
					if tc.name == "countdown" {
						intent = "countdown"
					}
					if tc.name == "not approvable" {
						decision = "reject"
					}
					fmt.Fprintf(w, `{"status":{"subjects_version":%q},"items":[{"type":"card","card":{"id":"A61","kind":"decide","intent":%q,"headline":"发送原文","body":"核对群名","updated_at":"stamp","primary":{"decision":%q}}}]}`, version, intent, decision)
				case "/api/app/cards/A61/decision":
					posts++
					var body map[string]string
					if r.Method != "POST" || r.Header.Get("Authorization") != "Bearer device" || r.Header.Get("Cookie") != "" || json.NewDecoder(r.Body).Decode(&body) != nil || body["decision"] != "approve" || body["expected_updated_at"] != "stamp" || len(body) != 2 {
						t.Error("incorrect approval")
					}
					if tc.name == "changed during confirmation" {
						w.WriteHeader(409)
						return
					}
					fmt.Fprint(w, `{"ok":true}`)
				default:
					t.Errorf("unexpected path %s", r.URL.Path)
				}
			}))
			defer core.Close()
			api := newWorkspaceAPI(core.URL, t.TempDir())
			api.token = "session"
			h := newHub()
			h.cfg = deviceConfig{Paired: true, Hub: core.URL, Token: "device"}
			if tc.name == "unpaired" {
				h.cfg.Paired = false
			}
			if tc.name == "remote" {
				h.cfg.Hub = "http://192.0.2.1:3572"
			}
			ref, version := "A61", "v1"
			if tc.name == "invalid ref" {
				ref = "../A61"
			}
			if tc.name == "stale" {
				version = "v0"
			}
			req := httptest.NewRequest("POST", "mygo://localhost/desktop/approve", strings.NewReader(fmt.Sprintf(`{"ref":%q,"version":%q}`, ref, version)))
			response := httptest.NewRecorder()
			api.approve(response, req, h, func(detail string) bool {
				prompts++
				if !strings.Contains(detail, "发送原文") || !strings.Contains(detail, "核对群名") {
					t.Error(detail)
				}
				if tc.name == "revoked" {
					h.cfg.Token = ""
				}
				return tc.name != "cancel"
			})
			if response.Code != tc.status || strings.Contains(response.Body.String(), "device") {
				t.Fatalf("%d %s", response.Code, response.Body)
			}
			wantPost := tc.name == "approve" || tc.name == "changed during confirmation"
			wantPrompt := wantPost || tc.name == "cancel" || tc.name == "revoked"
			if (posts == 1) != wantPost || (prompts == 1) != wantPrompt || prompts > 1 || posts > 1 {
				t.Fatal(prompts, posts)
			}
		})
	}
}
