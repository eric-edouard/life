import Foundation
import LifeAppWire

/// What macOS keeps from Life until he allows it (`life computer-screen`): the raw values are the helper's checks.
public enum ScreenPart: String, CaseIterable, Sendable {
    case screen = "screen_recording"
    case microphone
    case control = "accessibility"

    var answer: String {
        switch self {
        case .screen: "Turn it on"
        case .microphone: "Allow microphone"
        case .control: "Allow control"
        }
    }
}

/// What his screen is for, one at a time (his pick of 25 Dec 2026): each use is one setting, over what macOS must allow.
public enum ScreenUse: String, CaseIterable, Sendable {
    case find, calls, phone

    var setting: String {
        switch self {
        case .find: "screen.remembersWords"
        case .calls: "voice.listensToCalls"
        case .phone: "host.screenOnPhone"
        }
    }

    /// The screen first: without it none of them works. Any other one missing leaves the use on with less.
    var parts: [ScreenPart] {
        switch self {
        case .find: [.screen]
        case .calls: [.screen, .microphone]
        case .phone: [.screen, .control]
        }
    }
}

/// "Let your computer reach you": one use at a time, each with its own yes and no more than one permission of its own. The
/// setting is written last, once macOS allowed the screen: its helper would ask macOS by itself before then. Windows' twin
/// is `setup-computer-screen.js`.
extension Setup {
    public var screenUse: ScreenUse { screenUses.indices.contains(screenAt) ? screenUses[screenAt] : .find }

    public func isAllowed(_ part: ScreenPart) -> Bool { screenAccess[part.rawValue] == "done" }

    /// The part of this use macOS still keeps, once he was asked for it.
    public var refusedPart: ScreenPart? {
        screenUse.parts.first { !isAllowed($0) && screenAsked.contains($0) }
    }

    /// The part the answer asks next: missing, and not asked on this visit. One he left off is never asked twice.
    private var nextPart: ScreenPart? {
        guard refusedPart != .screen else { return nil }
        return screenUse.parts.first { !isAllowed($0) && !screenAsked.contains($0) }
    }

    /// The first missing permission for the current screen use (when opened from Settings), so the view can link to its
    /// row on the unified Permissions page instead of presenting an inline permission wall.
    public var missingScreenPermission: PermissionID? {
        guard !screenAccess.isEmpty else { return nil }
        for part in screenUse.parts where !isAllowed(part) {
            switch part {
            case .screen: return .screenRecording
            case .microphone: return .microphone
            case .control: return .accessibility
            }
        }
        return nil
    }

    /// The cream answer: one-press choice per screen use (no inline permission walls).
    public var screenAnswer: String? {
        if isSavingScreen { return "Saving…" }
        if screenSaveFailed { return "Try again" }
        guard isOn(screenUse) || saidYesToUse else { return ScreenPart.screen.answer }
        return isScreenAlone && screenAt == screenUses.count - 1 ? "Done" : "Continue"
    }

    /// "Not now", while this use is still his to turn on.
    public var canLeaveScreenOff: Bool {
        !(isOn(screenUse) || saidYesToUse) || screenSaveFailed
    }

    /// Opened from his settings on a Mac already set up: the page alone, which ends where it began.
    var isScreenAlone: Bool { explicit == .computerScreen && supervisor.info?.started == true }

    func isOn(_ use: ScreenUse) -> Bool {
        switch use {
        case .find: remembersWords == true && screenSource != "satellite"
        case .calls: listensToCalls == true
        case .phone: screenOnPhone == true
        }
    }

    /// Screen uses collected locally on this Mac (excluding Screen Words when offloaded to a satellite).
    private var localScreenUses: [ScreenUse] {
        screenSource == "satellite" ? [.calls, .phone] : ScreenUse.allCases
    }

    /// Whether any enabled screen use is missing its required OS permission on this Mac.
    var hasMissingScreenPermission: Bool {
        guard !screenAccess.isEmpty else { return false }
        return localScreenUses.contains { isOn($0) && !$0.parts.allSatisfy(isAllowed) }
    }

    public func enterScreen() async {
        let returned = host.defaults.string(forKey: Self.keptScreenUse).flatMap(ScreenUse.init(rawValue:))
        await readScreenAccess()
        await readSettings(refreshVoice: false)
        screenUses = (isScreenAlone || supervisor.info?.started == true) ? usesToFix : localScreenUses
        show(returned.flatMap(screenUses.firstIndex(of:)) ?? 0)
        saidYesToUse = returned == screenUse
    }

    /// From his settings: the uses that are on and missing something, else those still off, else the last one, to look at.
    private var usesToFix: [ScreenUse] {
        let missing = localScreenUses.filter { isOn($0) && !$0.parts.allSatisfy(isAllowed) }
        let off = localScreenUses.filter { !isOn($0) }
        return [missing, off].first { !$0.isEmpty } ?? [.phone]
    }

    /// What macOS allows now, silently; a failed read keeps the last one.
    public func readScreenAccess() async {
        let read = await host.run(["computer-screen", "status"])
        guard case .success(let access) = HelperRead.parse([String: String].self, code: read.code, out: read.out)
        else { return }
        screenAccess = access
        if let screen = access[ScreenPart.screen.rawValue] {
            UsageReporter.shared.recordPermission("screen_recording", state: screen == "done" ? "granted" : "denied")
        }
        if let mic = access[ScreenPart.microphone.rawValue] {
            UsageReporter.shared.recordPermission("microphone", state: mic == "done" ? "granted" : "denied")
        }
    }

    /// The cream answer: one press turns this use on and moves to the next (permissions are handled on PermissionsStep).
    public func answerScreen() async {
        guard !isSavingScreen else { return }
        if !isOn(screenUse) { guard await save(true) else { return } }
        showNextUse()
    }

    /// Shows him one permission: macOS' question the first time, its pane after that.
    public func ask(_ part: ScreenPart) async {
        screenAsked.removeAll { $0 == part }
        screenAsked.append(part)
        saidYesToUse = true
        // Screen Recording is on only once Life is opened again, which macOS offers: Life comes back to this use.
        keep(step)
        host.defaults.set(true, forKey: Self.returningFromSettings)
        host.defaults.set(screenUse.rawValue, forKey: Self.keptScreenUse)
        let asked = await host.run(["computer-screen", "ask", part.rawValue])
        saveWhy = asked.code == 0 ? nil : "Life couldn’t open System Settings. Try again."
    }

    /// "Not now": in setup this use alone stays off; from his settings, on a Mac already set up, nothing changes.
    public func leaveScreenOff() async {
        guard !isSavingScreen else { return }
        if !isScreenAlone { guard await save(false) else { return } }
        showNextUse()
    }

    private func save(_ isOn: Bool) async -> Bool {
        isSavingScreen = true
        defer { isSavingScreen = false }
        screenSaveFailed = !(await writeSetting(screenUse.setting, isOn))
        if screenSaveFailed { saveWhy = "Life couldn’t save your choice. Nothing changed." }
        return !screenSaveFailed
    }

    private func showNextUse() {
        if screenAt + 1 < screenUses.count { show(screenAt + 1) } else { leaveScreen() }
    }

    /// Back, within the page: the use before this one.
    func showUseBefore() { show(screenAt - 1) }

    private func show(_ at: Int) {
        host.defaults.removeObject(forKey: Self.keptScreenUse)
        (screenAt, screenAsked, saidYesToUse, screenSaveFailed) = (at, [], false, false)
        saveWhy = nil
    }

    private func leaveScreen() {
        host.defaults.removeObject(forKey: Self.keptScreenUse)
        guard isScreenAlone else {
            advance()
            return
        }
        explicit = nil
        end()
    }
}
