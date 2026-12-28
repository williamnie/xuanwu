package main

/*
#cgo LDFLAGS: -framework AppKit -framework WebKit
#include <stdint.h>
void xuanwuDragArea(uintptr_t handle);
*/
import "C"
import "github.com/egoist/mygo"

// 主窗口禁止网页使用 MyGo 的特权拖动接口，顶栏和侧栏空白交给 AppKit。
func installDragArea(win *mygo.Window) {
	C.xuanwuDragArea(C.uintptr_t(win.NativeHandle()))
}
