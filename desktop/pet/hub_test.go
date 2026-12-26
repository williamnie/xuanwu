package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const code = "xuanwu://pair?hub=http://192.168.50.44:3572&token=xw_abc"

func isolated(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("XUANWU_PET_DIR", dir)
	t.Setenv("XUANWU_PAIR", "")
	// 管理令牌摆在那里，用码配的桌宠不该去拿它。
	t.Setenv("XUANWU_AUTH_TOKEN", "admin")
	t.Setenv("XUANWU_HUB", "http://127.0.0.1:1")
	return dir
}

func TestPairByCode(t *testing.T) {
	dir := isolated(t)
	t.Setenv("XUANWU_PAIR", code)
	h := newHub()
	if err := h.ensurePaired(); err != nil {
		t.Fatal(err)
	}
	if hub, token := h.base(); hub != "http://192.168.50.44:3572" || token != "xw_abc" {
		t.Fatalf("配错了：%s %s", hub, token)
	}
	info, err := os.Stat(filepath.Join(dir, "device.json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("没存好：%v %v", info, err)
	}
	// 以后不用再给码，也不受 XUANWU_HUB 影响。
	t.Setenv("XUANWU_PAIR", "")
	again := newHub()
	if err := again.ensurePaired(); err != nil {
		t.Fatal(err)
	}
	if hub, _ := again.base(); hub != "http://192.168.50.44:3572" {
		t.Fatalf("换地方了：%s", hub)
	}
}

func TestRevokedNeverFallsBackToAdmin(t *testing.T) {
	dir := isolated(t)
	t.Setenv("XUANWU_PAIR", code)
	h := newHub()
	if err := h.ensurePaired(); err != nil {
		t.Fatal(err)
	}
	h.forgetDevice()
	for _, hub := range []*Hub{h, newHub()} {
		if hub != h {
			t.Setenv("XUANWU_PAIR", "")
		}
		if err := hub.ensurePaired(); err == nil || !strings.Contains(err.Error(), "重新配一个") {
			t.Fatalf("应该等主人重新给码：%v", err)
		}
	}
	data, _ := os.ReadFile(filepath.Join(dir, "device.json"))
	var cfg deviceConfig
	if json.Unmarshal(data, &cfg) != nil || !cfg.Paired || cfg.Token != "" {
		t.Fatalf("作废的令牌还留着：%s", data)
	}
	// 给了新码就能接着用。
	t.Setenv("XUANWU_PAIR", strings.Replace(code, "xw_abc", "xw_new", 1))
	if err := h.ensurePaired(); err != nil {
		t.Fatal(err)
	}
}

// 已经配着线上玄武的那只，不能被一个新码悄悄改走。
func TestCodeNeverOverwritesOther(t *testing.T) {
	dir := isolated(t)
	live := []byte(`{"hub":"http://127.0.0.1:3008","token":"live","device_id":"d","client":"pet"}`)
	path := filepath.Join(dir, "device.json")
	if err := os.WriteFile(path, live, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("XUANWU_PAIR", code)
	if err := newHub().ensurePaired(); err == nil || !strings.Contains(err.Error(), "XUANWU_PET_DIR") {
		t.Fatalf("应该拦下来：%v", err)
	}
	if now, _ := os.ReadFile(path); string(now) != string(live) {
		t.Fatalf("原来的配对被改了：%s", now)
	}
}

func TestBadCode(t *testing.T) {
	isolated(t)
	for _, bad := range []string{"hello", "http://pair?hub=http://a&token=b", "xuanwu://pair?hub=ftp://a&token=b", "xuanwu://pair?hub=http://a", "xuanwu://pair?hub=http://u:p@a&token=b"} {
		if _, given, err := pairedByCode(bad); err == nil || given {
			t.Errorf("不该收：%s", bad)
		}
	}
}

// 网页只听玄武那台电脑自己：桌宠就在那台上才开得了，开的是网页那个口，不是配对的门。
func TestWebURLOnlyOnTheHubMachine(t *testing.T) {
	for _, one := range []struct {
		hub    string
		paired bool
		want   string
	}{
		{"http://127.0.0.1:3571", true, "http://127.0.0.1:3570/"},
		{"http://localhost:3571", true, "http://127.0.0.1:3570/"},
		{"http://203.0.113.9:3571", true, ""},
		{"http://elsewhere.example:3571", true, ""},
		{"http://127.0.0.1:3000", false, "http://127.0.0.1:3000/"},
	} {
		h := newHub()
		h.cfg = deviceConfig{Hub: one.hub, Token: "t", Paired: one.paired}
		if got := h.webURL(); got != one.want {
			t.Errorf("%s 配过=%v：得到 %q，应该是 %q", one.hub, one.paired, got, one.want)
		}
	}
}
