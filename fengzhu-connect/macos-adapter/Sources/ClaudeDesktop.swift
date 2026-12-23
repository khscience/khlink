// Claude desktop (com.anthropic.claudefordesktop) on macOS, driven through
// its window the way scripts/claude-desktop-*.ps1 do on Windows: a session is
// opened by its claude://claude.ai/epitaxy/<local id> link and only touched
// once the page address names it; new tasks use claude://code/new?folder=.
// One JSON result per request in AdapterResponse.payload, with the fields the
// Windows scripts print ({ok, reason, detail?}). It never reads the app's
// sign-in data.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import Foundation

struct CDResult: Encodable {
    var ok: Bool
    var reason: String? = nil
    var mayHaveSent: Bool? = nil
    var sessionId: String? = nil
    var url: String? = nil
    var detail: [String: String]? = nil
    var shown: String? = nil
    var running: Bool? = nil
}

private func cdResponse(_ r: CDResult, controls: [String]? = nil) -> AdapterResponse {
    var resp = r.ok ? makeOk("claude", r.reason ?? "ok", delivery: r.mayHaveSent == false ? "not_sent" : "sent")
        : makeError(r.reason ?? "failed", r.reason ?? "failed", delivery: r.mayHaveSent == true ? "uncertain" : "not_sent")
    if let data = try? jsonEncoder.encode(r) { resp.payload = String(data: data, encoding: .utf8) }
    resp.controls = controls
    return resp
}

private func cdFail(_ reason: String, mayHaveSent: Bool = false) -> AdapterResponse {
    cdResponse(CDResult(ok: false, reason: reason, mayHaveSent: mayHaveSent))
}

private func cdWindow(_ app: NSRunningApplication) -> AXUIElement? {
    let wins = AXHelper.windows(AXHelper.appElement(for: app))
    return wins.max(by: { a, b in
        let fa = AXHelper.frame(a) ?? .zero, fb = AXHelper.frame(b) ?? .zero
        return fa.width * fa.height < fb.width * fb.height
    })
}

private func cdWebAreas(_ window: AXUIElement) -> [AXUIElement] {
    // Do not walk through the page itself: a long conversation has tens of
    // thousands of nodes, and a capped walk then missed the page's own area
    // (its address read as "" while a long reply was streaming, 2026-11-29).
    var out: [AXUIElement] = []
    var stack: [(AXUIElement, Int)] = [(window, 0)]
    var visited = 0
    while let (el, depth) = stack.popLast(), visited < 4000 {
        visited += 1
        if AXHelper.role(el) == "AXWebArea" {
            out.append(el)
            if !AXHelper.urlStr(el).hasPrefix("file:") { continue }
        }
        if depth < 40 { for child in AXHelper.children(el).reversed() { stack.append((child, depth + 1)) } }
    }
    return out
}

private func cdInspect(_ window: AXUIElement, text: Bool, limit: Int) -> [String] {
    var lines: [String] = []
    for area in cdWebAreas(window) { lines.append("AREA url=\(String(AXHelper.urlStr(area).prefix(160)))") }
    AXHelper.walk(window, maxDepth: 90, maxNodes: 40000) { el, depth in
        let role = AXHelper.role(el)
        let label = AXHelper.label(el).replacingOccurrences(of: "\n", with: " ")
        let skip = role == kAXStaticTextRole || role == kAXGroupRole || role == "AXGenericElement" || role.isEmpty
        if !skip || (role == kAXStaticTextRole && text && !label.isEmpty) {
            let f = AXHelper.frame(el) ?? .zero
            var parts = ["d=\(depth)", role]
            let sr = AXHelper.subrole(el); if !sr.isEmpty { parts.append("sr=\(sr)") }
            parts.append("lbl=\(String(label.prefix(90)))")
            parts.append("at=(\(Int(f.minX)),\(Int(f.minY)),\(Int(f.width))x\(Int(f.height)))")
            let url = AXHelper.urlStr(el); if !url.isEmpty { parts.append("url=\(String(url.prefix(120)))") }
            let dom = AXHelper.stringAttr(el, "AXDOMIdentifier"); if !dom.isEmpty { parts.append("dom=\(dom)") }
            let ph = AXHelper.stringAttr(el, "AXPlaceholderValue"); if !ph.isEmpty { parts.append("ph=\(String(ph.prefix(50)))") }
            let v = AXHelper.valueStr(el); if !v.isEmpty && v != label { parts.append("v=\(String(v.prefix(60)))") }
            if !AXHelper.isEnabled(el) { parts.append("disabled") }
            if AXHelper.boolAttr(el, "AXExpanded") == true { parts.append("expanded") }
            if AXHelper.boolAttr(el, "AXSelected") == true { parts.append("selected") }
            lines.append(parts.joined(separator: " | "))
        }
        return lines.count < limit
    }
    return lines
}

// MARK: - Page, composer and buttons

private let cdSessionPattern = try! NSRegularExpression(pattern: "(local_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})")

func cdSessionId(inURL url: String) -> String? {
    guard let m = cdSessionPattern.firstMatch(in: url, range: NSRange(url.startIndex..., in: url)), let r = Range(m.range(at: 1), in: url) else { return nil }
    return String(url[r])
}

/// The app's own page (app://localhost/...), nested in the file:// shell.
private func cdPage(_ window: AXUIElement) -> AXUIElement? {
    cdWebAreas(window).last { AXHelper.urlStr($0).hasPrefix("app://") || AXHelper.urlStr($0).hasPrefix("https://") }
}

private func cdPageURL(_ window: AXUIElement) -> String { cdPage(window).map { AXHelper.urlStr($0) } ?? "" }
private func cdCurrentId(_ window: AXUIElement) -> String? { cdSessionId(inURL: cdPageURL(window)) }

private func cdNorm(_ s: String) -> String {
    s.replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
}

private func cdFindAll(_ root: AXUIElement, maxNodes: Int = 40000, _ match: (AXUIElement, String, String) -> Bool) -> [AXUIElement] {
    var out: [AXUIElement] = []
    AXHelper.walk(root, maxDepth: 90, maxNodes: maxNodes) { el, _ in
        if match(el, AXHelper.role(el), AXHelper.label(el)) { out.append(el) }
        return true
    }
    return out
}

private func cdButtons(_ window: AXUIElement, _ names: [String]) -> [AXUIElement] {
    let wanted = Set(names.map { $0.lowercased() })
    return cdFindAll(window) { _, role, label in
        (role == kAXButtonRole || role == kAXPopUpButtonRole) && wanted.contains(label.trimmingCharacters(in: .whitespaces).lowercased())
    }
}

private func cdComposer(_ window: AXUIElement) -> AXUIElement? {
    let boxes = cdFindAll(window) { _, role, label in
        (role == kAXTextAreaRole || role == kAXTextFieldRole) && label == "Prompt"
    }
    return boxes.max(by: { (AXHelper.frame($0)?.minY ?? 0) < (AXHelper.frame($1)?.minY ?? 0) })
}

private func cdBoxText(_ box: AXUIElement) -> String {
    let v = AXHelper.valueStr(box)
    let ph = AXHelper.stringAttr(box, "AXPlaceholderValue")
    if !ph.isEmpty && v == ph { return "" }
    return v.trimmingCharacters(in: .whitespacesAndNewlines)
}

/// The composer's own button: the one nearest its lower right.
private func cdNear(_ candidates: [AXUIElement], _ box: AXUIElement?) -> AXUIElement? {
    guard let a = box.flatMap({ AXHelper.frame($0) }) else { return candidates.first }
    func distance(_ el: AXUIElement) -> CGFloat {
        guard let f = AXHelper.frame(el) else { return .greatestFiniteMagnitude }
        return hypot(f.midX - a.maxX, f.midY - a.maxY)
    }
    return candidates.filter { distance($0) < 260 }.min { distance($0) < distance($1) }
}

private let cdSendNames = ["Send", "Send message", "Submit", "Start task", "Queue message", "Queue"]
private let cdStopNames = ["Stop", "Stop response", "Stop generating", "Interrupt", "Stop task"]

private func cdSendButton(_ window: AXUIElement, box: AXUIElement?) -> AXUIElement? { cdNear(cdButtons(window, cdSendNames), box) }
private func cdStopButton(_ window: AXUIElement, box: AXUIElement?) -> AXUIElement? { cdNear(cdButtons(window, cdStopNames), box) }

private func cdPressOrClick(_ app: NSRunningApplication, _ window: AXUIElement, _ el: AXUIElement) {
    if AXHelper.press(el) { return }
    guard let f = AXHelper.frame(el) else { return }
    _ = activateAppWindow(app, window: window)
    postLeftClick(at: CGPoint(x: f.midX, y: f.midY))
}

private func cdOpenURL(_ url: String) -> Bool {
    guard let u = URL(string: url) else { return false }
    return onMain { NSWorkspace.shared.open(u) }
}

/// Bring the session up in the window: its address must name it.
private func cdOpen(_ window: AXUIElement, id: String) -> Bool {
    if cdCurrentId(window) == id { return true }
    guard cdOpenURL("claude://claude.ai/epitaxy/\(id)") else { return false }
    for _ in 0..<50 {
        Thread.sleep(forTimeInterval: 0.2)
        if cdCurrentId(window) == id { return true }
    }
    return false
}

private func cdWithFrontRestored<T>(_ app: NSRunningApplication, _ body: () -> T) -> T {
    let previous = frontmostApp()
    defer {
        if let prev = previous, prev.processIdentifier != app.processIdentifier {
            onMain { if #available(macOS 14.0, *) { _ = prev.activate() } else { _ = prev.activate(options: []) } }
        }
    }
    return body()
}

private func cdClear(_ box: AXUIElement) {
    if AXUIElementSetAttributeValue(box, kAXValueAttribute as CFString, "" as CFString) == .success {
        Thread.sleep(forTimeInterval: 0.1)
        if cdBoxText(box).isEmpty { return }
    }
    _ = AXUIElementSetAttributeValue(box, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    postKey(CGKeyCode(kVK_ANSI_A), flags: .maskCommand)
    Thread.sleep(forTimeInterval: 0.05)
    postKey(CGKeyCode(kVK_Delete))
    Thread.sleep(forTimeInterval: 0.15)
}

/// Put text into the composer: set its value, else paste with the window in front.
private func cdSetText(_ app: NSRunningApplication, _ window: AXUIElement, _ box: AXUIElement, _ text: String) -> Bool {
    if AXUIElementSetAttributeValue(box, kAXValueAttribute as CFString, text as CFString) == .success {
        for _ in 0..<6 {
            Thread.sleep(forTimeInterval: 0.1)
            if cdNorm(cdBoxText(box)) == cdNorm(text) { return true }
        }
    }
    guard activateAndFocus(app, window: window, editor: box) else { return false }
    if !cdBoxText(box).isEmpty { cdClear(box) }
    let saved = saveClipboard()
    defer { restoreClipboard(saved) }
    let pb = NSPasteboard.general
    pb.clearContents()
    pb.setString(text, forType: .string)
    postKey(CGKeyCode(kVK_ANSI_V), flags: .maskCommand)
    for _ in 0..<12 {
        Thread.sleep(forTimeInterval: 0.15)
        if cdNorm(cdBoxText(box)) == cdNorm(text) { return true }
    }
    return false
}

private func cdPasteImages(_ app: NSRunningApplication, _ window: AXUIElement, _ box: AXUIElement, _ paths: [String]) -> Bool {
    guard activateAndFocus(app, window: window, editor: box) else { return false }
    let saved = saveClipboard()
    defer { restoreClipboard(saved) }
    for path in paths {
        let pb = NSPasteboard.general
        pb.clearContents()
        if let image = NSImage(contentsOfFile: path) { pb.writeObjects([image]) } else { pb.writeObjects([URL(fileURLWithPath: path) as NSURL]) }
        postKey(CGKeyCode(kVK_ANSI_V), flags: .maskCommand)
        Thread.sleep(forTimeInterval: 0.9)
    }
    return true
}

private func cdTexts(_ root: AXUIElement) -> [String] {
    cdFindAll(root) { _, role, _ in role == kAXStaticTextRole }.map { el in
        let v = AXHelper.valueStr(el); return v.isEmpty ? AXHelper.label(el) : v
    }
}

private func cdRequestObject(_ req: AdapterRequest) -> [String: Any] {
    guard let data = (req.text ?? "").data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
    return obj
}

private func cdStr(_ obj: [String: Any], _ key: String) -> String { (obj[key] as? String) ?? "" }

private func cdWaitComposer(_ window: AXUIElement) -> AXUIElement? {
    for _ in 0..<25 {
        if let box = cdComposer(window) { return box }
        Thread.sleep(forTimeInterval: 0.2)
    }
    return nil
}

// MARK: - send / stop / open

private func cdSend(app: NSRunningApplication, window: AXUIElement, id: String, req: AdapterRequest, transportId: UInt64?, writeLine: (String) -> Void) -> AdapterResponse {
    let text = req.text ?? ""
    let images = (req.attachments ?? []).map { $0.path }
    let hasText = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    if !hasText && images.isEmpty { return cdFail("empty_text") }
    for path in images where !FileManager.default.fileExists(atPath: path) { return cdFail("image_missing") }
    guard cdOpen(window, id: id) else { return cdFail("session_not_shown") }
    guard let composer = cdWaitComposer(window) else { return cdFail("composer_not_found") }
    if !cdBoxText(composer).isEmpty {
        // Only when the phone user chose to clear a draft left on the desktop.
        guard req.steerNow == true else { return cdFail("desktop_draft_present") }
        cdClear(composer)
        if !cdBoxText(composer).isEmpty { return cdFail("desktop_draft_present") }
    }
    return cdWithFrontRestored(app) {
        if hasText && !cdSetText(app, window, composer, text) { cdClear(composer); return cdFail("paste_failed") }
        if !images.isEmpty && !cdPasteImages(app, window, composer, images) { cdClear(composer); return cdFail("image_needs_foreground") }
        var send: AXUIElement?
        for _ in 0..<(images.isEmpty ? 15 : 30) {
            send = cdSendButton(window, box: composer)
            if let s = send, AXHelper.isEnabled(s) { break }
            Thread.sleep(forTimeInterval: 0.15)
        }
        guard let button = send, AXHelper.isEnabled(button) else { cdClear(composer); return cdFail("send_not_ready") }
        guard cdCurrentId(window) == id else { cdClear(composer); return cdFail("session_not_shown") }
        emitWritePhase(transportId, writeLine: writeLine)
        cdPressOrClick(app, window, button)
        for _ in 0..<20 {
            Thread.sleep(forTimeInterval: 0.2)
            if let box = cdComposer(window), cdBoxText(box).isEmpty { return cdResponse(CDResult(ok: true, mayHaveSent: true, sessionId: id)) }
        }
        return cdFail("not_confirmed", mayHaveSent: true)
    }
}

private func cdStop(app: NSRunningApplication, window: AXUIElement, id: String) -> AdapterResponse {
    guard cdOpen(window, id: id) else { return cdFail("session_not_shown") }
    var stop: AXUIElement?
    for _ in 0..<10 { stop = cdStopButton(window, box: cdComposer(window)); if stop != nil { break }; Thread.sleep(forTimeInterval: 0.2) }
    guard let button = stop else { return cdResponse(CDResult(ok: true, reason: "not_running", mayHaveSent: false, sessionId: id)) }
    cdPressOrClick(app, window, button)
    for _ in 0..<25 {
        Thread.sleep(forTimeInterval: 0.2)
        if cdStopButton(window, box: cdComposer(window)) == nil { return cdResponse(CDResult(ok: true, mayHaveSent: true, sessionId: id)) }
    }
    return cdFail("stop_not_confirmed", mayHaveSent: true)
}

// MARK: - new session (claude://code/new?folder=...) and the trust dialog

private func cdTrustButton(_ window: AXUIElement) -> AXUIElement? {
    cdButtons(window, ["Trust workspace", "Trust folder"]).first
}

private func cdTrustShowsFolder(_ window: AXUIElement, _ folder: String) -> Bool {
    if folder.isEmpty { return true }
    let home = NSHomeDirectory()
    let tilde = folder.hasPrefix(home) ? "~" + folder.dropFirst(home.count) : folder
    let name = (folder as NSString).lastPathComponent
    return cdTexts(window).contains { $0.contains(folder) || $0.contains(tilde) || $0.contains(name) }
}

private func cdFolderChip(_ window: AXUIElement) -> String {
    for el in cdFindAll(window, { _, role, label in role == kAXPopUpButtonRole && label.hasPrefix("Folder: ") }) {
        return String(AXHelper.label(el).dropFirst("Folder: ".count))
    }
    return ""
}

/// The chip shows "~/dir", the full path or just the name.
private func cdChipMatches(_ chip: String, _ folder: String) -> Bool {
    if folder.isEmpty { return true }
    let home = NSHomeDirectory()
    let tilde = folder.hasPrefix(home + "/") ? "~" + folder.dropFirst(home.count) : folder
    return chip == folder || chip == tilde || chip == (folder as NSString).lastPathComponent
}

private func cdNew(app: NSRunningApplication, window: AXUIElement, req: AdapterRequest, transportId: UInt64?, writeLine: (String) -> Void) -> AdapterResponse {
    let obj = cdRequestObject(req)
    let text = cdStr(obj, "text")
    let folder = cdStr(obj, "folder")
    let confirmTrust = (obj["confirmTrust"] as? Bool) ?? false
    let images = (req.attachments ?? []).map { $0.path }
    if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && images.isEmpty { return cdFail("empty_text") }
    for path in images where !FileManager.default.fileExists(atPath: path) { return cdFail("image_missing") }
    var isDir: ObjCBool = false
    if !folder.isEmpty && !(FileManager.default.fileExists(atPath: folder, isDirectory: &isDir) && isDir.boolValue) { return cdFail("folder_not_found") }
    func trustRequired() -> AdapterResponse { cdResponse(CDResult(ok: false, reason: "trust_required", mayHaveSent: false, detail: ["folder": folder])) }

    var query = "?source=khlink"
    if !folder.isEmpty {
        var allowed = CharacterSet.urlQueryAllowed; allowed.remove(charactersIn: "&=+?#")
        query = "?folder=" + (folder.addingPercentEncoding(withAllowedCharacters: allowed) ?? folder)
    }
    // An earlier pass may have left the trust prompt up for the phone to confirm.
    if !(confirmTrust && cdTrustButton(window) != nil) {
        guard cdOpenURL("claude://code/new" + query) else { return cdFail("desktop_not_running") }
    }
    var ready = false
    var trustMisses = 0
    for _ in 0..<120 {
        Thread.sleep(forTimeInterval: 0.25)
        if let trust = cdTrustButton(window) {
            if !confirmTrust { return trustRequired() }
            // The dialog keeps its button disabled for a moment after it opens.
            if cdTrustShowsFolder(window, folder) && AXHelper.isEnabled(trust) { cdPressOrClick(app, window, trust); Thread.sleep(forTimeInterval: 0.5); continue }
            trustMisses += 1
            if trustMisses >= 12 { return trustRequired() }
            continue
        }
        // The new-session page: no session in the address, the asked folder on its chip.
        if cdCurrentId(window) == nil, cdComposer(window) != nil, cdChipMatches(cdFolderChip(window), folder) { ready = true; break }
    }
    if cdTrustButton(window) != nil { return trustRequired() }
    guard ready, let box = cdComposer(window) else { return cdFail("new_page_not_open") }
    let draft = cdBoxText(box)
    // The same text left by an earlier try of this very task is sent as it is.
    let same = !draft.isEmpty && images.isEmpty && cdNorm(draft) == cdNorm(text)
    if !draft.isEmpty && !same { return cdFail("desktop_draft_present") }
    return cdWithFrontRestored(app) {
        if !same && !text.isEmpty && !cdSetText(app, window, box, text) { cdClear(box); return cdFail("paste_failed") }
        if !images.isEmpty && !cdPasteImages(app, window, box, images) { cdClear(box); return cdFail("image_needs_foreground") }
        var send: AXUIElement?
        for _ in 0..<30 {
            send = cdSendButton(window, box: box)
            if let s = send, AXHelper.isEnabled(s) { break }
            Thread.sleep(forTimeInterval: 0.2)
        }
        guard let button = send, AXHelper.isEnabled(button) else { return cdFail("send_not_ready") }
        guard cdCurrentId(window) == nil, cdChipMatches(cdFolderChip(window), folder) else { return cdFail("new_page_not_open") }
        emitWritePhase(transportId, writeLine: writeLine)
        cdPressOrClick(app, window, button)
        for _ in 0..<80 {
            Thread.sleep(forTimeInterval: 0.25)
            if let id = cdCurrentId(window) { return cdResponse(CDResult(ok: true, mayHaveSent: true, sessionId: id)) }
        }
        if let b = cdComposer(window), !cdBoxText(b).isEmpty { return cdFail("not_sent") }
        return cdResponse(CDResult(ok: true, reason: "unconfirmed", mayHaveSent: true))
    }
}

private func cdTrust(app: NSRunningApplication, window: AXUIElement, req: AdapterRequest) -> AdapterResponse {
    let obj = cdRequestObject(req)
    let folder = cdStr(obj, "expect")
    guard cdTrustButton(window) != nil else { return cdFail("dialog_not_found") }
    if !cdTrustShowsFolder(window, folder) { return cdFail("dialog_mismatch") }
    for _ in 0..<20 where !(cdTrustButton(window).map { AXHelper.isEnabled($0) } ?? true) { Thread.sleep(forTimeInterval: 0.25) }
    let target = cdStr(obj, "action") == "trust" ? cdTrustButton(window) : cdButtons(window, ["Cancel"]).first
    guard let button = target else { return cdFail("button_not_found") }
    cdPressOrClick(app, window, button)
    for _ in 0..<20 {
        Thread.sleep(forTimeInterval: 0.2)
        if cdTrustButton(window) == nil { return cdResponse(CDResult(ok: true, mayHaveSent: true)) }
    }
    return cdFail("not_applied", mayHaveSent: true)
}

// MARK: - answer: AskUserQuestion pages, tool permission, plan
//
// A question page shows its text, one toggle per option ("<name> <description>"),
// "Other", "Skip" and "Next" ("Submit" on the last page). The text the phone
// showed must be on screen before anything is touched; afterwards the card
// must be gone.

private func cdButtonNamed(_ window: AXUIElement, _ pattern: String) -> AXUIElement? {
    guard let re = try? NSRegularExpression(pattern: pattern) else { return nil }
    return cdFindAll(window) { _, role, label in
        role == kAXButtonRole && re.firstMatch(in: cdNorm(label), range: NSRange(cdNorm(label).startIndex..., in: cdNorm(label))) != nil
    }.first
}

private func cdToggles(_ window: AXUIElement) -> [AXUIElement] {
    cdFindAll(window) { el, role, _ in
        (role == kAXCheckBoxRole && AXHelper.subrole(el) == "AXToggleButton") || role == kAXRadioButtonRole
    }
}

private func cdToggleOn(_ el: AXUIElement) -> Bool { AXHelper.valueStr(el) == "1" || AXHelper.boolAttr(el, "AXSelected") == true }

/// The option's own toggle: its name alone, or followed by its description.
private func cdOptionToggle(_ window: AXUIElement, name: String) -> AXUIElement? {
    let want = cdNorm(name)
    let hits = cdToggles(window).filter { el in let l = cdNorm(AXHelper.label(el)); return l == want }
    if hits.count == 1 { return hits[0] }
    let prefixed = cdToggles(window).filter { el in cdNorm(AXHelper.label(el)).hasPrefix(want + " ") }
    return prefixed.count == 1 ? prefixed[0] : nil
}

/// Set an option by its name. The card re-renders and shifts while pages
/// change: look the toggle up afresh on every try and only press it through
/// Accessibility. A click at a remembered position once hit the option above
/// (2026-11-29: the card had moved down a row).
private func cdSetToggle(_ window: AXUIElement, name: String, _ on: Bool) -> Bool {
    for _ in 0..<3 {
        guard let el = cdOptionToggle(window, name: name) else { Thread.sleep(forTimeInterval: 0.3); continue }
        if cdToggleOn(el) == on { return true }
        _ = AXHelper.press(el)
        for _ in 0..<10 {
            Thread.sleep(forTimeInterval: 0.15)
            if let now = cdOptionToggle(window, name: name), cdToggleOn(now) == on { return true }
        }
    }
    return false
}

private func cdQuestionShown(_ window: AXUIElement, _ question: String) -> Bool {
    var want = cdNorm(question)
    let clipped = want.hasSuffix("…")
    if clipped { want = String(want.dropLast()).trimmingCharacters(in: .whitespaces) }
    if want.isEmpty { return false }
    guard cdButtonNamed(window, "^(?:Skip|Submit|Next)$") != nil else { return false }
    return cdTexts(window).contains { t in let n = cdNorm(t); return clipped ? n.hasPrefix(want) : n == want }
}

private func cdOtherField(_ window: AXUIElement) -> AXUIElement? {
    cdFindAll(window) { _, role, label in
        (role == kAXTextFieldRole || role == kAXTextAreaRole) && label != "Prompt" && label.lowercased().contains("other")
    }.first
}

private func cdWaitUntil(_ tries: Int, _ interval: Double = 0.25, _ test: () -> Bool) -> Bool {
    for _ in 0..<tries {
        if test() { return true }
        Thread.sleep(forTimeInterval: interval)
    }
    return test()
}

private func cdAnswerQuestion(app: NSRunningApplication, window: AXUIElement, pages: [[String: Any]]) -> AdapterResponse {
    if pages.isEmpty { return cdFail("bad_choice") }
    let questions = pages.map { cdStr($0, "question") }
    // An earlier try may have stopped on a later page: go back to page one.
    for _ in 0..<pages.count where !cdQuestionShown(window, questions[0]) {
        guard let back = cdButtonNamed(window, "^Show previous question$"), AXHelper.isEnabled(back) else { break }
        _ = AXHelper.press(back)
        Thread.sleep(forTimeInterval: 0.35)
    }
    guard cdWaitUntil(24, 0.25, { cdQuestionShown(window, questions[0]) }) else { return cdFail("prompt_not_found") }
    for (index, page) in pages.enumerated() {
        let last = index == pages.count - 1
        let options = (page["options"] as? [[String: Any]] ?? []).filter { !cdStr($0, "name").isEmpty }
        let chosen = options.filter { ($0["chosen"] as? Bool) == true }
        let other = cdStr(page, "other").trimmingCharacters(in: .whitespacesAndNewlines)
        let multi = (page["multi"] as? Bool) ?? false
        if options.isEmpty { return cdFail("bad_choice") }
        guard cdWaitUntil(24, 0.25, { cdQuestionShown(window, questions[index]) }) else { return cdFail("prompt_mismatch") }
        // Let the new page settle before touching it.
        Thread.sleep(forTimeInterval: 0.4)
        guard cdQuestionShown(window, questions[index]) else { return cdFail("prompt_mismatch") }
        // The reason stays a plain code; `shown` names the option for the log.
        func set(_ name: String, _ on: Bool) -> AdapterResponse? {
            let reason = cdOptionToggle(window, name: name) == nil ? "option_not_found" : (cdSetToggle(window, name: name, on) ? nil : "option_not_set")
            guard let code = reason else { return nil }
            var r = CDResult(ok: false, reason: code, mayHaveSent: false); r.shown = "\(index + 1)/\(pages.count) \(String(name.prefix(40)))"
            return cdResponse(r)
        }
        if multi {
            for option in options { if let failed = set(cdStr(option, "name"), (option["chosen"] as? Bool) == true) { return failed } }
        } else if other.isEmpty {
            if chosen.count != 1 { return cdFail("bad_choice") }
            if let failed = set(cdStr(chosen[0], "name"), true) { return failed }
        }
        if !other.isEmpty || multi {
            let otherToggle = cdOptionToggle(window, name: "Other")
            if !other.isEmpty && otherToggle == nil { return cdFail("option_not_found") }
            if otherToggle != nil, let failed = set("Other", !other.isEmpty) { return failed }
            if !other.isEmpty {
                guard cdWaitUntil(12, 0.2, { cdOtherField(window) != nil }), let field = cdOtherField(window) else { return cdFail("text_not_set") }
                if !cdSetText(app, window, field, other) { return cdFail("text_not_set") }
            }
        }
        Thread.sleep(forTimeInterval: 0.4)
        let step = last ? "^Submit$" : "^Next$"
        // A freshly opened session can ignore the first click: click again
        // while this same page is still shown.
        var moved = false
        for _ in 0..<4 {
            guard cdWaitUntil(16, 0.25, { cdButtonNamed(window, step).map { AXHelper.isEnabled($0) } ?? false }),
                  let b = cdButtonNamed(window, step) else { return cdFail("button_not_found") }
            _ = AXHelper.press(b)
            moved = cdWaitUntil(16, 0.25) {
                last ? !cdQuestionShown(window, questions[index]) : cdQuestionShown(window, questions[index + 1])
            }
            if moved { break }
        }
        if !moved { return cdFail("prompt_still_open") }
    }
    return cdResponse(CDResult(ok: true, mayHaveSent: true))
}

private func cdAnswerPermission(app: NSRunningApplication, window: AXUIElement, choice: String, expect: String) -> AdapterResponse {
    guard ["allow", "deny", "allow_auto"].contains(choice) else { return cdFail("bad_choice") }
    let want = cdNorm(expect)
    if want.isEmpty { return cdFail("nothing_to_verify") }
    guard cdWaitUntil(40, 0.25, { cdButtonNamed(window, "^Deny\\b") != nil }) else { return cdFail("prompt_not_found") }
    if want.hasSuffix("…") || !cdTexts(window).contains(where: { cdNorm($0) == want || cdNorm($0).contains(want) }) {
        var r = CDResult(ok: false, reason: "prompt_mismatch", mayHaveSent: false); r.shown = cdTexts(window).first { !$0.isEmpty }
        return cdResponse(r)
    }
    if choice == "deny" {
        guard let b = cdButtonNamed(window, "^Deny\\b") else { return cdFail("button_not_found") }
        cdPressOrClick(app, window, b)
    } else if choice == "allow", let b = cdButtonNamed(window, "^Allow once\\b") {
        cdPressOrClick(app, window, b)
    } else {
        // One-time approval must pick "Allow once" from the menu, never the wider default.
        guard let menu = cdFindAll(window, { _, role, label in (role == kAXButtonRole || role == kAXPopUpButtonRole) && label == "More allow options" }).first else {
            return cdFail(choice == "allow_auto" ? "auto_not_offered" : "button_not_found")
        }
        let pattern = choice == "allow" ? "^Allow once$" : "^Allow and switch to Auto\\b"
        let re = try! NSRegularExpression(pattern: pattern)
        func item() -> AXUIElement? {
            cdFindAll(window) { _, role, label in role == kAXMenuItemRole && re.firstMatch(in: label, range: NSRange(label.startIndex..., in: label)) != nil }.first
        }
        _ = activateAppWindow(app, window: window)
        cdPressOrClick(app, window, menu)
        guard cdWaitUntil(24, 0.25, { item() != nil }), let it = item() else {
            postKey(CGKeyCode(kVK_Escape))
            return cdFail(choice == "allow_auto" ? "auto_not_offered" : "button_not_found")
        }
        cdPressOrClick(app, window, it)
    }
    return cdWaitUntil(40, 0.25, { cdButtonNamed(window, "^Deny\\b") == nil }) ? cdResponse(CDResult(ok: true, mayHaveSent: true)) : cdFail("prompt_still_open")
}

private func cdAnswerPlan(app: NSRunningApplication, window: AXUIElement, choice: String, feedback: String) -> AdapterResponse {
    func open() -> Bool { cdTexts(window).contains { $0.contains("Claude proposed a plan") } && (cdButtonNamed(window, "^Accept$") != nil || cdButtonNamed(window, "^Revise") != nil) }
    guard cdWaitUntil(40, 0.25, open) else { return cdFail("prompt_not_found") }
    switch choice {
    case "accept", "accept_auto", "reject":
        let name = ["accept": "^Accept$", "accept_auto": "^Accept and auto mode$", "reject": "^Reject$"][choice]!
        guard let b = cdButtonNamed(window, name) else { return cdFail("button_not_found") }
        cdPressOrClick(app, window, b)
    case "revise":
        if feedback.isEmpty { return cdFail("bad_choice") }
        func field() -> AXUIElement? { cdFindAll(window) { _, role, label in (role == kAXTextAreaRole || role == kAXTextFieldRole) && label == "Plan feedback" }.first }
        if field() == nil, let b = cdButtonNamed(window, "^Revise.+$") { cdPressOrClick(app, window, b) }
        guard cdWaitUntil(12, 0.2, { field() != nil }), let f = field(), cdSetText(app, window, f, feedback) else { return cdFail("text_not_set") }
        guard cdWaitUntil(8, 0.25, { cdButtonNamed(window, "^Revise$") != nil }), let send = cdButtonNamed(window, "^Revise$") else { return cdFail("button_not_found") }
        cdPressOrClick(app, window, send)
    default:
        return cdFail("bad_choice")
    }
    return cdWaitUntil(40, 0.25, { !open() }) ? cdResponse(CDResult(ok: true, mayHaveSent: true)) : cdFail("prompt_still_open")
}

private func cdAnswer(app: NSRunningApplication, window: AXUIElement, id: String, req: AdapterRequest) -> AdapterResponse {
    let obj = cdRequestObject(req)
    let kind = cdStr(obj, "kind")
    if kind == "inspect" { return cdFail("unsupported_on_mac") }
    guard cdSessionId(inURL: id) == id else { return cdFail("bad_session_id") }
    guard cdOpen(window, id: id) else { return cdFail("session_not_opened") }
    return cdWithFrontRestored(app) {
        switch kind {
        case "question":
            return cdAnswerQuestion(app: app, window: window, pages: obj["choice"] as? [[String: Any]] ?? [])
        case "permission":
            return cdAnswerPermission(app: app, window: window, choice: cdStr(obj, "choice"), expect: cdStr(obj, "expect"))
        case "plan":
            return cdAnswerPlan(app: app, window: window, choice: cdStr(obj, "choice"), feedback: cdStr(obj, "feedback").trimmingCharacters(in: .whitespacesAndNewlines))
        default:
            return cdFail("unsupported_on_mac")
        }
    }
}

// MARK: - Router

func handleClaudeDesktop(_ req: AdapterRequest, transportId: UInt64?, writeLine: (String) -> Void) -> AdapterResponse {
    guard let app = runningClaudeApp() else { return cdFail("desktop_not_running") }
    guard let window = cdWindow(app) else { return cdFail("desktop_not_running") }
    let mode = (req.mode ?? "probe").lowercased()
    let id = req.threadId ?? ""
    if ["send", "interrupt", "stop", "open"].contains(mode) && cdSessionId(inURL: id) != id { return cdFail("bad_session_id") }
    switch mode {
    case "inspect":
        let lines = cdInspect(window, text: req.text == "text", limit: req.idleSeconds ?? 2500)
        var r = CDResult(ok: true, reason: "inspected", mayHaveSent: false, sessionId: cdCurrentId(window)); r.url = cdPageURL(window)
        return cdResponse(r, controls: lines)
    case "probe":
        var r = CDResult(ok: true, reason: "probed", mayHaveSent: false, sessionId: cdCurrentId(window)); r.url = cdPageURL(window)
        r.running = cdStopButton(window, box: cdComposer(window)) != nil
        return cdResponse(r)
    case "open":
        return cdOpen(window, id: id) ? cdResponse(CDResult(ok: true, mayHaveSent: false, sessionId: id)) : cdFail("session_not_shown")
    case "send":
        return cdSend(app: app, window: window, id: id, req: req, transportId: transportId, writeLine: writeLine)
    case "interrupt", "stop":
        return cdStop(app: app, window: window, id: id)
    case "new":
        return cdNew(app: app, window: window, req: req, transportId: transportId, writeLine: writeLine)
    case "trust":
        return cdTrust(app: app, window: window, req: req)
    case "answer":
        return cdAnswer(app: app, window: window, id: id, req: req)
    case "debug_press":
        // Diagnostics: press the first control whose label matches `text` (regex).
        let re = try? NSRegularExpression(pattern: req.text ?? "^$")
        let hit = cdFindAll(window) { _, role, label in
            role != kAXStaticTextRole && role != kAXGroupRole && re?.firstMatch(in: label, range: NSRange(label.startIndex..., in: label)) != nil
        }.first
        guard let el = hit else { return cdFail("not_found") }
        if req.title == "click", let f = AXHelper.frame(el) {
            _ = activateAppWindow(app, window: window)
            postLeftClick(at: CGPoint(x: f.midX, y: f.midY))
        } else if !AXHelper.press(el) { return cdFail("press_failed") }
        Thread.sleep(forTimeInterval: 0.8)
        return cdResponse(CDResult(ok: true, reason: "pressed \(AXHelper.role(el)) \(AXHelper.label(el))", mayHaveSent: false), controls: cdInspect(window, text: true, limit: req.idleSeconds ?? 300))
    default:
        return cdFail("unsupported_on_mac")
    }
}
