// 在目标卷上备好新版，更新时原子交换 Contents，保留 Finder 和 Dock 记住的 .app 目录。
import Foundation

let fm = FileManager.default
let paths = CommandLine.arguments.dropFirst().map { URL(fileURLWithPath: $0, isDirectory: true) }
let source = paths[0]
let system = paths[1].appendingPathComponent("玄武.app")
let user = paths[2].appendingPathComponent("玄武.app")
let target = [system, user].first { fm.fileExists(atPath: $0.path) }
    ?? (fm.isWritableFile(atPath: paths[1].path) ? system : user)

func install() throws {
    let parent = target.deletingLastPathComponent()
    try fm.createDirectory(at: parent, withIntermediateDirectories: true)
    let stage = parent.appendingPathComponent(".xuanwu-\(UUID().uuidString)")
    defer { try? fm.removeItem(at: stage) }
    try fm.copyItem(at: source, to: stage)
    if fm.fileExists(atPath: target.path) {
        let info = target.appendingPathComponent("Contents/Info.plist")
        guard try target.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false,
              NSDictionary(contentsOf: info)?["CFBundleIdentifier"] as? String == "dev.xuanwu.pet" else {
            throw CocoaError(.fileWriteFileExists)
        }
        let old = target.appendingPathComponent("Contents").path
        let new = stage.appendingPathComponent("Contents").path
        guard renamex_np(new, old, UInt32(RENAME_SWAP)) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
    } else {
        try fm.moveItem(at: stage, to: target)
    }
}

do {
    try install()
    print(target.path)
} catch {
    fputs("无法更新 \(target.path)，请检查同名应用和写入权限。\(error.localizedDescription)\n", stderr)
    exit(1)
}
