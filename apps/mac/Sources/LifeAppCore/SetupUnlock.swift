import Foundation
import LifeAppWire

/// Remote unlock is an optional Mac visit. The phone alone can confirm its password and biometrics.
extension Setup {
    public enum UnlockAction: Equatable {
        case pair, register, loginItems, accessibility, enable, finish, retry
    }

    var isUnlockAlone: Bool { explicit == .unlock && supervisor.info?.started == true }

    public var unlockAction: UnlockAction {
        guard let info = supervisor.info, supervisor.helperFailure == nil, info.moveParked != true else {
            return .retry
        }
        guard info.phonePaired else { return .pair }
        guard let enabled = info.unlockFromPhone else { return .retry }
        switch unlockDaemonStatus {
        // macOS says "not found" of a helper it was never given, as on every new Mac.
        case .notFound, .notRegistered: return .register
        case .requiresApproval: return .loginItems
        case .enabled:
            if unlockAccessibility.isOn { return enabled ? .finish : .enable }
            return unlockAccessibility == .off || unlockAccessibility == .denied ? .accessibility : .retry
        }
    }

    public var unlockAnswer: String {
        if isSavingUnlock { return "Checking…" }
        switch unlockAction {
        case .pair: return "Pair phone"
        case .register: return saveWhy == nil ? "Set up unlock" : "Try again"
        case .loginItems: return "Open Login Items"
        case .accessibility: return "Open Settings"
        case .enable: return "Turn it on"
        case .finish: return isUnlockAlone ? "Done" : "Continue"
        case .retry: return "Try again"
        }
    }

    public var canLeaveUnlockOff: Bool { unlockAction != .finish }

    public func enterUnlock() async {
        saveWhy = nil
        await readUnlockAccess()
    }

    /// Check the app's own Accessibility grant. Screen Recording is unrelated to unlock.
    public func readUnlockAccess() async {
        guard step == .unlock else { return }
        guard supervisor.info?.phonePaired == true else {
            cancelUnlockSetup()
            return
        }
        let attempt = permissionAttempt
        let status = host.unlockDaemonStatus()
        let access = status == .enabled ? await host.readPermissions(false).states[.accessibility] : nil
        guard attempt == permissionAttempt, step == .unlock, !Task.isCancelled else { return }
        unlockDaemonStatus = status
        unlockAccessibility = access ?? .fail
        supervisor.unlockDaemonNeedsApproval = supervisor.info?.unlockFromPhone == true && status == .requiresApproval
    }

    /// A tap authorizes only the step it named. Never run a different action if a grant changed in the meantime.
    public func answerUnlock() async {
        guard !isSavingUnlock, step == .unlock else { return }
        let action = unlockAction
        let attempt = permissionAttempt
        isSavingUnlock = true
        defer { isSavingUnlock = false }
        saveWhy = nil
        await supervisor.refresh()
        guard attempt == permissionAttempt, step == .unlock else { return }
        await readUnlockAccess()
        guard attempt == permissionAttempt, step == .unlock, action == unlockAction, !Task.isCancelled else { return }
        switch action {
        case .pair:
            jump(to: .pair)
        case .register:
            unlockDaemonStatus = host.registerUnlockDaemon()
            switch unlockDaemonStatus {
            case .enabled, .requiresApproval:
                registeredUnlockThisVisit = supervisor.info?.unlockFromPhone == false
                await readUnlockAccess()
            case .notRegistered, .notFound:
                saveWhy = "Life couldn’t register the background helper. Try again."
            }
        case .loginItems:
            host.openLoginItems()
        case .accessibility:
            await host.askPermission(.accessibility, unlockAccessibility)
        case .enable:
            // No switch to roll back on decline, close or restart. The supervisor adopts the registered helper.
            let saved = await writeSetting("host.unlockFromPhone", true)
            if saved { registeredUnlockThisVisit = false }
            guard attempt == permissionAttempt, step == .unlock, saved else { return }
            await supervisor.refresh()
            await readUnlockAccess()
            if attempt == permissionAttempt, unlockAction == .enable {
                saveWhy = "Life couldn’t confirm the change. Try again."
            }
        case .finish:
            leaveUnlock()
        case .retry:
            break
        }
    }

    /// Reuse the supervisor's serialized unregister path only for a helper started by this visit.
    func cancelUnlockSetup() {
        if registeredUnlockThisVisit, supervisor.info?.unlockFromPhone == false {
            supervisor.onUnlockFromPhone?(false)
        }
        registeredUnlockThisVisit = false
        unlockDaemonStatus = .notRegistered
        unlockAccessibility = .checking
        // Nothing brings him back to unlock. An explicit visit keeps no step, so the return record goes on its own.
        clearPermissionReturnRecord()
        if host.defaults.string(forKey: Self.keptStep) == SetupStep.unlock.rawValue {
            host.defaults.removeObject(forKey: Self.keptStep)
        }
    }

    public func leaveUnlockOff() async {
        guard !isSavingUnlock, step == .unlock else { return }
        leaveUnlock()
    }

    private func leaveUnlock() {
        cancelUnlockSetup()
        guard isUnlockAlone else {
            advance()
            return
        }
        explicit = nil
        end()
    }
}
