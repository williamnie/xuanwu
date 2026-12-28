package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"math"
)

// 菜单栏使用和工作台一致的龟甲标志。按 2 倍尺寸绘制黑色模板，明暗由系统处理。
func trayIcon() []byte {
	const size = 36
	img := image.NewNRGBA(image.Rect(0, 0, size, size))
	// 在六个扇区内分别算两条边和连接线的距离，用子像素覆盖率平滑边缘。
	inside := func(x, y float64) bool {
		r := math.Hypot(x, y)
		if r <= 2.35 {
			return true
		}
		const slice = math.Pi / 3
		theta := math.Remainder(math.Atan2(y, x), slice)
		a, b := r*math.Cos(theta), r*math.Abs(math.Sin(theta))
		for _, radius := range []float64{16, 6.6} {
			if math.Abs(a-radius*math.Sqrt(3)/2) < 1.1 && b <= radius/2+0.55 {
				return true
			}
		}
		return r >= 6.6 && r <= 16 && math.Abs(r*math.Sin(slice/2-math.Abs(theta))) < 1
	}
	for y := range size {
		for x := range size {
			hits := 0
			for i := range 4 {
				for j := range 4 {
					if inside(float64(x-size/2)+(float64(i)+.5)/4, float64(y-size/2)+(float64(j)+.5)/4) {
						hits++
					}
				}
			}
			img.SetNRGBA(x, y, color.NRGBA{A: uint8(255 * hits / 16)})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}
