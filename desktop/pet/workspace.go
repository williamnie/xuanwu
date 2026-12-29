package main

import (
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"

	"github.com/egoist/mygo"
)

// 主窗口和桌宠使用两个页面。只允许主窗口访问本机中枢；设备审批还需原生确认。
var workspace struct {
	win      atomic.Pointer[mygo.Window]
	bundled  bool
	petOnly  bool
	quitting bool // 只在 MyGo 主线程读写
}

func installWorkspace(web fs.FS) {
	if _, err := fs.Stat(web, "workspace/app.js"); err != nil {
		return
	} // 单独 go build 仍支持纯桌宠
	origin := strings.TrimSuffix(coreWeb, "/")
	if custom := os.Getenv("XUANWU_DESKTOP_URL"); custom != "" {
		origin = strings.TrimSuffix(custom, "/")
	}
	if !validDesktopURL(origin) {
		log.Fatal("XUANWU_DESKTOP_URL 必须为 http://127.0.0.1:端口")
	}
	api := newWorkspaceAPI(origin, configDir())
	files := mygo.FileServer(web)
	err := mygo.Protocol.HandleFunc("mygo", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Host != "localhost" {
			http.NotFound(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/desktop/pet" || r.URL.Path == "/desktop/choice" || r.URL.Path == "/desktop/approve" || r.URL.Path == "/desktop/notice" {
			caller := mygo.CallerWindow(r.Context())
			if caller == nil || caller != workspace.win.Load() {
				http.NotFound(w, r)
				return
			}
			if r.URL.Path == "/desktop/notice" {
				workspaceNotice(w, r, showChatNotice)
				return
			}
			if r.URL.Path == "/desktop/approve" {
				api.approve(w, r, app.hub, func(detail string) bool { return confirmApproval(caller, detail) })
				return
			}
			if r.URL.Path == "/desktop/choice" && runtime.GOOS == "darwin" {
				popupChoice(w, r, caller)
				return
			}
			if r.URL.Path == "/desktop/pet" {
				desktopPet(w, r)
				return
			}
			api.ServeHTTP(w, r)
			return
		}
		files.ServeHTTP(w, r)
	})
	if err != nil {
		log.Fatal(err)
	}
	workspace.bundled = true
	workspace.petOnly = slices.Contains(os.Args, "--pet-only")
	mygo.App.OnBeforeQuit(func(*mygo.QuitEvent) { workspace.quitting = true })
	mygo.App.OnQuitCanceled(func() { workspace.quitting = false })
	mygo.App.OnActivate(func(visible bool) {
		if !visible && workspace.win.Load() != nil {
			openWorkspace()
		}
	})
}

func openWorkspace() {
	if !workspace.bundled {
		return
	}
	mygo.RunOnMain(func() {
		win := workspace.win.Load()
		if win == nil || win.IsDestroyed() {
			// 先登记窗口再加载，避免第一条状态请求在登记之前到达。
			opts := mygo.WindowOptions{Title: "玄武", Width: 1280, Height: 830, MinWidth: 420, MinHeight: 520, Hidden: true, StateKey: "workspace", Page: mygo.PageOptions{
				Untrusted: true, BackgroundThrottling: mygo.ThrottlingOff, Autoplay: mygo.AutoplayAllow,
			}}
			if runtime.GOOS == "darwin" {
				opts.TitleBarStyle = mygo.TitleBarHidden
				opts.TrafficLightPosition = &mygo.Point{X: 17, Y: 16}
			}
			win = mygo.NewWindow(opts)
			installDragArea(win)
			workspace.win.Store(win)
			win.OnClose(func(e *mygo.CloseEvent) {
				if !workspace.quitting {
					e.PreventDefault()
					win.Hide()
					mygo.App.SetActivationPolicy(mygo.ActivationPolicyAccessory)
				}
			})
			win.Page().OnWillNavigate(func(e *mygo.NavigateEvent) {
				u, err := url.Parse(e.URL)
				if err == nil && u.Scheme == "mygo" && u.Host == "localhost" && u.Path == "/workspace/app.html" {
					return
				}
				e.PreventDefault()
				if e.UserInitiated {
					_ = Pet{}.OpenURL(e.URL)
				}
			})
			win.Page().SetWindowOpenHandler(func(r mygo.WindowOpenRequest) *mygo.WindowOptions {
				if r.UserInitiated {
					_ = Pet{}.OpenURL(r.URL)
				}
				return nil
			})
			if err := win.Page().LoadURL("/workspace/app.html"); err != nil {
				log.Print("工作台加载失败：", err)
			}
		}
		mygo.App.SetActivationPolicy(mygo.ActivationPolicyRegular)
		if win.IsMinimized() {
			win.Restore()
		}
		win.Show()
		win.Focus()
	})
}

func (Pet) OpenWorkspace() error {
	if workspace.bundled && !workspace.petOnly {
		openWorkspace()
		return nil
	}
	return Pet{}.OpenWeb()
}
func (Pet) HasWorkspace() bool { return workspace.bundled && !workspace.petOnly }

func desktopPet(w http.ResponseWriter, r *http.Request) {
	pet := Pet{}
	if r.Method == http.MethodPost {
		var change struct {
			Action, Skin string
			Enabled      bool
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&change) != nil {
			w.WriteHeader(400)
			return
		}
		switch change.Action {
		case "visible":
			if change.Enabled {
				app.win.Show()
			} else {
				app.win.Hide()
			}
		case "summon":
			app.win.Show()
			app.win.Focus()
			_ = FocusInput.Emit(app.win, true)
		case "roam":
			pet.SetRoaming(change.Enabled)
		case "quiet":
			if change.Enabled {
				pet.SetQuiet(-1)
			} else {
				pet.SetQuiet(0)
			}
		case "skin":
			if normalizeSkin(change.Skin) != change.Skin {
				w.WriteHeader(400)
				return
			}
			pet.SetSkin(change.Skin)
		default:
			w.WriteHeader(400)
			return
		}
	} else if r.Method != http.MethodGet {
		w.WriteHeader(405)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_, token := app.hub.base()
	_ = json.NewEncoder(w).Encode(map[string]any{"paired": token != "", "visible": app.win.IsVisible(), "roam": pet.IsRoaming(), "quiet": pet.IsQuiet(), "skin": pet.Skin(), "skins": petSkins, "connection": pet.Connection(), "canPair": canPairHere()})
}

func startWorkspace() {
	if workspace.bundled && !app.backgroundLaunch && !workspace.petOnly {
		openWorkspace()
	}
}

// 只有初次配对或本机配对已撤销才接受。桌宠的令牌由 Go 保存，不交给主窗口。
func canPairHere() bool {
	if os.Getenv("XUANWU_PAIR") != "" || os.Getenv("XUANWU_HUB") != "" || workspace.petOnly {
		return false
	}
	raw, err := os.ReadFile(configPath())
	if os.IsNotExist(err) {
		return true
	}
	var cfg deviceConfig
	return err == nil && json.Unmarshal(raw, &cfg) == nil && cfg.Paired && cfg.Token == ""
}

func (h *Hub) installPair(uri string) bool {
	cfg, ok, err := pairedByCode(uri)
	if err != nil || !ok {
		return false
	}
	u, err := url.Parse(cfg.Hub)
	if err != nil || !thisMachine(u.Hostname()) {
		return false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.cfg.Token != "" || !canPairHere() || saveConfig(cfg) != nil {
		return false
	}
	h.cfg = cfg
	return true
}
