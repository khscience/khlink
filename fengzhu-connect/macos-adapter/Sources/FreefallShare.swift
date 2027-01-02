import AppKit
import ImageIO

// Decode Freefall's existing frame in memory. Never take a second screenshot
// (the user may be sharing a single window) or enlarge a low resolution frame.
func freefallThumbnail(_ encoded: String, edge: Int) -> String? {
    guard encoded.utf8.count <= 4_000_000, let data = Data(base64Encoded: encoded),
          let source = CGImageSourceCreateWithData(data as CFData, nil),
          CGImageSourceGetType(source) as String? == "public.jpeg",
          let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = info[kCGImagePropertyPixelWidth] as? Int,
          let height = info[kCGImagePropertyPixelHeight] as? Int,
          (1...16384).contains(width), (1...16384).contains(height),
          width * height <= 40_000_000 else { return nil }
    // Android accepts up to six encrypted pieces for the two high-resolution presets.
    let budget = [2560, 3840].contains(edge) ? 6 * 270000 : 270000
    var size = min(max(1, edge), max(width, height), 3840)
    while size > 0 {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: size
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
            else { return nil }
        for quality in [0.82, 0.61, 0.43] {
            let result = NSMutableData()
            guard let encoder = CGImageDestinationCreateWithData(result, "public.jpeg" as CFString, 1, nil)
                else { return nil }
            CGImageDestinationAddImage(encoder, image,
                [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            if CGImageDestinationFinalize(encoder), result.length <= budget {
                return (result as Data).base64EncodedString()
            }
        }
        if size <= 640 { break }
        size = size * 2 / 3
    }
    return nil
}

private final class FreefallConsent: NSObject {
    let app: NSRunningApplication
    let parent = getppid()
    var panel: NSPanel?
    var timer: Timer?

    init(_ app: NSRunningApplication) { self.app = app }

    func valid() -> Bool {
        parent > 1 && getppid() == parent && !app.isTerminated && isScreenLocked() == false
    }

    @objc func stop() {
        writeStdoutLine("closed")
        exit(0)
    }

    func run(code: String) {
        guard valid() else { stop(); return }
        let alert = NSAlert()
        alert.messageText = "允许手机连接 Freefall？  \(code)"
        // Keep the original response format for connectors predating question support.
        let questions = ProcessInfo.processInfo.environment["KHLINK_FREEFALL_QUESTIONS"] == "1"
        let scope = questions ? "手机还能看到本次提交的任务提出的问题。" : ""
        alert.informativeText = """
        仅在手机显示相同数字时允许。手机将看到 Freefall 共享的应用或整个屏幕，并能提交指令。\(scope)画面和指令可能发给你的模型服务。

        选择与 Freefall 当前模式相同的选项。演练不会点击或输入，后台会实际操作电脑。断开仅结束共享，已提交的任务请在 Freefall 里停止。
        """
        alert.showsSuppressionButton = true
        alert.suppressionButton?.title = "仅本次允许手机在 Mac 上听写（本机 Whisper，端口 8178）"
        alert.suppressionButton?.state = .off
        alert.addButton(withTitle: "拒绝").keyEquivalent = "\r"
        alert.addButton(withTitle: "仅演练")
        alert.addButton(withTitle: "允许后台操作")
        timer = Timer(timeInterval: 0.45, repeats: true) { [weak self] _ in
            if let self, !self.valid() { self.stop() }
        }
        RunLoop.main.add(timer!, forMode: .common)
        writeStdoutLine("pending")
        NSApp.activate(ignoringOtherApps: true)
        let answer = alert.runModal()
        guard valid(), answer == .alertSecondButtonReturn || answer == .alertThirdButtonReturn
            else { stop(); return }
        let background = answer == .alertThirdButtonReturn
        let bounds = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 800, height: 600)
        let p = NSPanel(contentRect: NSRect(x: bounds.maxX - 215, y: bounds.maxY - 47, width: 200, height: 34),
                        styleMask: [.nonactivatingPanel, .borderless], backing: .buffered, defer: false)
        p.level = .floating
        p.hidesOnDeactivate = false
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        p.isMovableByWindowBackground = true
        let end = NSButton(title: background ? "Freefall 后台 · 断开共享" : "Freefall 演练 · 断开共享",
                           target: self, action: #selector(stop))
        end.frame = NSRect(x: 2, y: 1, width: 196, height: 32)
        p.contentView?.addSubview(end)
        p.orderFrontRegardless()
        panel = p
        let mode = background ? "background" : "dry-run"
        let dictate = alert.suppressionButton?.state == .on
        writeStdoutLine(mode + (dictate ? "+dictation" : "") + (questions ? "+questions" : ""))
        DispatchQueue.global(qos: .userInitiated).async {
            while let line = readLine() {
                let response: String? = autoreleasepool {
                    if line == "check" { return "ok" }
                    let fields = line.split(separator: " ", maxSplits: 1)
                    guard fields.count == 2, let edge = Int(fields[0]) else { return nil }
                    return freefallThumbnail(String(fields[1]), edge: edge)
                }
                guard let response else { break }
                DispatchQueue.main.sync {
                    guard self.valid() else { self.stop(); return }
                    writeStdoutLine(response)
                }
            }
            DispatchQueue.main.async { self.stop() }
        }
    }
}

func runFreefallShare(code: String) {
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: "ai.freefall.app")
    guard apps.count == 1, let app = apps.first, code.range(of: "^[0-9]{6}$", options: .regularExpression) != nil
        else { writeStdoutLine("unavailable"); return }
    let consent = FreefallConsent(app)
    let application = NSApplication.shared
    application.setActivationPolicy(.accessory)
    DispatchQueue.main.async { consent.run(code: code) }
    withExtendedLifetime(consent) { application.run() }
}
