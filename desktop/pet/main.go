// 玄武桌宠：透明、无边框、置顶的小窗口，有事冒泡，点「好」或说一句话就交给玄武办。
// 设计见 docs/design/desktop-pet.md。只用手机 App 的 /api/app/* 合约，不另开服务端接口。
package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

//go:embed web
var webFiles embed.FS

const (
	winWidth  = 420
	winHeight = 560
	// 键鼠这么久没动就算离开电脑：断开事件流，让手机照常推送。
	awayAfter = 3 * time.Minute
)

var (
	// HubEvent 原样转发中心的 SSE 事件（feed.upsert / feed.remove / status）。
	HubEvent = mygo.NewEvent[string]("hub")
	// Conn 连接状态：connecting / online / away / error。
	Conn = mygo.NewEvent[ConnState]("conn")
	// FocusInput 快捷键唤出时让页面聚焦输入框。
	FocusInput = mygo.NewEvent[bool]("focusInput")
	// Quiet 菜单栏切换「暂停打扰」。
	Quiet = mygo.NewEvent[bool]("quiet")
)

type ConnState struct {
	State   string `json:"state"`
	Message string `json:"message"`
}

type petApp struct {
	hub *Hub
	win *mygo.Window

	mu       sync.Mutex
	cancel   context.CancelFunc
	conn     ConnState
	quiet    bool
	streamOn bool
}

var app = &petApp{hub: newHub()}

// Pet 是页面能调用的方法。
type Pet struct{}

// Feed 当前信息流（原样 JSON）。
func (Pet) Feed(ctx context.Context) (string, error) {
	data, err := app.hub.call(ctx, http.MethodGet, "/api/app/feed", nil)
	return string(data), err
}

// Meta 助理名字、语言等（原样 JSON）。
func (Pet) Meta(ctx context.Context) (string, error) {
	data, err := app.hub.call(ctx, http.MethodGet, "/api/app/meta", nil)
	return string(data), err
}

// Decide 对卡片做决定：approve / reject（带 reason）/ snooze / request_changes（带 instruction）。
func (Pet) Decide(ctx context.Context, cardID, decision, updatedAt, reason, instruction string) error {
	body := map[string]string{"decision": decision, "expected_updated_at": updatedAt}
	if reason != "" {
		body["reason"] = reason
	}
	if instruction != "" {
		body["instruction"] = instruction
	}
	_, err := app.hub.call(ctx, http.MethodPost, "/api/app/cards/"+url.PathEscape(cardID)+"/decision", body)
	return err
}

// Say 对玄武说一句话；带上卡片时，玄武知道说的是哪件事（「好」「你去查下」）。
func (Pet) Say(ctx context.Context, text, cardID, updatedAt string) error {
	body := map[string]any{"text": text}
	if cardID != "" && updatedAt != "" {
		body["card_ref"] = map[string]string{"id": cardID, "updated_at": updatedAt}
	}
	_, err := app.hub.call(ctx, http.MethodPost, "/api/app/messages", body)
	return err
}

// Connection 页面加载时取一次当前连接状态。
func (Pet) Connection() ConnState {
	app.mu.Lock()
	defer app.mu.Unlock()
	return app.conn
}

// IsQuiet 是否暂停打扰（只显示角标，不冒泡）。
func (Pet) IsQuiet() bool {
	app.mu.Lock()
	defer app.mu.Unlock()
	return app.quiet
}

// WindowPosition 窗口左上角的屏幕坐标，拖动开始时取。
func (Pet) WindowPosition() mygo.Point {
	x, y := app.win.Position()
	return mygo.Point{X: x, Y: y}
}

// MoveTo 拖动中移动窗口（屏幕坐标），可以拖到任意显示器。
func (Pet) MoveTo(x, y int) { app.win.SetPosition(x, y) }

// SavePosition 拖动结束后记住位置。
func (Pet) SavePosition() {
	x, y := app.win.Position()
	savePosition(mygo.Point{X: x, Y: y})
}

// SetRegions 只有宠物、气泡、面板这几块接鼠标，其余地方点击穿透到后面的窗口。
func (Pet) SetRegions(rects []mygo.Rectangle) { app.win.SetInputRegion(rects) }

// OpenWeb 在浏览器里打开网页端（例如看卡片详情）。
func (Pet) OpenWeb(fragment string) error { return mygo.Shell.OpenExternal(app.hub.webURL(fragment)) }

func main() {
	log.SetPrefix("[xuanwu-pet] ")
	mygo.Bind(Pet{})
	web, err := fs.Sub(webFiles, "web")
	if err != nil {
		log.Fatal(err)
	}
	mygo.SetFrontend(web)
	mygo.App.SetActivationPolicy(mygo.ActivationPolicyAccessory) // 不占 Dock，只在菜单栏有图标
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.WhenReady(start)
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

func start() {
	pos, ok := loadPosition()
	opts := mygo.WindowOptions{
		Title:             "玄武",
		URL:               "/",
		Width:             winWidth,
		Height:            winHeight,
		Frameless:         true,
		Transparent:       true,
		AlwaysOnTop:       true,
		SkipTaskbar:       true,
		DisableResize:     true,
		DisableMaximize:   true,
		DisableFullScreen: true,
		DisableShadow:     true,
	}
	if ok {
		opts.Position = &pos
	} else if d := mygo.Screen.PrimaryDisplay(); d.WorkArea.Width > 0 {
		p := mygo.Point{X: d.WorkArea.X + d.WorkArea.Width - winWidth - 24, Y: d.WorkArea.Y + d.WorkArea.Height - winHeight - 24}
		opts.Position = &p
	}
	app.win = mygo.NewWindow(opts)
	app.win.SetVisibleOnAllWorkspaces(true)
	app.win.OnClose(func(e *mygo.CloseEvent) {
		// 关窗口只是藏起来，退出走菜单栏。
		e.PreventDefault()
		app.win.Hide()
	})
	setupTray()
	if err := mygo.GlobalShortcut.Register("CmdOrCtrl+Alt+Space", summon); err != nil {
		log.Printf("快捷键注册失败：%v", err)
	}
	go connectLoop()
}

// summon 快捷键：显示宠物并聚焦输入框；已经在前面就藏起来。
func summon() {
	if app.win.IsVisible() && app.win.IsFocused() {
		app.win.Hide()
		return
	}
	app.win.Show()
	app.win.Focus()
	_ = FocusInput.Emit(app.win, true)
}

func setConn(state, message string) {
	app.mu.Lock()
	app.conn = ConnState{State: state, Message: message}
	app.mu.Unlock()
	if app.win != nil {
		_ = Conn.Emit(app.win, ConnState{State: state, Message: message})
	}
}

// connectLoop 配对、连事件流；离开电脑时断开（手机照常推送），回来再连上。
func connectLoop() {
	backoff := 2 * time.Second
	for {
		setConn("connecting", "")
		if err := app.hub.ensurePaired(); err != nil {
			setConn("error", err.Error())
			time.Sleep(15 * time.Second)
			continue
		}
		if mygo.Power.IdleTime() >= awayAfter {
			setConn("away", "")
			waitUntilActive()
			continue
		}
		ctx, cancel := context.WithCancel(context.Background())
		app.mu.Lock()
		app.cancel = cancel
		app.mu.Unlock()
		stopWatch := watchIdle(cancel)
		connected := false
		err := app.hub.streamEvents(ctx, func(raw json.RawMessage) {
			if !connected {
				connected = true
				backoff = 2 * time.Second
				setConn("online", "")
			}
			_ = HubEvent.Emit(app.win, string(raw))
		})
		stopWatch()
		cancel()
		var hubErr *HubError
		switch {
		case errors.As(err, &hubErr) && (hubErr.Status == http.StatusUnauthorized || hubErr.Status == http.StatusForbidden):
			app.hub.forgetDevice() // 令牌被吊销：重新配对
			setConn("error", "设备令牌失效，正在重新配对")
		case ctx.Err() != nil && mygo.Power.IdleTime() >= awayAfter:
			setConn("away", "")
			bg, done := context.WithTimeout(context.Background(), 10*time.Second)
			app.hub.setPresence(bg, false) // 立刻让手机恢复推送，不等租约过期
			done()
			waitUntilActive()
			continue
		default:
			msg := "和玄武中心的连接断了，马上重连"
			if err != nil {
				msg = err.Error()
			}
			setConn("error", msg)
		}
		time.Sleep(backoff)
		if backoff < time.Minute {
			backoff *= 2
		}
	}
}

func watchIdle(cancel context.CancelFunc) (stop func()) {
	done := make(chan struct{})
	go func() {
		t := time.NewTicker(15 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				if mygo.Power.IdleTime() >= awayAfter {
					cancel()
					return
				}
			}
		}
	}()
	return func() { close(done) }
}

func waitUntilActive() {
	for mygo.Power.IdleTime() >= awayAfter {
		time.Sleep(5 * time.Second)
	}
}

func setupTray() {
	menu := mygo.NewMenu([]*mygo.MenuItem{
		{Label: "显示 / 隐藏", Accelerator: "CmdOrCtrl+Alt+Space", Click: func(*mygo.MenuItem, *mygo.Window) {
			if app.win.IsVisible() {
				app.win.Hide()
			} else {
				app.win.Show()
			}
		}},
		{Label: "暂停打扰（只显示角标）", Type: mygo.MenuItemCheckbox, Click: func(item *mygo.MenuItem, _ *mygo.Window) {
			app.mu.Lock()
			app.quiet = item.Checked
			app.mu.Unlock()
			_ = Quiet.Emit(app.win, item.Checked)
		}},
		{Label: "回到屏幕右下角", Click: func(*mygo.MenuItem, *mygo.Window) {
			d := mygo.Screen.DisplayNearestPoint(mygo.Screen.CursorScreenPoint())
			app.win.SetPosition(d.WorkArea.X+d.WorkArea.Width-winWidth-24, d.WorkArea.Y+d.WorkArea.Height-winHeight-24)
			app.win.Show()
			Pet{}.SavePosition()
		}},
		{Label: "在网页里打开", Click: func(*mygo.MenuItem, *mygo.Window) { _ = Pet{}.OpenWeb("") }},
		{Label: "开机启动", Type: mygo.MenuItemCheckbox, Checked: mygo.App.OpenAtLogin(), Click: func(item *mygo.MenuItem, _ *mygo.Window) {
			if err := mygo.App.SetOpenAtLogin(item.Checked); err != nil {
				log.Printf("开机启动设置失败：%v", err)
			}
		}},
		mygo.Separator(),
		{Label: "退出", Click: func(*mygo.MenuItem, *mygo.Window) { mygo.App.Quit() }},
	})
	if _, err := mygo.NewTray(mygo.TrayOptions{ID: "xuanwu-pet", Icon: trayIcon(), IconIsTemplate: true, ToolTip: "玄武", Menu: menu}); err != nil {
		log.Printf("菜单栏图标创建失败：%v", err)
	}
}

func positionPath() string { return filepath.Join(configDir(), "position.json") }

func loadPosition() (mygo.Point, bool) {
	data, err := os.ReadFile(positionPath())
	if err != nil {
		return mygo.Point{}, false
	}
	var p mygo.Point
	if json.Unmarshal(data, &p) != nil {
		return mygo.Point{}, false
	}
	// 记下的位置所在的显示器已经拔掉了，就不用它。
	for _, d := range mygo.Screen.Displays() {
		b := d.Bounds
		if p.X+winWidth/2 >= b.X && p.X+winWidth/2 < b.X+b.Width && p.Y+winHeight/2 >= b.Y && p.Y+winHeight/2 < b.Y+b.Height {
			return p, true
		}
	}
	return mygo.Point{}, false
}

func savePosition(p mygo.Point) {
	_ = os.MkdirAll(configDir(), 0o700)
	data, _ := json.Marshal(p)
	_ = os.WriteFile(positionPath(), data, 0o600)
}
