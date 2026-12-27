package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

// 没等到回音再发一次的，编号要一样，玄武才认得出是同一句；发成了再说一遍就是新的一句。
func TestResendKeepsTheSameKey(t *testing.T) {
	var keys []string
	fail := true
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		keys = append(keys, r.Header.Get("idempotency-key"))
		if !fail {
			_, _ = w.Write([]byte("event: accepted\ndata: {}\n\n"))
		}
	}))
	defer server.Close()
	h := newHub()
	h.cfg = deviceConfig{Hub: server.URL, Token: "t"}
	say := func(text string, wantErr bool) {
		t.Helper()
		if err := h.say(context.Background(), map[string]any{"text": text}); (err != nil) != wantErr {
			t.Fatalf("%s：%v", text, err)
		}
	}
	say("继续", true)
	fail = false
	say("继续", false)
	say("继续", false)
	fail = true
	say("继续", true)
	say("停下", true)
	if keys[0] == "" || keys[0] != keys[1] {
		t.Fatalf("重发换了编号：%v", keys)
	}
	if keys[1] == keys[2] || keys[2] == keys[3] || keys[3] == keys[4] {
		t.Fatalf("不是同一句却用了同一个编号：%v", keys)
	}
}
