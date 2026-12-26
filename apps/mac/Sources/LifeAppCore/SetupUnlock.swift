import Foundation
import LifeAppWire

/// "Unlock this Mac from your iPhone": Mac onboarding step guiding the user through enabling `host.unlockFromPhone`,
/// approving the embedded root `SMAppService.daemon` in Login Items, and granting Accessibility so Life can wake the
/// hidden Touch ID password field and type the password sent from their iPhone.
extension Setup {
    public var isUnlockEnabled: Bool { unlockFromPhone == true }

    public var isUnlockAccessibilityAllowed: Bool { isAllowed(.control) }

    public var unlockNeedsLoginItemsApproval: Bool { unlockDaemonStatus == .requiresApproval }

    /// Opened directly from Settings or the menu bar on a Mac already set up: ends back where it began.
    var isUnlockAlone: Bool { explicit == .unlock && supervisor.info?.started == true }

    /// Whether an enabled Unlock setup still lacks Login Items approval or Accessibility on this Mac.
    var hasMissingUnlockPermission: Bool {
        guard isUnlockEnabled else { return false }
        if unlockNeedsLoginItemsApproval { return true }
        return !screenAccess.isEmpty && !isUnlockAccessibilityAllowed
    }

    /// Primary button label for the Unlock onboarding step.
    public var unlockAnswer: String {
        if isSavingUnlock { return "Saving…" }
        if unlockSaveFailed { return "Try again" }
        if !isUnlockEnabled { return "Turn it on" }
        if unlockNeedsLoginItemsApproval { return "Open Login Items" }
        if !isUnlockAccessibilityAllowed { return "Allow Accessibility" }
        return isUnlockAlone ? "Done" : "Continue"
    }

    /// Secondary "Not now" skip button: available until both Mac prerequisites are satisfied (or while off).
    public var canLeaveUnlockOff: Bool {
        !isUnlockEnabled || unlockNeedsLoginItemsApproval || !isUnlockAccessibilityAllowed || unlockSaveFailed
    }

    public func enterUnlock() async {
        unlockAskedLoginItems = false
        unlockAskedAccessibility = false
        unlockSaveFailed = false
        saveWhy = nil
        await readSettings(refreshVoice: false)
        await readUnlockAccess()
        if isUnlockEnabled && unlockDaemonStatus == .notRegistered {
            unlockDaemonStatus = host.registerUnlockDaemon()
            supervisor.unlockDaemonNeedsApproval = unlockDaemonStatus == .requiresApproval
        }
    }

    /// Reads live Accessibility status and `SMAppService.daemon` registration state without prompting macOS.
    public func readUnlockAccess() async {
        await readScreenAccess()
        unlockDaemonStatus = host.unlockDaemonStatus()
        supervisor.unlockDaemonNeedsApproval = unlockDaemonStatus == .requiresApproval
    }

    /// Primary action: turns on `host.unlockFromPhone` and registers the root daemon, then guides any missing macOS
    /// approval (Login Items first, Accessibility second), or finishes once ready.
    public func answerUnlock() async {
        guard !isSavingUnlock else { return }
        if screenAccess.isEmpty { await readUnlockAccess() }
        if !isUnlockEnabled {
            isSavingUnlock = true
            defer { isSavingUnlock = false }
            unlockSaveFailed = !(await writeSetting("host.unlockFromPhone", true))
            if unlockSaveFailed {
                saveWhy = "Life couldn’t save your choice. Nothing changed."
                return
            }
            saveWhy = nil
            unlockDaemonStatus = host.registerUnlockDaemon()
            supervisor.unlockDaemonNeedsApproval = unlockDaemonStatus == .requiresApproval
            await readScreenAccess()
            if unlockNeedsLoginItemsApproval {
                openUnlockLoginItems()
                return
            }
            if !isUnlockAccessibilityAllowed {
                await askUnlockAccessibility()
                return
            }
            leaveUnlock()
            return
        }
        if unlockDaemonStatus == .notRegistered {
            unlockDaemonStatus = host.registerUnlockDaemon()
            supervisor.unlockDaemonNeedsApproval = unlockDaemonStatus == .requiresApproval
        }
        if unlockNeedsLoginItemsApproval {
            openUnlockLoginItems()
            return
        }
        if !isUnlockAccessibilityAllowed {
            await askUnlockAccessibility()
            return
        }
        leaveUnlock()
    }

    public func openUnlockLoginItems() {
        unlockAskedLoginItems = true
        keep(.unlock)
        host.defaults.set(true, forKey: Self.returningFromSettings)
        host.openLoginItems()
    }

    public func askUnlockAccessibility() async {
        unlockAskedAccessibility = true
        keep(.unlock)
        host.defaults.set(true, forKey: Self.returningFromSettings)
        let asked = await host.run(["computer-screen", "ask", ScreenPart.control.rawValue])
        saveWhy = asked.code == 0 ? nil : "Life couldn’t open System Settings. Try again."
    }

    /// "Not now": during first-run leaves Unlock off and moves on; when opened alone leaves settings unchanged.
    public func leaveUnlockOff() async {
        guard !isSavingUnlock else { return }
        if !isUnlockAlone && !isUnlockEnabled {
            isSavingUnlock = true
            defer { isSavingUnlock = false }
            unlockSaveFailed = !(await writeSetting("host.unlockFromPhone", false))
            if unlockSaveFailed {
                saveWhy = "Life couldn’t save your choice. Nothing changed."
                return
            }
        }
        leaveUnlock()
    }

    private func leaveUnlock() {
        guard isUnlockAlone else {
            advance()
            return
        }
        explicit = nil
        end()
    }
}
