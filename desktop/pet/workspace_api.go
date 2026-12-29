package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// 工作台沿用本机中枢的登录和二次确认。它没有桌宠的设备凭据，也不能借用桌宠审批。
type workspaceAPI struct {
	origin, cookieName, file string
	client                   *http.Client
	mu                       sync.Mutex
	token                    string
}

func validDesktopURL(s string) bool {
	const prefix = "http://127.0.0.1:"
	if !strings.HasPrefix(s, prefix) {
		return false
	}
	port, err := strconv.ParseUint(s[len(prefix):], 10, 16)
	return err == nil && port > 0 && s == prefix+strconv.FormatUint(port, 10)
}
func newWorkspaceAPI(origin, dir string) *workspaceAPI {
	if !validDesktopURL(origin) {
		panic("工作台只连接本机中枢")
	}
	port := strings.TrimPrefix(origin, "http://127.0.0.1:")
	h := &workspaceAPI{origin: origin, cookieName: "xuanwu_" + port, file: filepath.Join(dir, "workspace-"+port+".session"),
		client: &http.Client{Transport: &http.Transport{ResponseHeaderTimeout: 3 * time.Minute}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	if stat, err := os.Lstat(h.file); err == nil && stat.Mode().IsRegular() && stat.Mode().Perm()&0077 == 0 && stat.Size() < 256 {
		if data, err := os.ReadFile(h.file); err == nil {
			h.token = string(data)
		}
	}
	return h
}
func (h *workspaceAPI) remember(value string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.token = value
	if value == "" {
		_ = os.Remove(h.file)
		return
	}
	if os.MkdirAll(filepath.Dir(h.file), 0700) != nil {
		return
	}
	f, err := os.CreateTemp(filepath.Dir(h.file), ".workspace-*")
	if err != nil {
		return
	}
	defer os.Remove(f.Name())
	_, err = f.WriteString(value)
	if f.Close() == nil && err == nil {
		_ = os.Rename(f.Name(), h.file)
	}
}
func workspaceRoute(method, path string) bool {
	if !strings.HasPrefix(path, "/api/") {
		return false
	}
	key := strings.TrimPrefix(path, "/api/")
	if method == http.MethodGet {
		switch key {
		case "state", "events", "usage", "talk", "skill", "page", "agents", "subjects", "subject-receipt", "trace":
			return true
		}
		name, ok := strings.CutPrefix(key, "file/")
		return ok && name != "" && !strings.ContainsAny(name, "/\\.")
	}
	if method == http.MethodPost {
		switch key {
		case "enter", "language", "onboarding", "search", "voice", "setup", "api-keys", "chatgpt", "models", "say", "shown", "card", "cancel", "stop", "grant", "memory", "daily-alert", "habits", "care", "wake", "files", "plug", "page", "skill", "mcp", "pair", "forget", "unpair", "upload", "subject":
			return true
		}
	}
	return false
}
func (h *workspaceAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	localPair := r.Method == "POST" && r.URL.Path == "/api/pair-here"
	if localPair {
		if !canPairHere() {
			http.Error(w, "已有配对，请先核实当前设备", 409)
			return
		}
		var params struct {
			Code string `json:"code,omitempty"`
			Name string `json:"name"`
			Kind string `json:"kind"`
		}
		if json.NewDecoder(io.LimitReader(r.Body, 1024)).Decode(&params) != nil {
			w.WriteHeader(400)
			return
		}
		params.Kind = "pet"
		data, _ := json.Marshal(params)
		r.Body = io.NopCloser(bytes.NewReader(data))
		r.ContentLength = int64(len(data))
		r.URL.Path = "/api/pair"
	}
	if !workspaceRoute(r.Method, r.URL.Path) {
		http.NotFound(w, r)
		return
	}
	// 固定目标，不继承页面提供的 Host、Cookie、Authorization 或跳转。
	target := h.origin + (&url.URL{Path: r.URL.Path, RawQuery: r.URL.RawQuery}).RequestURI()
	req, err := http.NewRequestWithContext(r.Context(), r.Method, target, r.Body)
	if err != nil {
		w.WriteHeader(400)
		return
	}
	req.ContentLength = r.ContentLength
	req.Header.Set("User-Agent", "Xuanwu Desktop")
	req.Header.Set("Origin", h.origin)
	// 浏览器脚本不能设置 Sec- 请求头。仍须中枢核实工作台的登录和来源。
	if r.Method == http.MethodPost && r.URL.Path == "/api/subject" {
		req.Header.Set("Sec-Xuanwu-Workspace", "1")
	}
	for _, key := range []string{"Content-Type", "Accept", "Range"} {
		if v := r.Header.Get(key); v != "" {
			req.Header.Set(key, v)
		}
	}
	h.mu.Lock()
	token := h.token
	h.mu.Unlock()
	if token != "" {
		req.AddCookie(&http.Cookie{Name: h.cookieName, Value: token})
	}
	res, err := h.client.Do(req)
	if err != nil || res.StatusCode/100 == 3 {
		if res != nil {
			res.Body.Close()
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(502)
		io.WriteString(w, `{"error":"未连接本机中枢，请检查玄武服务是否已启动。"}`)
		return
	}
	defer res.Body.Close()
	if localPair && res.StatusCode == 200 {
		var out struct {
			URI string `json:"uri"`
		}
		w.Header().Set("Content-Type", "application/json")
		if json.NewDecoder(res.Body).Decode(&out) != nil || !app.hub.installPair(out.URI) {
			w.WriteHeader(409)
			io.WriteString(w, `{"error":"未保存配对。请在设备中检查新配对，已有配置未替换。"}`)
			return
		}
		io.WriteString(w, "{}")
		return
	}
	if r.URL.Path == "/api/enter" && res.StatusCode == 200 {
		for _, c := range res.Cookies() {
			if c.Name == h.cookieName && c.HttpOnly && c.Valid() == nil {
				h.remember(c.Value)
			}
		}
	}
	for _, key := range []string{"Content-Type", "Content-Disposition", "Content-Range", "Accept-Ranges"} {
		if v := res.Header.Get(key); v != "" {
			w.Header().Set(key, v)
		}
	}
	w.WriteHeader(res.StatusCode)
	if r.URL.Path != "/api/events" {
		_, _ = io.Copy(w, res.Body)
		return
	}
	buf := make([]byte, 32768)
	for {
		n, err := res.Body.Read(buf)
		if n > 0 {
			if _, e := w.Write(buf[:n]); e != nil {
				return
			}
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
		}
		if err != nil {
			return
		}
	}
}
