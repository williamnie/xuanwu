// 玄武桌宠：透明、无边框、置顶的小窗口，有事冒泡，点「好」或说一句话就交给玄武办。
// 设计见 docs/design/desktop-pet.md。桌宠沿用设备授权，工作台连接本机中枢。
package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"html"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"strings"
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
	// backgroundLaunch 只为转发系统通知被后台拉起，两个窗口都不打开。
	backgroundLaunch bool

	mu         sync.Mutex
	cancel     context.CancelFunc
	conn       ConnState
	quiet      bool
	streamOn   bool
	layout     Layout
	pet        mygo.Point // 宠物左上角的屏幕坐标
	skin       string
	skinItems  map[string]*mygo.MenuItem
	roam       bool
	roamPaused bool
	walk       WalkState
	roamItem   *mygo.MenuItem
	returnHome *mygo.Point // 主动走向光标前记录的原位，处理完后走回这里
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

// Agents 输入框里能 @ 谁（原样 JSON）。老中心没有这一项，会回 404，页面就不弹名单。
func (Pet) Agents(ctx context.Context) (string, error) {
	data, err := app.hub.call(ctx, http.MethodGet, "/api/app/agents", nil)
	return string(data), err
}

// Decide 对卡片做决定：approve（可带 choiceID）/ reject（可带 reason）/ snooze / request_changes（带 instruction）。
func (Pet) Decide(ctx context.Context, cardID, decision, updatedAt, reason, instruction, choiceID string) error {
	body := map[string]string{"decision": decision, "expected_updated_at": updatedAt}
	if reason != "" {
		body["reason"] = reason
	}
	if instruction != "" {
		body["instruction"] = instruction
	}
	if choiceID != "" {
		body["choice_id"] = choiceID
	}
	_, err := app.hub.call(ctx, http.MethodPost, "/api/app/cards/"+url.PathEscape(cardID)+"/decision", body)
	return err
}

// Shown 倒计时卡真的摆到眼前了，玄武才开始数。返回中心的时间，两边的钟差几秒也不会数错。
func (Pet) Shown(ctx context.Context, cardID, updatedAt string) (string, error) {
	if !app.win.IsVisible() {
		return "", errors.New("桌宠藏着，没人看得见")
	}
	data, err := app.hub.call(ctx, http.MethodPost, "/api/app/cards/"+url.PathEscape(cardID)+"/shown", map[string]any{"expected_updated_at": updatedAt})
	return string(data), err
}

// Say 对玄武说一句话；带上卡片时，玄武知道说的是哪件事（「好」「你去查下」）。
func (Pet) Say(ctx context.Context, text, cardID, updatedAt string) error {
	body := map[string]any{"text": text}
	if cardID != "" && updatedAt != "" {
		body["card_ref"] = map[string]string{"id": cardID, "updated_at": updatedAt}
	}
	return app.hub.say(ctx, body)
}

// Session 读一个你自己开的 codex / claude 会话（原文、能不能直接续聊），原样 JSON。
func (Pet) Session(ctx context.Context, sessionID string) (string, error) {
	data, err := app.hub.call(ctx, http.MethodGet, "/api/app/agent-sessions/"+url.PathEscape(sessionID), nil)
	return string(data), err
}

// ReviewScope 只用于让旧配对的待查编号与新配对分开。
func (Pet) ReviewScope() string {
	origin, token := app.hub.base()
	if token == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(origin + "\x00" + token))
	return hex.EncodeToString(sum[:])
}

// ReviewCommits 只查这段已识别会话的提交。
func (Pet) ReviewCommits(ctx context.Context, key string) (string, error) {
	query := url.Values{"view": {"commits"}, "key": {key}}
	data, err := app.hub.call(ctx, http.MethodGet, "/api/app/subjects?"+query.Encode(), nil)
	return string(data), err
}

func (Pet) StartReview(ctx context.Context, key, version, requestID, sha, base, requirement string, paths []string) (string, error) {
	body := map[string]any{
		"op": "review", "subjectKey": key, "version": version, "requestId": requestID,
		"sha": sha, "requirements": []string{requirement},
	}
	if len(paths) > 0 {
		body["paths"] = paths
	}
	if base != "" {
		body["baseSha"] = base
	}
	return submitSessionTask(ctx, requestID, body)
}

func (Pet) TakeoverSession(ctx context.Context, key, version, requestID, instruction string) (string, error) {
	return submitSessionTask(ctx, requestID, map[string]any{
		"op": "takeover", "subjectKey": key, "version": version, "requestId": requestID, "instruction": instruction,
	})
}

func (Pet) WatchNext(ctx context.Context, key, version, requestID, path, base string, reportBy int64) (string, error) {
	return submitSessionTask(ctx, requestID, map[string]any{
		"op": "watchNext", "subjectKey": key, "version": version, "requestId": requestID,
		"path": path, "baseSha": base, "reportBy": reportBy,
	})
}

func submitSessionTask(ctx context.Context, requestID string, body map[string]any) (string, error) {
	data, err := app.hub.call(ctx, http.MethodPost, "/api/app/subject", body)
	var rejected *HubError
	if errors.As(err, &rejected) && rejected.Status >= 400 && rejected.Status < 500 && rejected.Status != http.StatusRequestTimeout {
		value, marshalErr := json.Marshal(map[string]string{"state": "rejected", "requestId": requestID, "reason": rejected.Message})
		return string(value), marshalErr
	}
	return string(data), err
}

func (Pet) ReviewReceipt(ctx context.Context, id string) (string, error) {
	query := url.Values{"requestId": {id}}
	data, err := app.hub.call(ctx, http.MethodGet, "/api/app/subject-receipt?"+query.Encode(), nil)
	var failure *HubError
	if errors.As(err, &failure) && failure.Status == http.StatusNotFound {
		reply, marshalErr := json.Marshal(map[string]string{"state": "missing", "requestId": id})
		return string(reply), marshalErr
	}
	return string(data), err
}

// 旧中枢的 4xx 不能证明原请求已撤回，不能走 submitSessionTask 的拒绝回执。
func (Pet) CloseUnreceived(ctx context.Context, key, id string) (string, error) {
	data, err := app.hub.call(ctx, http.MethodPost, "/api/app/subject", map[string]string{
		"op": "closeUnreceived", "subjectKey": key, "requestId": id,
	})
	return string(data), err
}

func (Pet) SnoozeOptions(ctx context.Context, card string) (string, error) {
	query := url.Values{"view": {"snoozeOptions"}, "cardId": {card}}
	data, err := app.hub.call(ctx, http.MethodGet, "/api/app/subjects?"+query.Encode(), nil)
	return string(data), err
}

func (Pet) TodayTodos(ctx context.Context) (string, error) {
	data, err := app.hub.call(ctx, http.MethodGet, "/api/app/subjects?view=today", nil)
	return string(data), err
}

func (Pet) Snooze(ctx context.Context, key, version, requestID string, until int64) (string, error) {
	data, err := app.hub.call(ctx, http.MethodPost, "/api/app/subject", map[string]any{
		"op": "snooze", "subjectKey": key, "version": version, "requestId": requestID, "until": until,
	})
	return string(data), err
}

func (Pet) UnknownActions(ctx context.Context) (string, error) {
	data, err := app.hub.call(ctx, http.MethodGet, "/api/app/subjects?view=unknownActions", nil)
	return string(data), err
}

func (Pet) AckUnknown(ctx context.Context, key, version, requestID, reason string) (string, error) {
	switch reason {
	case "folded", "handled", "open":
	default:
		return "", errors.New("不支持的核对处置方式")
	}
	data, err := app.hub.call(ctx, http.MethodPost, "/api/app/subject", map[string]any{
		"op": "ackUnknown", "subjectKey": key, "version": version, "requestId": requestID, "reason": reason,
	})
	return string(data), err
}

func (Pet) SessionCorrections(ctx context.Context) (string, error) {
	data, err := app.hub.call(ctx, http.MethodGet, "/api/app/subjects?view=sessionCorrections", nil)
	return string(data), err
}

func (Pet) CorrectSession(ctx context.Context, key, version, requestID, reason string) (string, error) {
	switch reason {
	case "handled", "unneeded", "notMine", "ignore", "delegate", "undo":
	default:
		return "", errors.New("不支持的会话纠正方式")
	}
	data, err := app.hub.call(ctx, http.MethodPost, "/api/app/subject", map[string]any{
		"op": "correctSession", "subjectKey": key, "version": version, "requestId": requestID, "reason": reason,
	})
	return string(data), err
}

// ReplySession 直接回那个会话，让它接着干；不经过玄武（和手机 App 会话页同一个接口）。
func (Pet) ReplySession(ctx context.Context, sessionID, text, clientMessageID string) (string, error) {
	body := map[string]string{"text": text, "client_message_id": clientMessageID}
	data, err := app.hub.call(ctx, http.MethodPost, "/api/app/agent-sessions/"+url.PathEscape(sessionID)+"/messages", body)
	return string(data), err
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

// SetRegions 只有宠物、气泡、面板这几块接鼠标，其余地方点击穿透到后面的窗口。
func (Pet) SetRegions(rects []mygo.Rectangle) { app.win.SetInputRegion(rects) }

// OpenWeb 在浏览器里打开玄武的网页。
func (Pet) OpenWeb() error {
	page := app.hub.webURL()
	if page == "" {
		return errors.New("网页只能在玄武那台电脑上打开")
	}
	return mygo.Shell.OpenExternal(page)
}

// WebHere 这台电脑上开不开得了玄武的网页。
func (Pet) WebHere() bool { return app.hub.webURL() != "" }

// HostName 返回本机主机名，用于判断外部 Codex 会话是否就在本机上。
func (Pet) HostName() string {
	host, _ := os.Hostname()
	return strings.TrimSpace(host)
}

// OpenCodexSession 用 codex:// 协议直接在本机 Codex App 中打开指定会话。
func (Pet) OpenCodexSession(threadID string) error {
	id := strings.TrimSpace(threadID)
	if id == "" {
		return errors.New("缺少 Codex 会话 ID")
	}
	return mygo.Shell.OpenExternal("codex://threads/" + url.PathEscape(id))
}

// Alert 加急授权到了时发一条系统通知（窗口被挡住也不错过）；点它不跳转，回桌宠作答。
func (Pet) Alert(title, body string) error {
	if s := noticeStatus(); s == "denied" || s == "unavailable" {
		return nil
	}
	if runtime.GOOS == "linux" {
		body = html.EscapeString(body)
	}
	n := mygo.NewNotification(mygo.NotificationOptions{ID: "xuanwu-alert-" + rand.Text(), Title: title, Body: body})
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		if err := n.ShowContext(ctx); err != nil {
			log.Print(err)
		}
	}()
	return nil
}

func main() {
	log.SetPrefix("[xuanwu-pet] ")
	mygo.App.SetName("玄武")
	mygo.Bind(Pet{})
	web, err := fs.Sub(webFiles, "web")
	if err != nil {
		log.Fatal(err)
	}
	mygo.SetFrontend(web)
	installWorkspace(web)
	mygo.App.SetActivationPolicy(mygo.ActivationPolicyAccessory) // 不占 Dock，只在菜单栏有图标
	mygo.App.OnWindowAllClosed(func() {})
	mygo.App.OnNotificationClick(clickedNotice)
	mygo.App.WhenReady(start)
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

// preparePet 返回是否先隐藏桌宠。工作台审批需要已有的设备配对，但不能因此让桌宠上线。
func (a *petApp) preparePet() bool {
	hasWorkspace := Pet{}.HasWorkspace()
	if !a.backgroundLaunch && (!hasWorkspace || strings.TrimSpace(os.Getenv("XUANWU_PAIR")) != "") {
		return false
	}
	a.conn = ConnState{State: "off", Message: "桌宠未开启"}
	if hasWorkspace {
		var cfg deviceConfig
		if data, err := os.ReadFile(configPath()); err == nil && json.Unmarshal(data, &cfg) == nil && cfg.Paired && cfg.Token != "" {
			a.hub.cfg = cfg
		}
	}
	return true
}

func start() {
	go func() {
		if err := serveNotices(); err != nil {
			log.Printf("系统通知接收失败：%v", err)
		}
	}()
	pet, ok := loadPetPosition()
	app.backgroundLaunch = len(os.Args) == 2 && os.Args[1] == "--notification-background"
	opts := mygo.WindowOptions{
		Hidden:            app.preparePet(),
		Title:             "玄武",
		URL:               "/",
		Width:             winWidth,
		Height:            winHeight,
		Frameless:         true,
		Transparent:       true,
		AlwaysOnTop:       true,
		Panel:             true,
		SkipTaskbar:       true,
		DisableResize:     true,
		DisableMaximize:   true,
		DisableFullScreen: true,
		DisableShadow:     true,
	}
	app.win = mygo.NewWindow(opts)
	if !ok {
		pet = cornerPet()
	}
	placePet(pet.X, pet.Y)
	watchNativeDrag()
	app.win.SetVisibleOnAllWorkspaces(true)
	app.win.OnClose(func(e *mygo.CloseEvent) {
		// 关窗口只是藏起来，退出走菜单栏。
		if workspace.quitting {
			return
		}
		e.PreventDefault()
		app.win.Hide()
	})
	app.roam = loadRoamEnabled()
	loadQuiet()
	// 事件流一连上，中枢就会暂停手机推送和系统横幅。等第一次显示再连。
	startPet := func() {
		setConn("connecting", "")
		go connectLoop()
		go roamLoop()
	}
	if opts.Hidden {
		app.win.OnShow(sync.OnceFunc(startPet))
	} else {
		startPet()
	}
	setupTray()
	startWorkspace()
	if err := mygo.GlobalShortcut.Register("CmdOrCtrl+Alt+Space", summon); err != nil {
		log.Printf("快捷键注册失败：%v", err)
	}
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
			app.hub.forgetDevice() // 令牌被吊销：重新配对；用码配的要主人重新给码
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
	roamItem := &mygo.MenuItem{
		Label:   "自由巡游（满屏幕跑）",
		Type:    mygo.MenuItemCheckbox,
		Checked: Pet{}.IsRoaming(),
		Click: func(item *mygo.MenuItem, _ *mygo.Window) {
			Pet{}.SetRoaming(item.Checked)
		},
	}
	quietMenu := &mygo.MenuItem{Label: "暂停打扰（只显示角标）", Type: mygo.MenuItemCheckbox, Checked: Pet{}.IsQuiet(), Click: func(item *mygo.MenuItem, _ *mygo.Window) {
		if item.Checked {
			setQuiet(-1)
		} else {
			setQuiet(0)
		}
	}}
	app.mu.Lock()
	app.roamItem = roamItem
	quietItem = quietMenu
	app.mu.Unlock()

	items := []*mygo.MenuItem{
		{Label: "显示 / 隐藏", Accelerator: "CmdOrCtrl+Alt+Space", Click: func(*mygo.MenuItem, *mygo.Window) {
			if app.win.IsVisible() {
				app.win.Hide()
			} else {
				app.win.Show()
			}
		}},
		{Label: "选择桌宠", Submenu: buildSkinSubmenu()},
		roamItem,
		quietMenu,
		{Label: "回到屏幕右下角", Click: func(*mygo.MenuItem, *mygo.Window) {
			p := cornerPet()
			placePet(p.X, p.Y)
			app.win.Show()
			Pet{}.SavePosition()
		}},
		{Label: "在网页里打开", Click: func(*mygo.MenuItem, *mygo.Window) {
			if err := (Pet{}).OpenWeb(); err != nil {
				_ = Pet{}.Alert("玄武", err.Error())
			}
		}},
		{Label: "开机启动", Type: mygo.MenuItemCheckbox, Checked: mygo.App.OpenAtLogin(), Click: func(item *mygo.MenuItem, _ *mygo.Window) {
			if err := mygo.App.SetOpenAtLogin(item.Checked); err != nil {
				log.Printf("开机启动设置失败：%v", err)
			}
		}},
		mygo.Separator(),
		{Label: "退出", Click: func(*mygo.MenuItem, *mygo.Window) { mygo.App.Quit() }},
	}
	if workspace.bundled && !workspace.petOnly {
		items = append([]*mygo.MenuItem{{Label: "打开玄武工作台", Click: func(*mygo.MenuItem, *mygo.Window) { openWorkspace() }}}, items...)
	}
	menu := mygo.NewMenu(items)
	if _, err := mygo.NewTray(mygo.TrayOptions{ID: "xuanwu-pet", Icon: trayIcon(), IconIsTemplate: true, ToolTip: "玄武", Menu: menu}); err != nil {
		log.Printf("菜单栏图标创建失败：%v", err)
	}
}
