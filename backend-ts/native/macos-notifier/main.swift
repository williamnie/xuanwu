// 玄武在 macOS 上的通知程序：用玄武自己的名字和图标申请通知权限、弹通知，点通知打开对应网页。
// 不常驻：玄武进程每次用 `open` 启动它，从请求目录读 request.json，把结果写进 result.json 后退出；
// 通知被点时由系统重新拉起（没有 --request 参数），打开通知里带的地址后退出。
import AppKit
import UserNotifications

struct NoticeRequest: Decodable {
  let command: String
  let title: String?
  let body: String?
  let url: String?
}

final class Notifier: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  private let center = UNUserNotificationCenter.current()
  private var directory: URL?

  func applicationWillFinishLaunching(_ notification: Notification) {
    // 必须在启动完成前设好，否则拉起本程序的那次点击会丢。
    center.delegate = self
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    let arguments = CommandLine.arguments
    guard let index = arguments.firstIndex(of: "--request"), index + 1 < arguments.count else {
      quit(after: 10)
      return
    }
    let directory = URL(fileURLWithPath: arguments[index + 1], isDirectory: true)
    self.directory = directory
    guard let data = try? Data(contentsOf: directory.appendingPathComponent("request.json")),
          let request = try? JSONDecoder().decode(NoticeRequest.self, from: data) else {
      finish("failed", "unreadable request")
      return
    }
    center.getNotificationSettings { settings in
      DispatchQueue.main.async { self.handle(request, settings) }
    }
  }

  private func handle(_ request: NoticeRequest, _ settings: UNNotificationSettings) {
    switch settings.authorizationStatus {
    case .denied:
      finish("denied")
    case .notDetermined:
      if request.command == "status" { finish("undetermined") } else { ask(request) }
    default:
      // 允许了通知但样式选「无」时只进通知中心，不弹横幅，同样要提醒用户去开。
      let visible = settings.alertSetting == .enabled && settings.alertStyle != .none
      if request.command == "status" { finish(visible ? "ok" : "denied") } else { post(request, visible ? "ok" : "denied") }
    }
  }

  /// 第一次用：系统弹出授权提示。用户可能过一会儿才点，先回「在问」，点了允许再把这条弹出来。
  private func ask(_ request: NoticeRequest) {
    var answered = false
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { if !answered { self.write("asking") } }
    center.requestAuthorization(options: [.alert]) { granted, error in
      DispatchQueue.main.async {
        answered = true
        if granted { self.post(request, "ok") } else if let error { self.finish("failed", error.localizedDescription) } else { self.finish("denied") }
      }
    }
    quit(after: 300)
  }

  private func post(_ request: NoticeRequest, _ state: String) {
    let content = UNMutableNotificationContent()
    content.title = request.title ?? ""
    content.body = request.body ?? ""
    if let url = request.url { content.userInfo = ["url": url] }
    center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) { error in
      DispatchQueue.main.async {
        if let error { self.finish("failed", error.localizedDescription) } else { self.finish(state) }
      }
    }
  }

  private func write(_ state: String, _ detail: String = "") {
    guard let directory, let data = try? JSONSerialization.data(withJSONObject: ["state": state, "detail": detail]) else { return }
    try? data.write(to: directory.appendingPathComponent("result.json"), options: .atomic)
  }

  private func finish(_ state: String, _ detail: String = "") {
    write(state, detail)
    // 留一点时间给 willPresent 回调，立刻退出会丢横幅。
    quit(after: 2)
  }

  private func quit(after seconds: Double) {
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { NSApp.terminate(nil) }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                              withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    completionHandler([.banner, .list])
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                              withCompletionHandler completionHandler: @escaping () -> Void) {
    if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
       let text = response.notification.request.content.userInfo["url"] as? String,
       let url = URL(string: text), url.scheme == "http" || url.scheme == "https" {
      NSWorkspace.shared.open(url)
    }
    completionHandler()
    if directory == nil { quit(after: 1) }
  }
}

let notifier = Notifier()
NSApplication.shared.delegate = notifier
NSApplication.shared.setActivationPolicy(.accessory)
NSApplication.shared.run()
