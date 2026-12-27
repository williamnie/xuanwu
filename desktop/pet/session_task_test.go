package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSessionTasksKeepOriginalSubject(t *testing.T) {
	requests := make(chan map[string]any, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/app/subject" || r.Method != http.MethodPost {
			t.Errorf("地址不对 %s", r.URL.Path)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		requests <- body
		_ = json.NewEncoder(w).Encode(map[string]any{"state": "applied", "subjectKey": body["subjectKey"], "requestId": body["requestId"], "result": map[string]int{"todoId": 2, "rev": 1}})
	}))
	defer server.Close()
	hub := newHub()
	hub.cfg = deviceConfig{Hub: server.URL, Token: "fixture"}
	previous := app.hub
	app.hub = hub
	defer func() { app.hub = previous }()
	pet := Pet{}
	if _, err := pet.TakeoverSession(context.Background(), "session:one", "v1", "request-a", "补完说明"); err != nil {
		t.Fatal(err)
	}
	if _, err := pet.WatchNext(context.Background(), "session:one", "v1", "request-b", "guide.md", "sha", 1900000000000); err != nil {
		t.Fatal(err)
	}
	edit, watch := <-requests, <-requests
	if edit["op"] != "takeover" || edit["instruction"] != "补完说明" || edit["subjectKey"] != "session:one" || edit["requestId"] != "request-a" || len(edit) != 5 {
		t.Fatal(edit)
	}
	if watch["op"] != "watchNext" || watch["version"] != "v1" || watch["baseSha"] != "sha" || watch["path"] != "guide.md" || watch["reportBy"] != float64(1900000000000) || len(watch) != 7 {
		t.Fatal(watch)
	}
}
