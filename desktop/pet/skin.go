package main

import (
	"encoding/json"
	"os"
	"path/filepath"

	"github.com/egoist/mygo"
)

type petSkinOption struct {
	ID    string
	Label string
}

const defaultSkinID = "turtle-cyber"

var petSkins = []petSkinOption{
	{ID: "turtle-cyber", Label: "玄武机甲龟"},
	{ID: "turtle-pixel", Label: "像素小龟"},
	{ID: "turtle-chibi", Label: "贴纸小龟"},
	{ID: "cat-pixel", Label: "像素玄猫"},
	{ID: "terminal-bot", Label: "迷你终端"},
	{ID: "spirit-ghost", Label: "耳机幽灵"},
}

// SkinEvent 菜单栏或页面切换桌宠形象时广播给页面。
var SkinEvent = mygo.NewEvent[string]("skin")

// OpenSkinPicker 菜单栏点「预览全部桌宠…」时弹出面板并展开预览器。
var OpenSkinPicker = mygo.NewEvent[bool]("openSkinPicker")

type savedSkin struct {
	Skin string `json:"skin"`
}

func skinPath() string { return filepath.Join(configDir(), "skin.json") }

func normalizeSkin(id string) string {
	for _, s := range petSkins {
		if s.ID == id {
			return id
		}
	}
	return defaultSkinID
}

func loadSkin() string {
	data, err := os.ReadFile(skinPath())
	if err != nil {
		return defaultSkinID
	}
	var s savedSkin
	if json.Unmarshal(data, &s) != nil {
		return defaultSkinID
	}
	return normalizeSkin(s.Skin)
}

func saveSkin(id string) {
	_ = os.MkdirAll(configDir(), 0o700)
	data, _ := json.Marshal(savedSkin{Skin: id})
	_ = os.WriteFile(skinPath(), data, 0o600)
}

// Skin 页面启动时获取当前桌宠形象 ID。
func (Pet) Skin() string {
	app.mu.Lock()
	defer app.mu.Unlock()
	if app.skin == "" {
		app.skin = loadSkin()
	}
	return app.skin
}

// SetSkin 切换并记住桌宠形象，同时同步菜单栏单选状态。
func (Pet) SetSkin(id string) string {
	id = normalizeSkin(id)
	app.mu.Lock()
	changed := app.skin != id
	app.skin = id
	items := app.skinItems
	app.mu.Unlock()

	saveSkin(id)
	for skinID, item := range items {
		item.SetChecked(skinID == id)
	}
	if changed && app.win != nil {
		_ = SkinEvent.Emit(app.win, id)
	}
	return id
}

func loadSkinMenuIcon(id string) *mygo.MenuIcon {
	data, err := webFiles.ReadFile("web/pets/" + id + ".png")
	if err != nil {
		return nil
	}
	icon, err := mygo.NewMenuIcon(data, false)
	if err != nil {
		return nil
	}
	return icon
}

func buildSkinSubmenu() []*mygo.MenuItem {
	current := Pet{}.Skin()
	items := make([]*mygo.MenuItem, 0, len(petSkins)+2)
	items = append(items, &mygo.MenuItem{
		Label: "预览全部桌宠…",
		Click: func(*mygo.MenuItem, *mygo.Window) {
			if app.win != nil {
				app.win.Show()
				app.win.Focus()
				_ = OpenSkinPicker.Emit(app.win, true)
			}
		},
	}, mygo.Separator())
	itemMap := make(map[string]*mygo.MenuItem, len(petSkins))
	for _, opt := range petSkins {
		skinID := opt.ID
		mi := &mygo.MenuItem{
			Label:   opt.Label,
			Type:    mygo.MenuItemRadio,
			Checked: skinID == current,
			Icon:    loadSkinMenuIcon(skinID),
			Click: func(*mygo.MenuItem, *mygo.Window) {
				Pet{}.SetSkin(skinID)
			},
		}
		items = append(items, mi)
		itemMap[skinID] = mi
	}
	app.mu.Lock()
	app.skinItems = itemMap
	app.mu.Unlock()
	return items
}
