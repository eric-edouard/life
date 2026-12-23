// Life's root helper for unlocking his Mac from his phone (plan/2026-12-21-your-host-and-your-data.md, Part 4),
// installed root-owned at /Library/PrivilegedHelperTools/app.life.unlock by his one admin prompt. His user may run
// exactly `challenge`, `grant` and `repair` through sudo. None of them can unlock without his phone's signature: the
// lock-screen plug-in checks that, and `grant` checks it first, so nothing else touches the lock screen. It runs nothing by name and takes no argument but its verb; a grant comes on stdin, hex.
import ApplicationServices
import Foundation
import IOKit
import IOKit.pwr_mgt
import Security
import UnlockRules

let dir = "/var/db/LifeUnlock"
let bundle = "/Library/Security/SecurityAgentPlugins/LifeUnlock.bundle"
let right = "system.login.screensaver"

func answer(_ json: [String: Any], code: Int32 = 0) -> Never {
    do {
        let data = try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])
        FileHandle.standardOutput.write(data + Data("\n".utf8))
    } catch {
        FileHandle.standardError.write(Data("answer encode failed: \(error)\n".utf8))
    }
    exit(code)
}

func refuse(_ why: String) -> Never { answer(["refused": why], code: 1) }

/// A root-owned file anyone may read, written whole (rename), so the plug-in never reads half of one.
func writeRootFile(_ name: String, _ data: Data) -> Bool {
    let path = "\(dir)/\(name)", tmp = "\(dir)/.\(name).tmp"
    guard FileManager.default.createFile(atPath: tmp, contents: data, attributes: [.posixPermissions: 0o644]) else {
        return false
    }
    return rename(tmp, path) == 0
}

func hostUUID() -> Data? {
    var u = [UInt8](repeating: 0, count: 16)
    var t = timespec(tv_sec: 0, tv_nsec: 0)
    return gethostuuid(&u, &t) == 0 ? Data(u) : nil
}

/// Whether the console session's screen is locked now.
func isLocked() -> Bool {
    let root = IORegistryGetRootEntry(kIOMainPortDefault)
    defer { IOObjectRelease(root) }
    let users =
        IORegistryEntryCreateCFProperty(root, "IOConsoleUsers" as CFString, kCFAllocatorDefault, 0)?
        .takeRetainedValue() as? [[String: Any]] ?? []
    return users.contains { ($0["CGSSessionScreenIsLocked"] as? Bool) == true }
}

func key(_ code: CGKeyCode) {
    for down in [true, false] {
        CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: down)?
            .post(tap: .cghidEventTap)
        usleep(40_000)
    }
}

/// Tells macOS someone is at the keyboard: loginwindow asks the plug-in only while user activity is declared.
func declareActivity() {
    var id = IOPMAssertionID(0)
    _ = IOPMAssertionDeclareUserActivity("Life unlock" as CFString, kIOPMUserActiveLocal, &id)
}

/// The lock screen's own password field, when it is what has the focus, is empty and can be submitted; nil on anything
/// else (the "?" help view, another app, words he is typing, no Accessibility), so nothing is ever submitted blind.
func emptyPasswordField() -> AXUIElement? {
    func value(_ name: String, of element: AXUIElement) -> CFTypeRef? {
        var out: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &out) == .success ? out : nil
    }
    let everything = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(everything, 1)
    guard let focused = value(kAXFocusedUIElementAttribute, of: everything),
        CFGetTypeID(focused) == AXUIElementGetTypeID()
    else { return nil }
    let field = unsafeDowncast(focused, to: AXUIElement.self)
    var pid: pid_t = 0
    var path = [UInt8](repeating: 0, count: Int(MAXPATHLEN) * 4)
    guard AXUIElementGetPid(field, &pid) == .success else { return nil }
    let length = Int(proc_pidpath(pid, &path, UInt32(path.count)))
    guard length > 0 else { return nil }
    var actions: CFArray?
    guard AXUIElementCopyActionNames(field, &actions) == .success,
        UnlockRules.isEmptyPasswordField(
            app: String(bytes: path.prefix(length), encoding: .utf8) ?? "",
            subrole: value(kAXSubroleAttribute, of: field) as? String,
            length: (value(kAXValueAttribute, of: field) as? String)?.count,
            actions: actions as? [String] ?? [])
    else { return nil }
    return field
}

/// Wakes the lock screen and waits up to 4 s for its empty password field. Shift alone is pressed: it types and submits
/// nothing. Return never is: where macOS shows the "?" button, it opened "Reset Password" instead (23 Dec 2026).
func findPasswordField() -> AXUIElement? {
    declareActivity()
    sleep(1)
    key(56)  // shift
    for _ in 0..<20 {
        usleep(200_000)
        declareActivity()
        if let field = emptyPasswordField() { return field }
    }
    return nil
}

func readRight() -> [String: Any]? {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/security")
    p.arguments = ["authorizationdb", "read", right]
    let out = Pipe()
    p.standardOutput = out
    p.standardError = FileHandle.nullDevice
    do {
        try p.run()
    } catch {
        return nil
    }
    let data = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    guard p.terminationStatus == 0 else { return nil }
    do {
        return try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
    } catch {
        return nil
    }
}

func writeRight(_ value: [String: Any]) -> Bool {
    let data: Data
    do {
        data = try PropertyListSerialization.data(fromPropertyList: value, format: .xml, options: 0)
    } catch {
        return false
    }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/security")
    p.arguments = ["authorizationdb", "write", right]
    let input = Pipe()
    p.standardInput = input
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    do {
        try p.run()
    } catch {
        return false
    }
    input.fileHandleForWriting.write(data)
    do {
        try input.fileHandleForWriting.close()
    } catch {
        return false
    }
    p.waitUntilExit()
    return p.terminationStatus == 0
}

func isBundleSound() -> Bool {
    guard FileManager.default.fileExists(atPath: "\(bundle)/Contents/MacOS/LifeUnlock") else { return false }
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
    p.arguments = ["--verify", "--strict", bundle]
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    do {
        try p.run()
    } catch {
        return false
    }
    p.waitUntilExit()
    return p.terminationStatus == 0
}

guard getuid() == 0 || geteuid() == 0 else { refuse("run through sudo") }
guard let verb = UnlockRules.verbOf(CommandLine.arguments) else { refuse("takes one verb") }

switch verb {
case .challenge:
    var nonce = [UInt8](repeating: 0, count: 32)
    guard SecRandomCopyBytes(kSecRandomDefault, nonce.count, &nonce) == errSecSuccess, let host = hostUUID(),
        writeRootFile("challenge", Data(nonce))
    else { refuse("no challenge written") }
    answer(["host": UnlockRules.hexOf(host), "nonce": UnlockRules.hexOf(Data(nonce))])
case .grant:
    let input = FileHandle.standardInput.readData(ofLength: UnlockRules.maxGrantInput)
    guard let grant = UnlockRules.grantOf(input) else { refuse("not a signature") }
    // Locked first: a retry after an unlock whose answer was lost finds the challenge already burned, and must still
    // read as unlocked (`grantAnswerOf`), not as a refused grant.
    guard isLocked() else { refuse("the screen is not locked") }
    // Only a grant his phone signed submits anything: a junk one would submit an empty password, which may count as a
    // failed attempt. A bad grant burns the challenge, as the plug-in does; his phone asks a fresh one each tap.
    guard let nonce = FileManager.default.contents(atPath: "\(dir)/challenge") else { refuse("no challenge") }
    guard let key = FileManager.default.contents(atPath: "\(dir)/trusted.pub"), let host = hostUUID(),
        UnlockRules.isGrantSigned(grant, key: key, host: host, nonce: nonce)
    else {
        unlink("\(dir)/challenge")
        refuse("not signed by the trusted key")
    }
    // Whatever happens, nothing usable stays behind for the next Return at the keyboard.
    func burn() {
        unlink("\(dir)/grant")
        unlink("\(dir)/challenge")
    }
    guard AXIsProcessTrusted() else {
        burn()
        refuse("Life needs Accessibility on your computer")
    }
    guard let field = findPasswordField() else {
        burn()
        // Unlocked by hand meanwhile.
        guard isLocked() else { refuse("the screen is not locked") }
        refuse("the lock screen didn't show an empty password field, so Life left it alone")
    }
    guard isLocked(), writeRootFile("grant", grant) else {
        burn()
        refuse(isLocked() ? "no grant written" : "the screen is not locked")
    }
    // Submits the empty field itself: Apple's rule refuses, ours reads the grant.
    let submitted = AXUIElementPerformAction(field, kAXConfirmAction as CFString)
    var unlocked = false
    // loginwindow waits ~5 s for user activity after a submit before it asks the plug-in; one declaration before
    // it lets it give up two times in three (VM re-proof, 21 Dec 2026), so it is declared again every 300 ms.
    for _ in 0..<20 where !unlocked {
        declareActivity()
        usleep(300_000)
        unlocked = !isLocked()
    }
    burn()
    if !unlocked, submitted != .success, submitted != .cannotComplete {
        refuse("the lock screen didn't take it (\(submitted.rawValue))")
    }
    answer(["unlocked": unlocked])
case .install:
    guard let now = readRight(), let with = UnlockRules.rightWithOurs(now), writeRight(with),
        (readRight()?["rule"] as? [String])?.last == UnlockRules.rule
    else { refuse("couldn't add the rule") }
    answer(["installed": true])
case .remove:
    guard let now = readRight() else { refuse("couldn't read the lock screen's right") }
    if let without = UnlockRules.rightWithoutOurs(now) {
        guard writeRight(without), readRight().flatMap(UnlockRules.rightWithoutOurs) == nil else {
            refuse("couldn't remove the rule")
        }
    }
    answer(["removed": true])
case .repair:
    guard let now = readRight() else { refuse("couldn't read the lock screen's right") }
    guard UnlockRules.isDangerous(right: now, isBundleSound: isBundleSound()),
        let fixed = UnlockRules.rightWithoutOurs(now)
    else { answer(["repaired": false]) }
    guard writeRight(fixed) else { refuse("couldn't write the lock screen's right") }
    answer(["repaired": true])
}
