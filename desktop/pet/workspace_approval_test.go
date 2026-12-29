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
		{"spoken", 200}, {"unrelated update", 200}, {"old hub", 409}, {"wrong card", 409},
		{"missing version", 409}, {"empty headline", 409}, {"grant", 200}, {"web request", 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			prompts, posts := 0, 0
			ref, collection := "A61", "waiting"
			if tc.name == "grant" {
				ref, collection = "G12", "grants"
			}
			if tc.name == "web request" {
				ref, collection = "W1", "asks"
			}
			headline, body := "发送原文", "核对群名"
			if tc.name == "spoken" {
				headline, body = "发到测试环境吗？", "发布首页到 DEV\n只发布项目甲\n小明：更新首页"
			}
			if tc.name == "empty headline" {
				headline = ""
			}
			path := "/api/app/cards/" + ref + "/approval"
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
					snapshot, version := "v1", "v1"
					if tc.name == "unrelated update" {
						snapshot = "new-list"
					}
					if tc.name == "old hub" {
						version = ""
					}
					fmt.Fprintf(w, `{"real":true,"subjectsVersion":%q,"%s":[{"ref":%q,"kind":"card","state":"card","text":"发送原文","approvalVersion":%q}]}`, snapshot, collection, ref, version)
				case path:
					if r.Header.Get("Authorization") != "Bearer device" || r.Header.Get("Cookie") != "" {
						t.Error("wrong device identity")
					}
					if r.Method == "GET" {
						version, id, intent, decision := "v1", ref, "confirm", "approve"
						switch tc.name {
						case "other instance":
							version = "v2"
						case "missing version":
							version = ""
						case "wrong card":
							id = "A62"
						case "countdown":
							intent = "countdown"
						case "not approvable":
							decision = "reject"
						}
						fmt.Fprintf(w, `{"version":%q,"card":{"id":%q,"kind":"decide","intent":%q,"headline":%q,"body":%q,"updated_at":"stamp","primary":{"decision":%q}}}`, version, id, intent, headline, body, decision)
						return
					}
					posts++
					var body map[string]string
					if r.Method != "POST" || r.Header.Get("Authorization") != "Bearer device" || r.Header.Get("Cookie") != "" || json.NewDecoder(r.Body).Decode(&body) != nil || body["decision"] != "approve" || body["expected_updated_at"] != "stamp" || body["version"] != "v1" || len(body) != 3 {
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
			version := "v1"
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
				if detail != ref+" · "+headline+"\n\n"+body {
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
			wantPost := (tc.status == 200 && tc.name != "cancel") || tc.name == "changed during confirmation"
			wantPrompt := wantPost || tc.name == "cancel" || tc.name == "revoked"
			if (posts == 1) != wantPost || (prompts == 1) != wantPrompt || prompts > 1 || posts > 1 {
				t.Fatal(prompts, posts)
			}
		})
	}
}
