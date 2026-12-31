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
