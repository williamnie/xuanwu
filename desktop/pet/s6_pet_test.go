package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPetUnknownActionsAndSessionCorrectionsBridge(t *testing.T) {
	var gets []string
	var posts []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			gets = append(gets, r.URL.RequestURI())
			_ = json.NewEncoder(w).Encode(map[string]any{"rows": []any{}})
			return
		}
		if r.URL.Path != "/api/app/subject" {
			t.Errorf("unexpected post path %s", r.URL.Path)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		posts = append(posts, body)
		_ = json.NewEncoder(w).Encode(map[string]any{"state": "applied", "subjectKey": body["subjectKey"], "requestId": body["requestId"]})
	}))
	defer server.Close()
	hub := newHub()
	hub.cfg = deviceConfig{Hub: server.URL, Token: "fixture"}
	previous := app.hub
	app.hub = hub
	defer func() { app.hub = previous }()

	pet := Pet{}
	if _, err := pet.UnknownActions(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := pet.SessionCorrections(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := pet.AckUnknown(context.Background(), "action:A108", "v108", "req-u1", "folded"); err != nil {
		t.Fatal(err)
	}
	if _, err := pet.AckUnknown(context.Background(), "action:A108", "v108", "req-u2", "resend"); err == nil {
		t.Fatal("非法未知回执动作必须被拒绝")
	}
	if _, err := pet.CorrectSession(context.Background(), "card:session-1", "v1", "req-c1", "ignore"); err != nil {
		t.Fatal(err)
	}
	if _, err := pet.CorrectSession(context.Background(), "card:session-1", "v1", "req-c2", "approve"); err == nil {
		t.Fatal("非法会话纠正动作必须被拒绝")
	}

	if len(gets) != 2 || gets[0] != "/api/app/subjects?view=unknownActions" || gets[1] != "/api/app/subjects?view=sessionCorrections" {
		t.Fatalf("unexpected GETs: %#v", gets)
	}
	if len(posts) != 2 {
		t.Fatalf("expected 2 valid POSTs, got %d: %#v", len(posts), posts)
	}
	if posts[0]["op"] != "ackUnknown" || posts[0]["reason"] != "folded" || posts[0]["subjectKey"] != "action:A108" {
		t.Fatalf("unexpected ackUnknown payload: %#v", posts[0])
	}
	if posts[1]["op"] != "correctSession" || posts[1]["reason"] != "ignore" || posts[1]["subjectKey"] != "card:session-1" {
		t.Fatalf("unexpected correctSession payload: %#v", posts[1])
	}
}

func TestPetSubjectMutationClassifies4xxConflictVsTransientError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if body["version"] == "stale" {
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": "核对进度已经变化，请刷新后再看。"})
			return
		}
		w.WriteHeader(http.StatusServiceUnavailable)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "中枢繁忙"})
	}))
	defer server.Close()
	hub := newHub()
	hub.cfg = deviceConfig{Hub: server.URL, Token: "fixture"}
	previous := app.hub
	app.hub = hub
	defer func() { app.hub = previous }()

	pet := Pet{}
	raw, err := pet.AckUnknown(context.Background(), "action:A108", "stale", "req-409", "open")
	if err != nil {
		t.Fatalf("HTTP 409 应返回明确 rejected 回执以便前端清理待查状态并刷新，实际报错: %v", err)
	}
	var receipt map[string]any
	if err := json.Unmarshal([]byte(raw), &receipt); err != nil {
		t.Fatal(err)
	}
	if receipt["state"] != "rejected" || receipt["requestId"] != "req-409" || receipt["status"] != float64(http.StatusConflict) {
		t.Fatalf("unexpected rejected receipt: %#v", receipt)
	}

	if _, err := pet.CorrectSession(context.Background(), "card:session-1", "v1", "req-503", "undo"); err == nil {
		t.Fatal("HTTP 503 必须返回错误，保留原 requestId 供查回执")
	}
}
