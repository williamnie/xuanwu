package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
)

var approvalRef = regexp.MustCompile(`^[AGW][1-9][0-9]{0,15}$`)
var approving atomic.Bool

// 主窗口只能请求打开原生确认框。展示内容和提交版本来自设备，不信任页面提供的文案。
func confirmApproval(win *mygo.Window, detail string) bool {
	if !win.IsFocused() {
		return false
	}
	result, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent: win, Title: "玄武", Message: "同意这项操作？", Detail: detail,
		Buttons: []string{"取消", "同意"}, DefaultButton: 0, CancelButton: 0,
	})
	return err == nil && result.Button == 1
}

type pendingApproval struct {
	Ref, Kind, State, ApprovalVersion string
}
type approvalSnapshot struct {
	Real                  bool
	Waiting, Grants, Asks []pendingApproval
}

func (s approvalSnapshot) version(ref string) string {
	for _, item := range s.Waiting {
		if ref == item.Ref && item.Kind == "card" {
			return item.ApprovalVersion
		}
	}
	for _, item := range s.Grants {
		if ref == item.Ref && item.State == "card" {
			return item.ApprovalVersion
		}
	}
	for _, item := range s.Asks {
		if ref == item.Ref {
			return item.ApprovalVersion
		}
	}
	return ""
}

type approvalCard struct {
	ID, Kind, Intent, Headline, Body string
	Updated                          string `json:"updated_at"`
	Primary                          struct{ Decision string }
}

func deviceApproval(data []byte, ref, version string) *approvalCard {
	var reply struct {
		Version string
		Card    approvalCard
	}
	if json.Unmarshal(data, &reply) != nil || reply.Version != version {
		return nil
	}
	card := &reply.Card
	if card.ID != ref || card.Kind != "decide" || card.Intent != "confirm" || card.Primary.Decision != "approve" || card.Updated == "" || strings.TrimSpace(card.Headline) == "" {
		return nil
	}
	return card
}

func (h *workspaceAPI) approve(w http.ResponseWriter, r *http.Request, hub *Hub, confirm func(string) bool) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, message string) {
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": message})
	}
	if r.Method != http.MethodPost {
		fail(405, "只能提交确认请求")
		return
	}
	var input struct{ Ref, Version string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&input) != nil || !approvalRef.MatchString(input.Ref) || input.Version == "" {
		fail(400, "请刷新待办后再试")
		return
	}
	if !approving.CompareAndSwap(false, true) {
		fail(409, "请先处理已打开的确认框")
		return
	}
	defer approving.Store(false)
	hub.mu.Lock()
	cfg := hub.cfg
	hub.mu.Unlock()
	u, err := url.Parse(cfg.Hub)
	if !cfg.Paired || cfg.Token == "" || err != nil || !thisMachine(u.Hostname()) {
		fail(409, "请先在「桌宠」里配对本机，或在已配对的手机上同意。")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, h.origin+"/api/state", nil)
	if err != nil {
		fail(500, "无法读取本机待办")
		return
	}
	h.mu.Lock()
	session := h.token
	h.mu.Unlock()
	req.AddCookie(&http.Cookie{Name: h.cookieName, Value: session})
	res, err := h.client.Do(req)
	if err != nil {
		fail(502, "无法连接本机中枢")
		return
	}
	defer res.Body.Close()
	if res.StatusCode == 401 {
		fail(401, "请重新登录")
		return
	}
	var snapshot approvalSnapshot
	if res.StatusCode != 200 || json.NewDecoder(res.Body).Decode(&snapshot) != nil || !snapshot.Real || snapshot.version(input.Ref) != input.Version {
		fail(409, "这条待办已经变了，请重新查看。")
		return
	}
	// 两次设备请求固定同一份配对，不跟随重定向，不向页面返回设备凭据或信息流。
	device := &Hub{cfg: cfg, client: h.client}
	path := "/api/app/cards/" + input.Ref + "/approval"
	data, err := device.call(ctx, http.MethodGet, path, nil)
	if err != nil {
		if problem, ok := err.(*HubError); ok && problem.Status == 409 {
			fail(409, "这条待办已经变了，请重新查看。")
		} else {
			fail(409, "无法读取审批，请确认桌宠已配对且中枢已更新。")
		}
		return
	}
	card := deviceApproval(data, input.Ref, input.Version)
	if card == nil {
		fail(409, "请刷新这条待办，并确认工作台和桌宠连的是同一个中枢。")
		return
	}
	detail := card.ID + " · " + card.Headline
	if card.Body != "" {
		detail += "\n\n" + card.Body
	}
	if strings.ContainsRune(detail, 0) {
		fail(409, "无法完整显示，请在配对设备上核对。")
		return
	}
	if !confirm(detail) {
		_ = json.NewEncoder(w).Encode(map[string]bool{"cancelled": true})
		return
	}
	if addr, token := hub.base(); addr != cfg.Hub || token != cfg.Token {
		fail(409, "设备配对已变更，请重新核对。")
		return
	}
	ctx, done := context.WithTimeout(r.Context(), 15*time.Second)
	defer done()
	_, err = device.call(ctx, http.MethodPost, path, map[string]string{"decision": "approve", "version": input.Version, "expected_updated_at": card.Updated})
	if err != nil {
		fail(409, "未确认审批结果，请查看最新待办。")
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]bool{"ok": true})
}
