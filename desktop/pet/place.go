package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

// 宠物在窗口里的位置。平时在右下角，卡片在它上方；
// 靠近屏幕上沿（macOS 不让窗口越过菜单栏）时宠物放到窗口顶部、卡片在下方；靠近左沿时宠物在左、卡片在右。
const (
	petSize   = 108
	padTop    = 8
	padBottom = 6
	padSide   = 10
)

// Layout 告诉页面卡片放在宠物哪一边。
type Layout struct {
	Below bool `json:"below"`
	Right bool `json:"right"`
}

// LayoutEvent 布局变了（拖到屏幕边上）。
var LayoutEvent = mygo.NewEvent[Layout]("layout")

func petOffset(l Layout) (int, int) {
	x, y := winWidth-padSide-petSize, winHeight-padBottom-petSize
	if l.Right {
		x = padSide
	}
	if l.Below {
		y = padTop
	}
	return x, y
}

// placePet 把宠物放到屏幕坐标 (px, py)（宠物左上角），挑一个卡片放得下的布局，再摆窗口。
func placePet(px, py int) Layout {
	d := mygo.Screen.DisplayNearestPoint(mygo.Point{X: px + petSize/2, Y: py + petSize/2})
	a := d.WorkArea
	if a.Width > 0 && a.Height > 0 {
		px = clamp(px, a.X, a.X+a.Width-petSize)
		py = clamp(py, a.Y, a.Y+a.Height-petSize)
	}
	nx, ny := petOffset(Layout{})
	l := Layout{Below: py-ny < a.Y, Right: px-nx < a.X}
	ox, oy := petOffset(l)
	app.win.SetPosition(px-ox, py-oy)
	settle.mu.Lock()
	settle.placed = mygo.Point{X: px - ox, Y: py - oy}
	settle.mu.Unlock()
	app.mu.Lock()
	changed := app.layout != l
	app.layout = l
	app.pet = mygo.Point{X: px, Y: py}
	app.mu.Unlock()
	if changed {
		_ = LayoutEvent.Emit(app.win, l)
	}
	return l
}

func clamp(v, lo, hi int) int {
	if hi < lo {
		return lo
	}
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// PetPosition 宠物左上角的屏幕坐标，拖动开始时取。
func (Pet) PetPosition() mygo.Point {
	app.mu.Lock()
	defer app.mu.Unlock()
	return app.pet
}

// MovePet 拖动中移动宠物，可以拖到任意显示器、屏幕任何角落。
func (Pet) MovePet(x, y int) Layout { return placePet(x, y) }

// CurrentLayout 页面启动时取一次。
func (Pet) CurrentLayout() Layout {
	app.mu.Lock()
	defer app.mu.Unlock()
	return app.layout
}

// SavePosition 拖动结束后记住宠物的位置。
func (Pet) SavePosition() {
	app.mu.Lock()
	p := app.pet
	app.returnHome = nil
	app.mu.Unlock()
	_ = os.MkdirAll(configDir(), 0o700)
	data, _ := json.Marshal(savedPosition{Pet: &p})
	_ = os.WriteFile(positionPath(), data, 0o600)
}

type savedPosition struct {
	Pet *mygo.Point `json:"pet,omitempty"`
	// 第一版记的是窗口左上角。
	X int `json:"X"`
	Y int `json:"Y"`
}

func positionPath() string { return filepath.Join(configDir(), "position.json") }

// loadPetPosition 上次宠物的位置；所在的显示器已经拔掉了就不用它。
func loadPetPosition() (mygo.Point, bool) {
	data, err := os.ReadFile(positionPath())
	if err != nil {
		return mygo.Point{}, false
	}
	var s savedPosition
	if json.Unmarshal(data, &s) != nil {
		return mygo.Point{}, false
	}
	p := mygo.Point{}
	if s.Pet != nil {
		p = *s.Pet
	} else {
		ox, oy := petOffset(Layout{})
		p = mygo.Point{X: s.X + ox, Y: s.Y + oy}
	}
	for _, d := range mygo.Screen.Displays() {
		b := d.Bounds
		cx, cy := p.X+petSize/2, p.Y+petSize/2
		if cx >= b.X && cx < b.X+b.Width && cy >= b.Y && cy < b.Y+b.Height {
			return p, true
		}
	}
	return mygo.Point{}, false
}

// cornerPet 屏幕右下角（光标所在的显示器）。
func cornerPet() mygo.Point {
	d := mygo.Screen.DisplayNearestPoint(mygo.Screen.CursorScreenPoint())
	a := d.WorkArea
	return mygo.Point{X: a.X + a.Width - petSize - 34, Y: a.Y + a.Height - petSize - 30}
}

// NativeDrag Linux 上由窗口管理器拖窗口（自己一下下摆窗口在 X11 上会闪、跟不上鼠标）；
// 松手后按宠物停下的位置重新摆窗口、定卡片朝向。macOS 的原生拖动会吞掉点击，仍由页面自己拖。
func (Pet) NativeDrag() bool { return runtime.GOOS == "linux" }

var settle struct {
	mu     sync.Mutex
	placed mygo.Point // 最近一次自己摆的窗口位置：它引起的移动不算拖动
	timer  *time.Timer
}

// watchNativeDrag 窗口被系统拖动后，停稳 400ms 再收尾。
func watchNativeDrag() {
	if runtime.GOOS != "linux" {
		return
	}
	app.win.OnMove(func() {
		settle.mu.Lock()
		defer settle.mu.Unlock()
		if settle.timer != nil {
			settle.timer.Stop()
		}
		settle.timer = time.AfterFunc(400*time.Millisecond, settleNativeDrag)
	})
}

func settleNativeDrag() {
	x, y := app.win.Position()
	settle.mu.Lock()
	ours := settle.placed == mygo.Point{X: x, Y: y}
	settle.mu.Unlock()
	if ours {
		return
	}
	app.mu.Lock()
	ox, oy := petOffset(app.layout)
	app.mu.Unlock()
	placePet(x+ox, y+oy)
	Pet{}.SavePosition()
}
