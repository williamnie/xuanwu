package main

// 连接玄武中心：首次启动时用本机的管理令牌给自己申请一个 App 设备令牌（和手机 App 同一套），
// 之后只用设备令牌访问 /api/app/*。令牌只存本机配置目录（0600），不经过页面。

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const defaultHub = "http://127.0.0.1:3008"

type deviceConfig struct {
	Hub      string `json:"hub"`
	Token    string `json:"token"`
	DeviceID string `json:"device_id"`
	// Client 为 desktop_pet 的设备，中心才知道它是桌宠、在哪台电脑（同一台电脑不再弹系统横幅）。
	Client string `json:"client"`
}

const petClient = "desktop_pet"

type Hub struct {
	mu     sync.Mutex
	cfg    deviceConfig
	client *http.Client
	stream *http.Client
}

func configDir() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = filepath.Join(os.Getenv("HOME"), ".config")
	}
	return filepath.Join(dir, "xuanwu-pet")
}

func configPath() string { return filepath.Join(configDir(), "device.json") }

func newHub() *Hub {
	return &Hub{
		client: &http.Client{Timeout: 60 * time.Second},
		stream: &http.Client{}, // SSE 长连接不设整体超时，由 context 取消
	}
}

// ensurePaired 读取已保存的设备令牌；没有就用本机管理令牌申请一个。
func (h *Hub) ensurePaired() error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if data, err := os.ReadFile(configPath()); err == nil {
		var cfg deviceConfig
		if json.Unmarshal(data, &cfg) == nil && cfg.Token != "" && cfg.Hub != "" {
			if env := strings.TrimSpace(os.Getenv("XUANWU_HUB")); env != "" {
				cfg.Hub = strings.TrimRight(env, "/")
			}
			if cfg.Client == petClient {
				h.cfg = cfg
				return nil
			}
			// 第一版配对时没告诉中心自己是桌宠：重新配对，并吊销旧设备。
			defer h.revoke(cfg)
		}
	}
	hub := strings.TrimRight(strings.TrimSpace(os.Getenv("XUANWU_HUB")), "/")
	if hub == "" {
		hub = defaultHub
	}
	admin := findAdminToken()
	if admin == "" {
		return errors.New("找不到玄武中心的管理令牌：请在中心所在的电脑上运行，或设置 XUANWU_AUTH_TOKEN")
	}
	host, _ := os.Hostname()
	name := "桌宠 · " + host
	if len([]rune(name)) > 60 {
		name = string([]rune(name)[:60])
	}
	body, _ := json.Marshal(map[string]string{"name": name, "hub": hub + "/", "client": petClient, "host": host})
	req, _ := http.NewRequest(http.MethodPost, hub+"/api/auth/devices", bytes.NewReader(body))
	req.Header.Set("authorization", "Bearer "+admin)
	req.Header.Set("content-type", "application/json")
	req.Header.Set("x-runner-actor", "user:desktop-pet")
	res, err := h.client.Do(req)
	if err != nil {
		return fmt.Errorf("连不上玄武中心 %s：%w", hub, err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 512))
		return fmt.Errorf("配对失败（HTTP %d）：%s", res.StatusCode, strings.TrimSpace(string(msg)))
	}
	var out struct {
		Token  string `json:"token"`
		Device struct {
			ID string `json:"id"`
		} `json:"device"`
	}
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil || out.Token == "" {
		return errors.New("配对失败：中心没有返回设备令牌")
	}
	cfg := deviceConfig{Hub: hub, Token: out.Token, DeviceID: out.Device.ID, Client: petClient}
	if err := os.MkdirAll(configDir(), 0o700); err != nil {
		return err
	}
	data, _ := json.MarshalIndent(cfg, "", "  ")
	if err := os.WriteFile(configPath(), data, 0o600); err != nil {
		return err
	}
	h.cfg = cfg
	return nil
}

// revoke 吊销旧设备（尽力而为，失败不影响新配对）。
func (h *Hub) revoke(old deviceConfig) {
	admin := findAdminToken()
	if admin == "" || old.DeviceID == "" || h.cfg.DeviceID == "" || old.DeviceID == h.cfg.DeviceID {
		return
	}
	req, err := http.NewRequest(http.MethodDelete, old.Hub+"/api/auth/devices/"+url.PathEscape(old.DeviceID), nil)
	if err != nil {
		return
	}
	req.Header.Set("authorization", "Bearer "+admin)
	req.Header.Set("x-runner-actor", "user:desktop-pet")
	if res, err := h.client.Do(req); err == nil {
		res.Body.Close()
	}
}

// forgetDevice 设备令牌被吊销时清掉，下次启动重新配对。
func (h *Hub) forgetDevice() {
	h.mu.Lock()
	h.cfg = deviceConfig{}
	h.mu.Unlock()
	_ = os.Remove(configPath())
}

func findAdminToken() string {
	if v := strings.TrimSpace(os.Getenv("XUANWU_AUTH_TOKEN")); v != "" {
		return v
	}
	home, _ := os.UserHomeDir()
	candidates := []string{strings.TrimSpace(os.Getenv("XUANWU_AUTH_TOKEN_FILE"))}
	if dir := strings.TrimSpace(os.Getenv("XUANWU_STATE_DIR")); dir != "" {
		candidates = append(candidates, filepath.Join(dir, "auth_token"))
	}
	candidates = append(candidates,
		filepath.Join(home, "Library", "Application Support", "xuanwu-bun-live", "state", "auth_token"),
		filepath.Join(home, ".local", "state", "xuanwu", "auth_token"),
		filepath.Join(home, ".xuanwu", "hub_auth_token"),
	)
	for _, path := range candidates {
		if path == "" {
			continue
		}
		if data, err := os.ReadFile(path); err == nil {
			if token := strings.TrimSpace(string(data)); token != "" {
				return token
			}
		}
	}
	return ""
}

func (h *Hub) base() (string, string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.cfg.Hub, h.cfg.Token
}

// HubError 带上中心返回的说明，页面直接显示给用户。
type HubError struct {
	Status  int
	Message string
}

func (e *HubError) Error() string { return e.Message }

// call 发一个请求，返回响应正文（原样 JSON）。
func (h *Hub) call(ctx context.Context, method, path string, payload any) ([]byte, error) {
	hub, token := h.base()
	if token == "" {
		return nil, errors.New("还没连上玄武中心")
	}
	var body io.Reader
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			return nil, err
		}
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, hub+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("authorization", "Bearer "+token)
	req.Header.Set("x-runner-actor", "user:desktop-pet")
	if payload != nil {
		req.Header.Set("content-type", "application/json")
	}
	res, err := h.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("连不上玄武中心：%w", err)
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if res.StatusCode >= 300 {
		return nil, hubError(res.StatusCode, data)
	}
	return data, nil
}

func hubError(status int, data []byte) error {
	var detail struct {
		Message string `json:"message"`
		Error   string `json:"error"`
	}
	_ = json.Unmarshal(data, &detail)
	msg := strings.TrimSpace(detail.Message)
	if msg == "" {
		msg = strings.TrimSpace(detail.Error)
	}
	if msg == "" {
		msg = fmt.Sprintf("中心返回 HTTP %d", status)
	}
	return &HubError{Status: status, Message: msg}
}

// say 发一句话给玄武：中心收下（accepted）就返回，回话从信息流里来。
// 不等整个回合跑完，玄武想得久也不会超时报错。
func (h *Hub) say(ctx context.Context, payload any) error {
	hub, token := h.base()
	if token == "" {
		return errors.New("还没连上玄武中心")
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, hub+"/api/app/messages", bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("authorization", "Bearer "+token)
	req.Header.Set("x-runner-actor", "user:desktop-pet")
	req.Header.Set("content-type", "application/json")
	req.Header.Set("accept", "text/event-stream")
	res, err := h.stream.Do(req)
	if err != nil {
		return fmt.Errorf("连不上玄武中心：%w", err)
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
		return hubError(res.StatusCode, body)
	}
	scanner := bufio.NewScanner(res.Body)
	for scanner.Scan() {
		if strings.HasPrefix(scanner.Text(), "event: accepted") {
			return nil
		}
	}
	return errors.New("中心没有收下这句话，请再发一次")
}

// streamEvents 连上 /api/app/events，把每条 data 交给 onEvent，直到 ctx 取消或连接断开。
// 连着就算这台设备在线（中心据此暂停手机推送），所以用户离开电脑时由调用方取消。
func (h *Hub) streamEvents(ctx context.Context, onEvent func(json.RawMessage)) error {
	hub, token := h.base()
	if token == "" {
		return errors.New("还没连上玄武中心")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, hub+"/api/app/events", nil)
	if err != nil {
		return err
	}
	req.Header.Set("authorization", "Bearer "+token)
	req.Header.Set("accept", "text/event-stream")
	res, err := h.stream.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return &HubError{Status: res.StatusCode, Message: "设备令牌已失效"}
	}
	if res.StatusCode != http.StatusOK {
		return &HubError{Status: res.StatusCode, Message: fmt.Sprintf("事件流 HTTP %d", res.StatusCode)}
	}
	reader := bufio.NewReaderSize(res.Body, 64<<10)
	var data strings.Builder
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return err
		}
		line = strings.TrimRight(line, "\r\n")
		switch {
		case line == "":
			if data.Len() > 0 {
				onEvent(json.RawMessage(data.String()))
				data.Reset()
			}
		case strings.HasPrefix(line, "data:"):
			if data.Len() > 0 {
				data.WriteByte('\n')
			}
			data.WriteString(strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
		}
	}
}

func (h *Hub) setPresence(ctx context.Context, online bool) {
	_, _ = h.call(ctx, http.MethodPost, "/api/app/presence", map[string]bool{"online": online})
}

// webURL 网页端地址，用于「在网页里看」。
// fragment 由调用方按需编码，直接拼接避免 url.URL.Fragment 对 %3A 二次编码导致 session not found。
func (h *Hub) webURL(fragment string) string {
	hub, _ := h.base()
	if hub == "" {
		hub = defaultHub
	}
	u, err := url.Parse(hub)
	if err != nil {
		return hub
	}
	u.Path = "/"
	u.Fragment = ""
	frag := strings.TrimPrefix(fragment, "#")
	if frag == "" {
		return u.String()
	}
	return u.String() + "#" + frag
}
