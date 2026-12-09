package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"math"
)

// trayIcon 菜单栏模板图标（黑色 + 透明，macOS 按菜单栏明暗自动着色）：
// 一只圆背的龟壳，壳上三条纹，外面绕一圈蛇身。
func trayIcon() []byte {
	const size = 36
	img := image.NewNRGBA(image.Rect(0, 0, size, size))
	ink := color.NRGBA{0, 0, 0, 255}
	cx, cy := 18.0, 19.0
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			dx, dy := float64(x)+0.5-cx, float64(y)+0.5-cy
			r := math.Hypot(dx/1.0, dy/0.82)
			// 壳：实心椭圆，中间挖出六边形纹路。
			shell := r <= 11
			seam := shell && (math.Abs(dx) < 1.1 && math.Abs(dy) < 6 ||
				math.Abs(dy-dx*0.55) < 1.0 && math.Abs(dx) > 3 && math.Abs(dx) < 8 ||
				math.Abs(dy+dx*0.55) < 1.0 && math.Abs(dx) > 3 && math.Abs(dx) < 8)
			// 蛇：壳外一圈细环，右上角留个蛇头。
			ring := math.Abs(math.Hypot(dx, dy)-15) < 1.3 && !(dx < -6 && dy > 6)
			head := math.Hypot(dx-10, dy+11) < 2.6
			if shell && !seam || ring || head {
				img.SetNRGBA(x, y, ink)
			}
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}
