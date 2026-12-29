package main

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/egoist/mygo"
)

const chatNoticeID = "xuanwu-workspace-chat"

// 只让工作台选语言和声音。系统通知不带消息正文，也不接受页面提供的跳转地址。
func workspaceNotice(w http.ResponseWriter, r *http.Request, show func(context.Context, mygo.NotificationOptions) error) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var params struct {
		Sound, Test bool
		Language    string
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&params) != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	title, body := "玄武", "有新消息，点此查看对话。"
	if params.Test {
		body = "消息通知已开启。"
	}
	if params.Language == "en" {
		title, body = "Xuanwu", "New message. Click to open the chat."
		if params.Test {
			body = "Message notifications are on."
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), time.Minute)
	defer cancel()
	if err := show(ctx, mygo.NotificationOptions{ID: chatNoticeID, Title: title, Body: body, Silent: !params.Sound}); err != nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusOK)
}

func showChatNotice(ctx context.Context, opts mygo.NotificationOptions) error {
	return mygo.NewNotification(opts).ShowContext(ctx)
}

func openChatNotice() {
	openWorkspace()
	if win := workspace.win.Load(); win != nil {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_, _ = win.Page().EvalContext(ctx, "window.dispatchEvent(new Event('xuanwu-open-chat'))")
		}()
	}
}
