package main

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func TestWorkspaceChatNotice(t *testing.T) {
	var sent []mygo.NotificationOptions
	show := func(_ context.Context, n mygo.NotificationOptions) error {
		sent = append(sent, n)
		return nil
	}
	post := func(method, body string) int {
		w := httptest.NewRecorder()
		workspaceNotice(w, httptest.NewRequest(method, "/desktop/notice", strings.NewReader(body)), show)
		return w.Code
	}
	if post("GET", "") < 400 || post("POST", "broken") < 400 || len(sent) != 0 {
		t.Fatal("invalid request delivered")
	}
	if post("POST", `{"sound":true,"body":"private","url":"https://example.org"}`) != 200 ||
		post("POST", `{"sound":false,"test":true}`) != 200 || len(sent) != 2 {
		t.Fatal(sent)
	}
	if sent[0].Silent || !sent[1].Silent || sent[0].ID != chatNoticeID || sent[0].Body == sent[1].Body ||
		strings.Contains(sent[0].Body, "private") || strings.Contains(sent[0].ID, "https") {
		t.Fatal(sent)
	}
}
