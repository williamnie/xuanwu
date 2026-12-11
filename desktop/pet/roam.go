package main

import (
	"encoding/json"
	"math"
	"math/rand/v2"
	"os"
	"path/filepath"
	"time"

	"github.com/egoist/mygo"
)

// WalkState 告诉页面宠物此刻是否在走路以及朝向，用来驱动走路摇摆动画与左右翻转。
type WalkState struct {
	Walking    bool `json:"walking"`
	FacingLeft bool `json:"facingLeft"`
}

var (
	// RoamEvent 自由巡游开关变化。
	RoamEvent = mygo.NewEvent[bool]("roam")
	// WalkEvent 巡游移动状态变化（走路/停步与朝向）。
	WalkEvent = mygo.NewEvent[WalkState]("walk")
)

type savedRoam struct {
	Enabled bool `json:"enabled"`
}

func roamPath() string { return filepath.Join(configDir(), "roam.json") }

func loadRoamEnabled() bool {
	data, err := os.ReadFile(roamPath())
	if err != nil {
		return true // 首次默认开启自由巡游，可在菜单栏或面板随时关闭
	}
	var s savedRoam
	if json.Unmarshal(data, &s) != nil {
		return true
	}
	return s.Enabled
}

func saveRoamEnabled(v bool) {
	_ = os.MkdirAll(configDir(), 0o700)
	data, _ := json.Marshal(savedRoam{Enabled: v})
	_ = os.WriteFile(roamPath(), data, 0o600)
}

// IsRoaming 页面启动时查询是否开启了自由巡游。
func (Pet) IsRoaming() bool {
	app.mu.Lock()
	defer app.mu.Unlock()
	return app.roam
}

// SetRoaming 切换自由巡游开关并同步托盘菜单。
func (Pet) SetRoaming(enabled bool) bool {
	app.mu.Lock()
	changed := app.roam != enabled
	app.roam = enabled
	item := app.roamItem
	app.mu.Unlock()

	saveRoamEnabled(enabled)
	if item != nil {
		item.SetChecked(enabled)
	}
	if changed && app.win != nil {
		_ = RoamEvent.Emit(app.win, enabled)
		if !enabled {
			setWalkState(false, false, false)
		}
	}
	return enabled
}

// SetRoamPaused 页面在气泡弹出、面板打开、拖动或鼠标悬停时暂停巡游，避免点不中宠物。
func (Pet) SetRoamPaused(paused bool) {
	app.mu.Lock()
	app.roamPaused = paused
	app.mu.Unlock()
	if paused {
		setWalkState(false, false, false)
	}
}

func setWalkState(walking, facingLeft, updateFacing bool) {
	app.mu.Lock()
	next := app.walk
	next.Walking = walking
	if updateFacing {
		next.FacingLeft = facingLeft
	}
	changed := next != app.walk
	app.walk = next
	win := app.win
	app.mu.Unlock()
	if changed && win != nil {
		_ = WalkEvent.Emit(win, next)
	}
}

func canRoamNow() bool {
	app.mu.Lock()
	ok := app.roam && !app.roamPaused && app.conn.State != "away"
	win := app.win
	app.mu.Unlock()
	if !ok || win == nil {
		return false
	}
	return win.IsVisible()
}

// roamLoop 在当前显示器工作区内自然漫步：走一段 -> 歇几秒 -> 换个方向继续走。
func roamLoop() {
	time.Sleep(2200 * time.Millisecond)
	for {
		if !canRoamNow() {
			setWalkState(false, false, false)
			time.Sleep(400 * time.Millisecond)
			continue
		}

		app.mu.Lock()
		cur := app.pet
		app.mu.Unlock()

		target, ok := pickRoamTarget(cur)
		if !ok {
			time.Sleep(2 * time.Second)
			continue
		}

		dx := float64(target.X - cur.X)
		dy := float64(target.Y - cur.Y)
		dist := math.Hypot(dx, dy)
		if dist < 24 {
			time.Sleep(1500 * time.Millisecond)
			continue
		}

		// 根据水平位移决定朝向（纯竖直移动时保持上次朝向）
		if math.Abs(dx) > 12 {
			setWalkState(true, dx < 0, true)
		} else {
			setWalkState(true, false, false)
		}

		// 巡游速度 85~115 px/s，约 30fps 平滑移动
		speed := 85.0 + rand.Float64()*30.0
		const stepInterval = 33 * time.Millisecond
		totalSteps := int(math.Max(12, math.Round((dist/speed)/stepInterval.Seconds())))

		completed := true
		for step := 1; step <= totalSteps; step++ {
			if !canRoamNow() {
				completed = false
				break
			}
			// 轻柔缓入缓出，起步和停步更自然
			t := float64(step) / float64(totalSteps)
			ease := t * t * (3 - 2*t)
			nx := cur.X + int(math.Round(dx*ease))
			ny := cur.Y + int(math.Round(dy*ease))
			placePet(nx, ny)
			time.Sleep(stepInterval)
		}

		setWalkState(false, false, false)
		if !completed {
			time.Sleep(400 * time.Millisecond)
			continue
		}

		// 走完一段停下来歇 2.5~6.5 秒，期间随时响应暂停
		restMs := 2500 + rand.IntN(4000)
		for waited := 0; waited < restMs; waited += 250 {
			if !canRoamNow() {
				break
			}
			time.Sleep(250 * time.Millisecond)
		}
	}
}

func pickRoamTarget(cur mygo.Point) (mygo.Point, bool) {
	d := mygo.Screen.DisplayNearestPoint(mygo.Point{X: cur.X + petSize/2, Y: cur.Y + petSize/2})
	a := d.WorkArea
	if a.Width <= petSize+40 || a.Height <= petSize+40 {
		return mygo.Point{}, false
	}
	const margin = 20
	minX := a.X + margin
	maxX := a.X + a.Width - petSize - margin
	minY := a.Y + margin
	maxY := a.Y + a.Height - petSize - margin
	if maxX <= minX || maxY <= minY {
		return mygo.Point{}, false
	}

	// 尝试挑一个距离适中（180~580px）的目标点，让宠物在全屏范围自然漫步
	for i := 0; i < 8; i++ {
		angle := rand.Float64() * 2 * math.Pi
		dist := 180.0 + rand.Float64()*400.0
		tx := clamp(cur.X+int(math.Round(math.Cos(angle)*dist)), minX, maxX)
		ty := clamp(cur.Y+int(math.Round(math.Sin(angle)*dist)), minY, maxY)
		if math.Hypot(float64(tx-cur.X), float64(ty-cur.Y)) >= 120 {
			return mygo.Point{X: tx, Y: ty}, true
		}
	}
	return mygo.Point{
		X: minX + rand.IntN(maxX-minX+1),
		Y: minY + rand.IntN(maxY-minY+1),
	}, true
}

// CursorStep 供消息提醒使用。每步重新读取光标，给点击目标留出空隙。
type CursorStep struct {
	Arrived bool `json:"arrived"`
	Left    bool `json:"left"`
}

// RememberReturnHome 记录宠物主动走向光标前的位置；若已有记录（如连续提醒）则保留最初的原位。
func (Pet) RememberReturnHome() {
	app.mu.Lock()
	defer app.mu.Unlock()
	if app.returnHome == nil {
		p := app.pet
		app.returnHome = &p
	}
}

// ClearReturnHome 清除已记录的原位。
func (Pet) ClearReturnHome() {
	app.mu.Lock()
	app.returnHome = nil
	app.mu.Unlock()
}

func stepToward(target mygo.Point, secondsLeft float64) CursorStep {
	cur := (Pet{}).PetPosition()
	dx, dy := float64(target.X-cur.X), float64(target.Y-cur.Y)
	dist := math.Hypot(dx, dy)
	if dist < 2 {
		return CursorStep{Arrived: true}
	}
	// 短距离慢走，跨屏时适当加速。限制单步位移，避免光标突然跳动时瞬移。
	step := math.Min(dist, math.Min(36, math.Max(5, dist*0.04/math.Max(secondsLeft, 0.04))))
	placePet(cur.X+int(math.Round(dx*step/dist)), cur.Y+int(math.Round(dy*step/dist)))
	return CursorStep{Arrived: step == dist, Left: dx < 0}
}

func (Pet) StepTowardCursor(secondsLeft float64) CursorStep {
	if !app.win.IsVisible() || (Pet{}).IsQuiet() {
		return CursorStep{Arrived: true}
	}
	p := mygo.Screen.CursorScreenPoint()
	a := mygo.Screen.DisplayNearestPoint(p).WorkArea
	if a.Width < petSize || a.Height < petSize {
		return CursorStep{Arrived: true}
	}
	x := p.X + 36
	if x+petSize > a.X+a.Width {
		x = p.X - petSize - 36
	}
	x = clamp(x, a.X, a.X+a.Width-petSize)
	y := clamp(p.Y-petSize/2, a.Y, a.Y+a.Height-petSize)
	return stepToward(mygo.Point{X: x, Y: y}, secondsLeft)
}

// StepTowardHome 让宠物走回 RememberReturnHome 记录的原位，到达后清除记录。
func (Pet) StepTowardHome(secondsLeft float64) CursorStep {
	if app.win == nil || !app.win.IsVisible() {
		return CursorStep{Arrived: true}
	}
	app.mu.Lock()
	home := app.returnHome
	app.mu.Unlock()
	if home == nil {
		return CursorStep{Arrived: true}
	}
	target := *home
	a := mygo.Screen.DisplayNearestPoint(mygo.Point{X: target.X + petSize/2, Y: target.Y + petSize/2}).WorkArea
	if a.Width >= petSize && a.Height >= petSize {
		target.X = clamp(target.X, a.X, a.X+a.Width-petSize)
		target.Y = clamp(target.Y, a.Y, a.Y+a.Height-petSize)
	}
	res := stepToward(target, secondsLeft)
	if res.Arrived {
		app.mu.Lock()
		app.returnHome = nil
		app.mu.Unlock()
	}
	return res
}
