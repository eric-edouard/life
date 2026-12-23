import Foundation
import LifeAppWire

/// What "Let your computer reach you" needs from macOS, in the order the page asks (`life computer-screen`): the raw
/// values are the helper's checks.
public enum ScreenPart: String, CaseIterable, Sendable {
    case screen = "screen_recording"
    case microphone
    case control = "accessibility"

    var answer: String {
        switch self {
        case .screen: "Turn it on"
        case .microphone: "Next: Microphone"
        case .control: "Next: Control"
        }
    }
}

/// "Let your computer reach you": his screen on his phone and his calls, one page with one answer that walks through what
/// macOS still keeps from Life. His yes is `host.screenOnPhone` and each permission is macOS' own word, so a Quit & Reopen
/// in the middle goes on exactly where he was. Windows' twin is `setup-computer-screen.js`.
extension Setup {
    /// He said yes to it.
    public var isScreenChosen: Bool { screenOnPhone == true }

    public func isAllowed(_ part: ScreenPart) -> Bool { screenAccess[part.rawValue] == "done" }

    /// The part the answer asks next: missing, and not asked on this visit. One he left off is never asked twice.
    private var nextPart: ScreenPart? {
        ScreenPart.allCases.first { !isAllowed($0) && !screenAsked.contains($0) }
    }

    public var screenAnswer: String {
        guard isScreenChosen else { return ScreenPart.screen.answer }
        return nextPart?.answer ?? (isScreenAlone ? "Done" : "Continue")
    }

    /// "Not now", while something is still his to turn on.
    public var canLeaveScreenOff: Bool { !isScreenChosen || nextPart != nil }

    /// Opened from his settings on a Mac already set up: the page alone, which ends where it began.
    var isScreenAlone: Bool { explicit == .computerScreen && supervisor.info?.started == true }

    public func enterScreen() async {
        screenAsked = []
        await readScreenAccess()
        await readSettings(refreshVoice: false)
    }

    /// What macOS allows now, silently; a failed read keeps the last one.
    public func readScreenAccess() async {
        let read = await host.run(["computer-screen", "status"])
        guard case .success(let access) = HelperRead.parse([String: String].self, code: read.code, out: read.out)
        else { return }
        screenAccess = access
    }

    /// The cream answer: turn it on, ask the next part, or go on with what he allowed.
    public func answerScreen() async {
        guard !isSavingScreen else { return }
        isSavingScreen = true
        defer { isSavingScreen = false }
        if isScreenChosen, nextPart == nil {
            // His calls are heard and his screen read only through that one permission; a microphone he refused leaves the
            // other side of a call.
            guard await writeRemembering(isAllowed(.screen)) else { return }
            leaveScreen()
            return
        }
        if !isScreenChosen {
            guard await writeSetting("host.screenOnPhone", true) else { return }
        }
        if screenAccess.isEmpty { await readScreenAccess() }
        if let nextPart { await ask(nextPart) }
    }

    /// Shows him one permission: macOS' question the first time, its pane after that.
    public func ask(_ part: ScreenPart) async {
        screenAsked.removeAll { $0 == part }
        screenAsked.append(part)
        // Screen Recording is on only once Life is opened again, which macOS offers: Life comes back to this page.
        keep(step)
        host.defaults.set(true, forKey: Self.returningFromSettings)
        let asked = await host.run(["computer-screen", "ask", part.rawValue])
        saveWhy = asked.code == 0 ? nil : "Life couldn’t open System Settings. Try again."
    }

    /// "Not now": in setup it stays off, all of it; from his settings, on a Mac already set up, nothing changes.
    public func leaveScreenOff() async {
        guard !isSavingScreen else { return }
        if !isScreenAlone {
            isSavingScreen = true
            defer { isSavingScreen = false }
            guard await writeSetting("host.screenOnPhone", false), await writeRemembering(false) else { return }
        }
        leaveScreen()
    }

    /// What it remembers: his calls, and the words on his screen.
    private func writeRemembering(_ on: Bool) async -> Bool {
        for (key, isOn) in [("voice.listensToCalls", listensToCalls), ("screen.remembersWords", remembersWords)]
        where (isOn == true) != on {
            guard await writeSetting(key, on) else { return false }
        }
        return true
    }

    private func leaveScreen() {
        guard isScreenAlone else {
            advance()
            return
        }
        explicit = nil
        end()
    }
}
