package main

import (
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"time"

	"github.com/egoist/mygo"
)

// QuietState 暂停打扰到什么时候；Until 为空且 On 为真表示一直暂停，直到手动恢复。
type QuietState struct {
	On    bool   `json:"on"`
	Until string `json:"until,omitempty"`
}

// QuietChanged 暂停打扰变化（菜单栏、工具条或到点自动恢复）。
var QuietChanged = mygo.NewEvent[QuietState]("quietState")

var (
	quietTimer *time.Timer
	quietUntil time.Time
	quietItem  *mygo.MenuItem
)

func quietPath() string { return filepath.Join(configDir(), "quiet.json") }

// setQuiet minutes：0 恢复，-1 一直暂停，其余为暂停多少分钟。
func setQuiet(minutes int) QuietState {
	app.mu.Lock()
	if quietTimer != nil {
		quietTimer.Stop()
		quietTimer = nil
	}
	quietUntil = time.Time{}
	app.quiet = minutes != 0
	if minutes > 0 {
		quietUntil = time.Now().Add(time.Duration(minutes) * time.Minute)
		quietTimer = time.AfterFunc(time.Until(quietUntil), func() { setQuiet(0) })
	}
	state := quietStateLocked()
	item := quietItem
	app.mu.Unlock()

	if item != nil {
		item.Checked = state.On
	}
	_ = os.MkdirAll(configDir(), 0o700)
	if data, err := json.Marshal(state); err == nil {
		_ = os.WriteFile(quietPath(), data, 0o600)
	}
	if app.win != nil {
		_ = Quiet.Emit(app.win, state.On)
		_ = QuietChanged.Emit(app.win, state)
	}
	return state
}

func quietStateLocked() QuietState {
	s := QuietState{On: app.quiet}
	if app.quiet && !quietUntil.IsZero() {
		s.Until = quietUntil.Format(time.RFC3339)
	}
	return s
}

// loadQuiet 重启后接着暂停（定时的没到点才接着）。
func loadQuiet() {
	data, err := os.ReadFile(quietPath())
	if err != nil {
		return
	}
	var s QuietState
	if json.Unmarshal(data, &s) != nil || !s.On {
		return
	}
	if s.Until == "" {
		setQuiet(-1)
		return
	}
	until, err := time.Parse(time.RFC3339, s.Until)
	if err != nil || time.Until(until) <= 0 {
		setQuiet(0)
		return
	}
	setQuiet(int(time.Until(until).Minutes()) + 1)
}

// QuietState 页面读取暂停打扰状态。
func (Pet) QuietState() QuietState {
	app.mu.Lock()
	defer app.mu.Unlock()
	return quietStateLocked()
}

// SetQuiet 页面工具条设置暂停打扰：0 恢复，-1 一直，其余为分钟数。
func (Pet) SetQuiet(minutes int) QuietState { return setQuiet(minutes) }

func dismissedPath() string { return filepath.Join(configDir(), "dismissed.json") }

// Dismissed 收起过的卡片（id@updated_at），重启后不再重新弹。
func (Pet) Dismissed() []string {
	var keys []string
	if data, err := os.ReadFile(dismissedPath()); err == nil {
		_ = json.Unmarshal(data, &keys)
	}
	return keys
}

// SaveDismissed 页面整理好（只留还在信息流里的卡）后整份写回。
func (Pet) SaveDismissed(keys []string) error {
	if len(keys) > 500 {
		keys = keys[len(keys)-500:]
	}
	data, err := json.Marshal(keys)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(configDir(), 0o700); err != nil {
		return err
	}
	return os.WriteFile(dismissedPath(), data, 0o600)
}

// OpenURL 打开回复里的链接；只放行 http(s)。
func (Pet) OpenURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New("只能打开 http(s) 链接")
	}
	return mygo.Shell.OpenExternal(u.String())
}
