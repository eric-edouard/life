import Vision
// Throwaway: read and press what is on a clean test Mac's screen.
import AppKit
import ApplicationServices

func attr(_ e: AXUIElement, _ n: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(e, n as CFString, &v) == .success ? v : nil
}
func kids(_ e: AXUIElement) -> [AXUIElement] { attr(e, "AXChildren") as? [AXUIElement] ?? [] }
func fields(_ e: AXUIElement) -> [String] {
    ["AXTitle", "AXDescription", "AXValue", "AXIdentifier"].compactMap { n in
        attr(e, n).flatMap { v in (v as? String) ?? (v as? NSNumber)?.stringValue }
    }.filter { !$0.isEmpty }
}
func text(_ e: AXUIElement) -> String { fields(e).joined(separator: " | ") }
func frame(_ e: AXUIElement) -> CGRect {
    var p = CGPoint.zero, s = CGSize.zero
    if let v = attr(e, "AXPosition") { AXValueGetValue(v as! AXValue, .cgPoint, &p) }
    if let v = attr(e, "AXSize") { AXValueGetValue(v as! AXValue, .cgSize, &s) }
    return CGRect(origin: p, size: s)
}
func walk(_ e: AXUIElement, _ depth: Int = 0, _ visit: (AXUIElement, Int) -> Bool) -> Bool {
    if depth > 40 { return false }
    if visit(e, depth) { return true }
    for k in kids(e) where walk(k, depth + 1, visit) { return true }
    return false
}
let args = CommandLine.arguments
if args.count == 3, args[1] == "qr" {
    guard let whole = CIImage(contentsOf: URL(fileURLWithPath: args[2])) else { exit(1) }
    let e = whole.extent
    let middle = whole.cropped(
        to: CGRect(x: e.width * 0.4, y: e.height * 0.5, width: e.width * 0.2, height: e.height * 0.3))
    for image in [whole, middle.transformed(by: .init(scaleX: 4, y: 4)), middle] {
        let d = CIDetector(
            ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])
        if let link = (d?.features(in: image) ?? []).compactMap({ ($0 as? CIQRCodeFeature)?.messageString }).first(
            where: { $0.hasPrefix("life://pair?") })
        {
            print(link); exit(0)
        }
        let r = VNDetectBarcodesRequest()
        r.symbologies = [.qr]
        try? VNImageRequestHandler(ciImage: image).perform([r])
        let read =
            (d?.features(in: image) ?? []).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
            + (r.results ?? []).compactMap(\.payloadStringValue)
        if let link = read.first(where: { $0.hasPrefix("life://pair?") }) { print("\n" + link); exit(0) }
    }
    exit(1)
}
if args.count == 3, args[1] == "type" || args[1] == "words" {
    for u in args[2].utf16 {
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
            var c = u
            e?.keyboardSetUnicodeString(stringLength: 1, unicodeString: &c)
            e?.post(tap: .cghidEventTap)
            usleep(20_000)
        }
    }
    if args[1] == "words" { exit(0) }
    for down in [true, false] {
        CGEvent(keyboardEventSource: nil, virtualKey: 36, keyDown: down)?.post(tap: .cghidEventTap)
    }
    exit(0)
}
guard args.count > 2 else { print("trusted \(AXIsProcessTrusted())"); exit(0) }
let apps = NSWorkspace.shared.runningApplications.filter {
    $0.bundleIdentifier == args[2] || $0.localizedName == args[2]
}
if apps.isEmpty { print("not running: \(args[2])"); exit(3) }
func click(_ p: CGPoint) {
    for t in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)?.post(
            tap: .cghidEventTap)
        usleep(80_000)
    }
}
var found = false
for app in apps {
    let root = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 5)
    let windows = attr(root, "AXWindows") as? [AXUIElement] ?? []
    switch args[1] {
    case "tree":
        for w in windows {
            _ = walk(w) { e, d in
                let t = text(e)
                let role = attr(e, "AXRole") as? String ?? "?"
                if !t.isEmpty || role == "AXButton" || role == "AXCheckBox" {
                    let f = frame(e)
                    let on = (attr(e, "AXEnabled") as? Bool) == false ? " off" : ""
                    print(
                        String(repeating: " ", count: min(d, 20))
                            + "\(role)\(on) [\(t.prefix(160))] \(Int(f.midX)),\(Int(f.midY))")
                }
                return false
            }
        }
        found = true
    case "background":  // Login Items' own switch for the app, by its identifier
        for w in windows where !found {
            _ = walk(w) { e, _ in
                guard attr(e, "AXIdentifier") as? String == "background-switch-" + args[3],
                    attr(e, "AXTitle") as? String != "Show in Finder",
                    attr(e, "AXDescription") as? String != "Show in Finder"
                else { return false }
                found = true
                let on = (attr(e, "AXValue") as? NSNumber)?.intValue == 1
                print("switch was", on ? "on" : "off")
                if !on {
                    AXUIElementPerformAction(e, "AXScrollToVisible" as CFString)
                    usleep(500_000)
                    app.activate()
                    print("pressed", AXUIElementPerformAction(e, "AXPress" as CFString).rawValue)
                }
                return true
            }
        }
    case "toggle":  // the switch in the row that names the app
        for w in windows where !found {
            var rows: [CGFloat] = [], boxes: [AXUIElement] = []
            _ = walk(w) { e, _ in
                let role = attr(e, "AXRole") as? String ?? ""
                if role == "AXCheckBox" || role == "AXSwitch" { boxes.append(e) }
                if fields(e).contains(where: { $0 == args[3] || $0 == args[3] + ".app" }) { rows.append(frame(e).midY) }
                return false
            }
            guard let box = boxes.first(where: { b in rows.contains { abs($0 - frame(b).midY) < 14 } }) else {
                continue
            }
            found = true
            if (attr(box, "AXValue") as? NSNumber)?.intValue == 1 { print("already on"); break }
            app.activate()
            usleep(300_000)
            click(CGPoint(x: frame(box).midX, y: frame(box).midY))
        }
    case "has", "press", "click":
        let want = args[3]
        let role = args.count > 4 ? args[4] : ""
        for w in windows where !found {
            _ = walk(w) { e, _ in
                guard
                    want.hasPrefix("=")
                        ? fields(e).contains(String(want.dropFirst())) : text(e).localizedCaseInsensitiveContains(want)
                else { return false }
                if !role.isEmpty, attr(e, "AXRole") as? String != role { return false }
                if args[1] == "press" {
                    let r = AXUIElementPerformAction(e, "AXPress" as CFString)
                    if r != .success { return false }
                } else if args[1] == "click" {
                    app.activate()
                    usleep(200_000)
                    let f = frame(e)
                    click(CGPoint(x: f.midX, y: f.midY))
                }
                found = true
                return true
            }
        }
    default: break
    }
}
exit(found ? 0 : 1)
