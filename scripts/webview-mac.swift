// 用 macOS 自带的 WKWebView、与应用相同的 zero:// 协议加载 frontend/dist,跑 webview-probe.js。
// 用法:swift scripts/webview-mac.swift frontend/dist scripts/webview-probe.js
import AppKit
import WebKit

let dist = URL(fileURLWithPath: CommandLine.arguments[1])
let probe = try! String(contentsOfFile: CommandLine.arguments[2], encoding: .utf8)
let types = ["html": "text/html", "js": "text/javascript", "css": "text/css", "woff2": "font/woff2", "json": "application/json", "jpg": "image/jpeg", "png": "image/png"]

final class Files: NSObject, WKURLSchemeHandler {
  func webView(_ w: WKWebView, start t: WKURLSchemeTask) {
    let u = t.request.url!
    let f = dist.appendingPathComponent(u.path)
    guard let d = try? Data(contentsOf: f) else { t.didFailWithError(URLError(.fileDoesNotExist)); return }
    // 与宿主一致:不带状态码的 NSURLResponse
    t.didReceive(URLResponse(url: u, mimeType: types[f.pathExtension] ?? "application/octet-stream", expectedContentLength: d.count, textEncodingName: "utf-8"))
    t.didReceive(d)
    t.didFinish()
  }
  func webView(_ w: WKWebView, stop t: WKURLSchemeTask) {}
}
final class Nav: NSObject, WKNavigationDelegate {
  func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
    w.callAsyncJavaScript(probe, arguments: [:], in: nil, in: .page) { r in
      switch r {
      case .success(let v):
        let s = v as? String ?? ""
        print(s)
        let ok = ["\"worker\":\"ready", "\"kernel\":true", "\"legal\":true", "\"images\":true"].allSatisfy { s.contains($0) }
        guard let shot = ProcessInfo.processInfo.environment["SHOT"] else { exit(ok ? 0 : 1) }
        w.takeSnapshot(with: nil) { img, e in      // 真 WebKit 画出来的样子,留给人看
          if let t = img?.tiffRepresentation, let png = NSBitmapImageRep(data: t)?.representation(using: .png, properties: [:]) {
            try? png.write(to: URL(fileURLWithPath: shot))
          } else { print("截图没有拍到:\(String(describing: e))") }
          exit(ok ? 0 : 1)
        }
      case .failure(let e): print("✗ \(e)"); exit(1)
      }
    }
  }
  func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { print("✗ \(e)"); exit(1) }
  func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { print("✗ \(e)"); exit(1) }
}
let app = NSApplication.shared
let cfg = WKWebViewConfiguration()
let files = Files(), nav = Nav()
cfg.setURLSchemeHandler(files, forURLScheme: "zero")
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1200, height: 896), configuration: cfg)
view.navigationDelegate = nav
let win = NSWindow(contentRect: view.frame, styleMask: [.titled], backing: .buffered, defer: false)
win.contentView = view
win.orderFrontRegardless()
view.load(URLRequest(url: URL(string: "zero://app/index.html")!))
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { print("✗ 60 秒没有结果"); exit(1) }
app.run()
