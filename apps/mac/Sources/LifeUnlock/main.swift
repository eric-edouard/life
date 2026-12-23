// Life's root helper for unlocking his Mac from his phone (plan/2026-12-21-your-host-and-your-data.md, Part 4),
// installed root-owned at /Library/PrivilegedHelperTools/app.life.unlock by his one admin prompt. His user may run
// exactly `challenge`, `grant` and `repair` through sudo. None of them can unlock without his phone's signature: the
// lock-screen plug-in checks that, and `grant` checks it first, so nothing else presses at the lock screen. It runs nothing by name and takes no argument but its verb; a grant comes on stdin, hex.
import CoreGraphics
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

/// Wakes the display, reveals the password field and submits it empty: Apple's rule refuses, ours reads the grant.
/// Tells macOS someone is at the keyboard: loginwindow asks the plug-in only while user activity is declared.
func declareActivity() {
    var id = IOPMAssertionID(0)
    _ = IOPMAssertionDeclareUserActivity("Life unlock" as CFString, kIOPMUserActiveLocal, &id)
}

func pressAtLockScreen() {
    declareActivity()
    sleep(1)
    key(56)  // shift: wakes the lock screen
    sleep(1)
    key(56)  // shift: shows the password field
    usleep(500_000)
    // Unlocked by hand meanwhile: no Return typed into his live session.
    guard isLocked() else { return }
    key(36)  // return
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
    // Only a grant his phone signed presses anything: a junk one would submit an empty password, which may count as a
    // failed attempt. A bad grant burns the challenge, as the plug-in does; his phone asks a fresh one each tap.
    guard let nonce = FileManager.default.contents(atPath: "\(dir)/challenge") else { refuse("no challenge") }
    guard let key = FileManager.default.contents(atPath: "\(dir)/trusted.pub"), let host = hostUUID(),
        UnlockRules.isGrantSigned(grant, key: key, host: host, nonce: nonce)
    else {
        unlink("\(dir)/challenge")
        refuse("not signed by the trusted key")
    }
    guard writeRootFile("grant", grant) else { refuse("no grant written") }
    pressAtLockScreen()
    var unlocked = false
    // loginwindow waits ~5 s for user activity after Return before it asks the plug-in; one declaration before the
    // keys lets it give up two times in three (VM re-proof, 21 Dec 2026), so it is declared again every 300 ms.
    for _ in 0..<20 where !unlocked {
        declareActivity()
        usleep(300_000)
        unlocked = !isLocked()
    }
    // Whatever happened, nothing usable stays behind for the next Return at the keyboard.
    unlink("\(dir)/grant")
    unlink("\(dir)/challenge")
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
