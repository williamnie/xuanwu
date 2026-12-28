package main

import (
	"encoding/json"
	"net/http"
	"sync/atomic"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

// 只把标题、选中项和禁用状态交给系统。菜单回传下标，表单值与提交仍由原控件负责。
type choice struct {
	Label    string `json:"label"`
	Disabled bool   `json:"disabled"`
}
type choiceMenu struct {
	X        int
	Y        int
	Selected int
	Options  []choice
}

func (m choiceMenu) valid() bool {
	if len(m.Options) == 0 || len(m.Options) > 256 || m.Selected < -1 || m.Selected >= len(m.Options) || m.X < 0 || m.Y < 0 || m.X > 32768 || m.Y > 32768 {
		return false
	}
	for _, c := range m.Options {
		if utf8.RuneCountInString(c.Label) > 240 {
			return false
		}
	}
	return true
}

func (m choiceMenu) items(pick func(int)) []*mygo.MenuItem {
	rows := make([]*mygo.MenuItem, len(m.Options))
	for index, c := range m.Options {
		rows[index] = &mygo.MenuItem{Label: c.Label, Type: mygo.MenuItemRadio, Checked: index == m.Selected, Disabled: c.Disabled,
			Click: func(*mygo.MenuItem, *mygo.Window) {
				if !c.Disabled {
					pick(index)
				}
			}}
	}
	return rows
}

var trackingMenu atomic.Bool

func popupChoice(w http.ResponseWriter, r *http.Request, win *mygo.Window) {
	var menu choiceMenu
	if r.Method != http.MethodPost || json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&menu) != nil || !menu.valid() {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if !trackingMenu.CompareAndSwap(false, true) {
		w.WriteHeader(http.StatusConflict)
		return
	}
	defer trackingMenu.Store(false)
	selected := -1
	mygo.RunOnMain(func() {
		if win.IsDestroyed() || !win.IsVisible() || r.Context().Err() != nil {
			return
		}
		mygo.NewMenu(menu.items(func(i int) { selected = i })).PopupAt(win, menu.X, menu.Y)
	})
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(selected)
}
