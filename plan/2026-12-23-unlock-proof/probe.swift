// Throwaway proof for plan/2026-12-23-unlock-options.md, VM only. It never runs on a real Mac: it refuses outside a VM.
// `probe unlock [seconds between fill and submit]` is the planned order: check, show the field, wait for the password
// on stdin (Face ID), show the field again, clear, write, count, submit once with Return sent to loginwindow's process
// alone. Every other command only plays the person there or reads the screen.
import AppKit
import ApplicationServices
import Carbon
import IOKit
import IOKit.hidsystem
import IOKit.pwr_mgt
import OpenDirectory
import Security

func say(_ pairs: [(String, Any)]) {
    print(pairs.map { "\($0.0)=\($0.1)" }.joined(separator: " "))
}

var isVM: Bool {
    var (value, size) = (Int32(0), MemoryLayout<Int32>.size)
    return sysctlbyname("kern.hv_vmm_present", &value, &size, nil, 0) == 0 && value == 1
}

enum Screen { case locked, open, otherUser }

/// What the console shows: this user's session, locked or open, or somebody else's (the login window included).
func screen() -> Screen {
    let root = IORegistryGetRootEntry(kIOMainPortDefault)
    defer { IOObjectRelease(root) }
    let users =
        IORegistryEntryCreateCFProperty(root, "IOConsoleUsers" as CFString, kCFAllocatorDefault, 0)?
        .takeRetainedValue() as? [[String: Any]] ?? []
    guard
        let mine = users.first(where: {
            ($0["kCGSSessionUserIDKey"] as? Int) == Int(getuid()) && ($0["kCGSSessionOnConsoleKey"] as? Bool) == true
        })
    else { return .otherUser }
    return mine["CGSSessionScreenIsLocked"] as? Bool == true ? .locked : .open
}

func isLocked() -> Bool { screen() == .locked }

func value(_ name: String, of element: AXUIElement) -> CFTypeRef? {
    var out: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &out) == .success ? out : nil
}

func pathOf(_ element: AXUIElement) -> String {
    var pid: pid_t = 0
    var path = [UInt8](repeating: 0, count: Int(MAXPATHLEN) * 4)
    guard AXUIElementGetPid(element, &pid) == .success else { return "" }
    let length = Int(proc_pidpath(pid, &path, UInt32(path.count)))
    return length > 0 ? String(bytes: path.prefix(length), encoding: .utf8) ?? "" : ""
}

func lockApp() -> AXUIElement? {
    NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.loginwindow").first.map {
        AXUIElementCreateApplication($0.processIdentifier)
    }
}

/// What has the focus. macOS 27.3 refuses the system-wide question here (cannot complete), so one app is asked for its
/// own: loginwindow while locked, the app in front otherwise (which only the cases that look for typed words need).
func focused() -> AXUIElement? {
    let front = NSWorkspace.shared.frontmostApplication.map { AXUIElementCreateApplication($0.processIdentifier) }
    guard let asked = isLocked() ? lockApp() : front else { return nil }
    guard let found = value(kAXFocusedUIElementAttribute, of: asked), CFGetTypeID(found) == AXUIElementGetTypeID()
    else { return nil }
    return unsafeDowncast(found, to: AXUIElement.self)
}

let lockPath = "/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow"

func isPasswordField(_ element: AXUIElement) -> Bool {
    value(kAXSubroleAttribute, of: element) as? String == "AXSecureTextField"
}

func isDisabled(_ element: AXUIElement) -> Bool { value(kAXEnabledAttribute, of: element) as? Bool == false }

func identifier(of element: AXUIElement) -> String { value(kAXIdentifierAttribute, of: element) as? String ?? "" }

/// Every secure field in the lock window.
func secureFields() -> [AXUIElement] { lockWindowElements().filter(isPasswordField) }

/// The lock screen's password field: the one secure field in its window, by its name, focused and taking words. Its
/// contents read back masked. Focus alone isn't enough: behind the screen saver or with the display off, loginwindow
/// still names its old field, which is no longer in its window, and words written there go nowhere.
func lockField() -> AXUIElement? {
    guard let field = focused(), pathOf(field) == lockPath, isPasswordField(field), !isDisabled(field),
        identifier(of: field) == "UserPasswordTextField"
    else { return nil }
    let secure = secureFields()
    return secure.count == 1 && CFEqual(secure[0], field) ? field : nil
}

/// How many characters the field holds, in UTF-16 units (each reads back as one mask), or -1 when it can't be read.
func countIn(_ field: AXUIElement) -> Int { (value(kAXValueAttribute, of: field) as? String)?.utf16.count ?? -1 }

/// The same field for half a second: macOS empties it once more just after it appears.
func settledField() -> AXUIElement? {
    guard let first = lockField() else { return nil }
    usleep(500_000)
    guard let now = lockField(), CFEqual(first, now) else { return nil }
    return now
}

func declareActivity() {
    var id = IOPMAssertionID(0)
    _ = IOPMAssertionDeclareUserActivity("unlock proof" as CFString, kIOPMUserActiveLocal, &id)
}

func key(_ code: CGKeyCode, _ text: String? = nil) {
    for isDown in [true, false] {
        let event = CGEvent(
            keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: isDown)
        if let text {
            let units = Array(text.utf16)
            event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        }
        event?.post(tap: .cghidEventTap)
        usleep(40_000)
    }
}

/// The field, shown by activity alone or, if that isn't enough, by Shift alone. Says which.
func reveal() -> (how: String, field: AXUIElement)? {
    for step in 0..<20 {
        declareActivity()
        if let field = settledField() { return (step < 6 ? "activity" : "shift", field) }
        if step == 5 || step == 12 { key(56) }
        usleep(250_000)
    }
    return nil
}

func refuse(_ why: String, _ more: [(String, Any)] = []) -> Never {
    let pairs: [(String, Any)] = [("outcome", "refused"), ("why", why), ("screen", screen())]
    say(pairs + more)
    exit(3)
}

func hasDisabledField() -> Bool { lockWindowElements().contains { isPasswordField($0) && isDisabled($0) } }

/// Why nothing can be filled now, in the words the phone shows a screen for.
func refuseWithoutField() -> Never {
    switch screen() {
    case .otherUser: refuse("other-user")
    case .open: refuse("not-locked")
    case .locked: refuse(hasDisabledField() ? "field-disabled" : "no-field")
    }
}

/// macOS' own count of failed tries for this user. Read afresh each time; needs no root.
func failedTries() -> Int? {
    guard let node = try? ODNode(session: ODSession.default(), type: ODNodeType(kODNodeTypeLocalNodes)),
        let me = try? node.record(withRecordType: kODRecordTypeUsers, name: NSUserName(), attributes: nil),
        let data = (try? me.values(forAttribute: "dsAttrTypeNative:accountPolicyData"))?.first as? Data,
        let policy = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
    else { return nil }
    return policy["failedLoginCount"] as? Int ?? 0
}

/// Set by SIGTERM, SIGINT and SIGHUP. Nothing stops in the middle: every step looks at it and clears the field first.
var isEnded: sig_atomic_t = 0

func post(_ code: CGKeyCode, to pid: pid_t) -> Bool {
    for isDown in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: isDown) else { return false }
        event.postToPid(pid)
        usleep(15_000)
    }
    return true
}

func write(_ text: String, to field: AXUIElement) -> AXError {
    AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, text as CFString)
}

/// The password, or nil when stdin closes, a signal ends the wait, or a minute passes.
func waitForPassword() -> String? {
    var input = pollfd(fd: 0, events: Int16(POLLIN), revents: 0)
    for _ in 0..<60 where isEnded == 0 {
        declareActivity()
        if poll(&input, 1, 1000) > 0 {
            guard let line = readLine(strippingNewline: true), !line.isEmpty else { return nil }
            return line
        }
    }
    return nil
}

func unlock(holdFilled: UInt32) {
    for ending in [SIGTERM, SIGINT, SIGHUP] { signal(ending) { _ in isEnded = 1 } }
    signal(SIGPIPE, SIG_IGN)
    // Whatever stalls, SIGALRM's own default ends the helper: here before anything is filled, below soon after.
    alarm(120)
    guard AXIsProcessTrusted() else { refuse("no-accessibility") }
    // Asked before any password: without it the Return would be dropped with no word of it.
    guard CGPreflightPostEventAccess() else { refuse("no-post-access") }
    guard screen() == .locked, let how = reveal()?.how else { refuseWithoutField() }
    guard var password = waitForPassword(), isEnded == 0 else { refuse("ended") }
    alarm(33)
    let limit = DispatchTime.now() + 30
    // Held until this process ends: the lock screen turns its display off, emptying the field, seconds after locking or
    // half a minute after the last key, and that could land in the middle of a try.
    var awake = IOPMAssertionID(0)
    _ = IOPMAssertionCreateWithName(
        kIOPMAssertionTypePreventUserIdleDisplaySleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn),
        "unlock proof" as CFString, &awake)
    // Shown again, not only looked for: a lock screen turns its display off and drops the field while Face ID is up.
    guard screen() == .locked, let field = reveal()?.field else { refuseWithoutField() }
    var pid: pid_t = 0
    AXUIElementGetPid(field, &pid)
    let before = failedTries()

    // What the field last read, printed with every answer: after the write or before Return, and after a clear.
    var typed = -1
    var left = -1
    /// Cleared only when the field is then read as empty. For about 2 s after a wrong try the field is disabled: it
    /// accepts the write and keeps the words, so it is written again until it reads empty.
    func clear() -> Bool {
        let until = Date() + 4
        repeat {
            if write("", to: field) == .success {
                left = countIn(field)
                if left == 0 { return true }
            }
            usleep(200_000)
        } while isLocked() && Date() < until
        return false
    }
    // Held for each step that touches the field, and for good by whoever leaves: nothing lands after the last clear.
    let touching = NSLock()
    func step<Result>(_ body: () -> Result) -> Result {
        touching.lock()
        defer { touching.unlock() }
        return body()
    }
    /// Nobody leaves while it is locked without clearing. A clear macOS refused has its own word.
    func stop(_ why: String) -> Never {
        _ = touching.lock(before: Date() + 2)
        let isCleared = clear()
        refuse(
            screen() == .open ? "not-locked" : isCleared ? why : "not-cleared",
            [("cleared", isCleared), ("typed", typed), ("left", left)])
    }
    func isStillThere() -> Bool { isLocked() && lockField().map { CFEqual($0, field) } == true }

    DispatchQueue.global().asyncAfter(deadline: limit) { stop("time-limit") }
    let want = password.utf16.count
    guard step(clear) else { refuse("fill-refused") }
    guard step({ write(password, to: field) == .success }) else { stop("fill-refused") }
    password = ""
    typed = countIn(field)
    guard typed == want else { stop("not-typed") }
    if holdFilled > 0 {
        print("filled")
        fflush(stdout)
        // Blind to everything but a signal, as a stalled call would be: case `stuck` leaves it to the time limit.
        for _ in 0..<(holdFilled * 10) where isEnded == 0 { usleep(100_000) }
    }
    guard isEnded == 0 else { stop("ended") }
    guard isStillThere() else { stop("field-changed") }

    let began = Date()
    // Return for loginwindow alone: on 27.3 `AXConfirm` reports success, drops the focus and submits nothing. Never on
    // a field that doesn't hold exactly what was written: an empty Return opens the "Reset Password" note.
    let sent: Bool? = step {
        typed = countIn(field)
        return typed == want ? post(36, to: pid) : nil
    }
    guard let sent else { stop("not-typed") }
    // Submitted: a signal ends nothing now, only the answer or the limit does. A count that rose says macOS counted a
    // failed try.
    var isWrong = false
    while screen() != .open, !isWrong, Date().timeIntervalSince(began) < 10 {
        declareActivity()
        usleep(200_000)
        if let before, let now = failedTries() { isWrong = now > before }
    }
    let seconds = String(format: "%.1f", Date().timeIntervalSince(began))
    _ = touching.lock(before: Date() + 2)
    // Only his own open session is a success: another user, or a list that can't be read, is not.
    let isOpen = screen() == .open
    let isCleared = isOpen || clear()
    say([
        ("outcome", isOpen ? "unlocked" : !isCleared ? "not-cleared" : isWrong ? "wrong" : "unknown"),
        ("revealedBy", how), ("submit", sent), ("seconds", seconds), ("cleared", isCleared), ("typed", typed),
        ("left", left),
    ])
    exit(0)
}

func lockWindowElements() -> [AXUIElement] {
    guard let app = lockApp() else { return [] }
    var (found, next) = ([AXUIElement](), [app])
    while let element = next.popLast(), found.count < 300 {
        found.append(element)
        next += value(kAXChildrenAttribute, of: element) as? [AXUIElement] ?? []
    }
    return found
}

func helpButton() -> AXUIElement? {
    lockWindowElements().first { element in
        // 27.3 names the "?" LUIBUTTON_PASSWORD_HINT, described "password hint".
        let words = [
            kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, kAXIdentifierAttribute,
        ].compactMap { value($0, of: element) as? String }
        return value(kAXRoleAttribute, of: element) as? String == kAXButtonRole
            && words.contains {
                $0 == "AXHelpButton" || $0 == "?" || $0 == "LUIBUTTON_PASSWORD_HINT"
                    || $0.localizedCaseInsensitiveContains("help")
            }
    }
}

func setCapsLock(_ isOn: Bool) -> kern_return_t {
    let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching(kIOHIDSystemClass))
    var connection = io_connect_t()
    let opened = IOServiceOpen(service, mach_task_self_, UInt32(kIOHIDParamConnectType), &connection)
    guard opened == KERN_SUCCESS else { return opened }
    return IOHIDSetModifierLockState(connection, Int32(kIOHIDCapsLockState), isOn)
}

func useLayout(_ id: String) -> OSStatus {
    let wanted = [kTISPropertyInputSourceID as String: id] as CFDictionary
    guard let source = (TISCreateInputSourceList(wanted, true)?.takeRetainedValue() as? [TISInputSource])?.first else {
        return -1
    }
    TISEnableInputSource(source)
    return TISSelectInputSource(source)
}

func layoutInUse() -> String {
    guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
        let id = TISGetInputSourceProperty(source, kTISPropertyInputSourceID)
    else { return "unknown" }
    return Unmanaged<CFString>.fromOpaque(id).takeUnretainedValue() as String
}

/// Whether the login keychain is open, without reading anything from it: a read could wait on a prompt.
func keychain() -> String {
    var keychain: SecKeychain?
    var status = SecKeychainStatus(0)
    guard SecKeychainOpen(NSHomeDirectory() + "/Library/Keychains/login.keychain-db", &keychain) == errSecSuccess,
        SecKeychainGetStatus(keychain, &status) == errSecSuccess
    else { return "unknown" }
    return status & SecKeychainStatus(kSecUnlockStateStatus) != 0 ? "open" : "LOCKED"
}

guard isVM else {
    print("a VM only")
    exit(2)
}
// One limit for every Accessibility call here: reads, writes, clears and the walk of the window.
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1)
let words = Array(CommandLine.arguments.dropFirst())
switch words.first {
case "unlock": unlock(holdFilled: words.count > 1 ? UInt32(words[1]) ?? 0 : 0)
// What a case does to the field behind the helper's back.
case "empty": print(lockField().map { write("", to: $0).rawValue } ?? -1)
case "state":
    let field = focused()
    // One by one: the compiler gives up on a long list of mixed values.
    var pairs: [(String, Any)] = []
    func add(_ name: String, _ value: Any) { pairs.append((name, value)) }
    add("locked", isLocked())
    add("screen", screen())
    add("trusted", AXIsProcessTrusted())
    add("focusIn", field.map(pathOf) ?? "nothing")
    add("role", field.flatMap { value(kAXRoleAttribute, of: $0) as? String } ?? "none")
    add("subrole", field.flatMap { value(kAXSubroleAttribute, of: $0) as? String } ?? "none")
    add("length", field.map(countIn) ?? -1)
    add("ident", field.map(identifier) ?? "none")
    add("secure", secureFields().count)
    add("reset", lockWindowElements().contains { identifier(of: $0) == "ResetUsingRecoveryButton" })
    add("help", helpButton() != nil)
    add("shown", lockField() != nil)
    add("disabled", hasDisabledField())
    add("elements", lockWindowElements().count)
    add("caps", CGEventSource.flagsState(.hidSystemState).contains(.maskAlphaShift))
    add("asleep", CGDisplayIsAsleep(CGMainDisplayID()) != 0)
    add("layout", layoutInUse())
    say(pairs)
case "lock", "login-window":
    typealias Lock = @convention(c) () -> Int32
    let login = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login", RTLD_NOW)
    guard let lock = dlsym(login, words[0] == "lock" ? "SACLockScreenImmediate" : "SACSwitchToLoginWindow") else {
        exit(1)
    }
    _ = unsafeBitCast(lock, to: Lock.self)()
case "help": print(helpButton().map { AXUIElementPerformAction($0, kAXPressAction as CFString).rawValue } ?? -1)
case "type": for character in words.dropFirst().joined(separator: " ") { key(7, String(character)) }
case "key": key(CGKeyCode(words.count > 1 ? UInt16(words[1]) ?? 56 : 56))
case "caps": print(setCapsLock(words.last == "on"))
case "layout": print(useLayout(words.last ?? ""))
case "keychain": print(keychain())
default:
    print("probe unlock [hold filled]|empty|state|keychain|lock|login-window|help")
    print("probe type <text>|key <code>|caps on|off|layout <id>")
}
