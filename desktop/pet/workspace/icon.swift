// 为 macOS 的各个屏幕倍率生成玄武图标，保留 Dock 要求的透明边缘。
import AppKit

let source = NSImage(contentsOfFile: CommandLine.arguments[1])!
let directory = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
for size in [16, 32, 128, 256, 512] {
    for scale in 1...2 {
        let side = size * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let bounds = NSRect(x: 0, y: 0, width: side, height: side)
        let margin = (CGFloat(side) * 0.095).rounded()
        let tile = bounds.insetBy(dx: margin, dy: margin)
        let radius = tile.width * 0.225
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        NSGraphicsContext.current?.imageInterpolation = .high
        NSBezierPath(roundedRect: tile, xRadius: radius, yRadius: radius).addClip()
        source.draw(in: tile)
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        let output = directory.appendingPathComponent("icon_\(size)x\(size)\(suffix).png")
        try bitmap.representation(using: .png, properties: [:])!.write(to: output)
    }
}
