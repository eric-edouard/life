import AppKit
@preconcurrency import ApplicationServices
import IOKit
import IOKit.pwr_mgt
import OpenDirectory
import UnlockRules

private let lockPath = "/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow"
private let fieldName = "UserPasswordTextField"
private let shift: CGKeyCode = 56
private let returnKey: CGKeyCode = 36

/// macOS' lock screen through Accessibility, as the proof measured it on macOS 27.3
/// (plan/2026-12-23-unlock-options.md, section 3).
final class MacLockScreen: LockScreen, Sendable {
    init() {
        // One limit for every Accessibility call here: reads, writes, clears and the walk of the window.
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1)
    }

    func screen() -> ConsoleScreen { Self.screen(for: getuid()) }

    static func screen(for uid: uid_t) -> ConsoleScreen {
        let root = IORegistryGetRootEntry(kIOMainPortDefault)
        defer { IOObjectRelease(root) }
        let users =
            IORegistryEntryCreateCFProperty(root, "IOConsoleUsers" as CFString, kCFAllocatorDefault, 0)?
            .takeRetainedValue() as? [[String: Any]] ?? []
        guard
            let mine = users.first(where: {
                ($0["kCGSSessionUserIDKey"] as? Int) == Int(uid)
                    && ($0["kCGSSessionOnConsoleKey"] as? Bool) == true
            })
        else { return .otherUser }
        return mine["CGSSessionScreenIsLocked"] as? Bool == true ? .locked : .open
    }

    func isTrusted() -> Bool { AXIsProcessTrusted() }

    func canPost() -> Bool { CGPreflightPostEventAccess() }

    /// Focus alone isn't enough: behind the screen saver or with the display off, loginwindow still names its old field,
    /// which is no longer in its window, and words written there go nowhere.
    func field() -> AXUIElement? {
        // macOS 27.3 refuses the system-wide focus question while locked, so loginwindow is asked for its own.
        guard let app = lockApp(), let found = value(kAXFocusedUIElementAttribute, of: app),
            CFGetTypeID(found) == AXUIElementGetTypeID()
        else { return nil }
        let field = unsafeDowncast(found, to: AXUIElement.self)
        guard path(of: field) == lockPath, isPasswordField(field),
            value(kAXEnabledAttribute, of: field) as? Bool != false,
            value(kAXIdentifierAttribute, of: field) as? String == fieldName
        else { return nil }
        let secure = windowElements().filter(isPasswordField)
        return secure.count == 1 && CFEqual(secure[0], field) ? field : nil
    }

    func isSame(_ first: AXUIElement, _ second: AXUIElement) -> Bool { CFEqual(first, second) }

    func count(_ field: AXUIElement) -> Int { (value(kAXValueAttribute, of: field) as? String)?.utf16.count ?? -1 }

    func write(_ text: String, to field: AXUIElement) -> Bool {
        AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, text as CFString) == .success
    }

    /// Submits Return via the root LaunchDaemon when available, else directly to `loginwindow`'s PID.
    func pressReturn(_ field: AXUIElement) {
        if UnlockDaemonClient().send(.pressReturn) { return }
        var pid: pid_t = 0
        guard AXUIElementGetPid(field, &pid) == .success else { return }
        for isDown in [true, false] {
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: returnKey, keyDown: isDown) else { return }
            event.postToPid(pid)
            usleep(15_000)
        }
    }

    func declareActivity() {
        var id = IOPMAssertionID(0)
        _ = IOPMAssertionDeclareUserActivity("Life: unlocking" as CFString, kIOPMUserActiveLocal, &id)
    }

    /// Asks the root LaunchDaemon to reveal a hidden Touch ID password field; falls back to Shift when absent.
    func pressShift() {
        if UnlockDaemonClient().send(.reveal) { return }
        for isDown in [true, false] {
            guard
                let event = CGEvent(
                    keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: shift, keyDown: isDown)
            else { continue }
            event.type = .flagsChanged
            event.flags = isDown ? .maskShift : []
            event.post(tap: .cghidEventTap)
            usleep(40_000)
        }
    }

    /// Held until this process ends.
    func holdDisplayAwake() {
        var awake = IOPMAssertionID(0)
        _ = IOPMAssertionCreateWithName(
            kIOPMAssertionTypePreventUserIdleDisplaySleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn),
            "Life: unlocking" as CFString, &awake)
    }

    /// Read afresh each time; needs no root.
    func failedTries() -> Int? {
        do {
            let node = try ODNode(session: ODSession.default(), type: ODNodeType(kODNodeTypeLocalNodes))
            let me = try node.record(withRecordType: kODRecordTypeUsers, name: NSUserName(), attributes: nil)
            let values = try me.values(forAttribute: "dsAttrTypeNative:accountPolicyData")
            guard let data = values.first as? Data,
                let policy = try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
            else { return nil }
            return policy["failedLoginCount"] as? Int ?? 0
        } catch {
            // Unread: no try is called wrong on it.
            return nil
        }
    }

    func hasDisabledField() -> Bool {
        windowElements().contains { isPasswordField($0) && value(kAXEnabledAttribute, of: $0) as? Bool == false }
    }

    func secureFields() -> Int { windowElements().filter(isPasswordField).count }

    func pause(_ seconds: Double) { usleep(useconds_t(seconds * 1_000_000)) }

    private func isPasswordField(_ element: AXUIElement) -> Bool {
        value(kAXSubroleAttribute, of: element) as? String == "AXSecureTextField"
    }

    private func value(_ name: String, of element: AXUIElement) -> CFTypeRef? {
        var out: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &out) == .success ? out : nil
    }

    private func path(of element: AXUIElement) -> String {
        var pid: pid_t = 0
        var path = [UInt8](repeating: 0, count: Int(MAXPATHLEN) * 4)
        guard AXUIElementGetPid(element, &pid) == .success else { return "" }
        let length = Int(proc_pidpath(pid, &path, UInt32(path.count)))
        return length > 0 ? String(bytes: path.prefix(length), encoding: .utf8) ?? "" : ""
    }

    private func lockApp() -> AXUIElement? {
        NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.loginwindow").first.map {
            AXUIElementCreateApplication($0.processIdentifier)
        }
    }

    private func windowElements() -> [AXUIElement] {
        guard let app = lockApp() else { return [] }
        var (found, next) = ([AXUIElement](), [app])
        while let element = next.popLast(), found.count < 300 {
            found.append(element)
            next += value(kAXChildrenAttribute, of: element) as? [AXUIElement] ?? []
        }
        return found
    }
}
