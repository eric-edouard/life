import Foundation
import LifeAppWire
import Observation

/// Remote unlock is an optional Mac visit. The phone alone can confirm its password and biometrics.
@preconcurrency @MainActor @Observable
public final class SetupUnlock {
    public enum Action: Equatable {
        case pair, register, loginItems, accessibility, enable, finish, retry
    }

    public internal(set) var fromPhone: Bool?
    public internal(set) var daemonStatus: UnlockDaemonStatus = .notRegistered
    var accessibility: PermissionState = .checking
    var registeredThisVisit = false
    public internal(set) var isSaving = false

    private let supervisor: Supervisor
    private let host: SetupHost

    init(supervisor: Supervisor, host: SetupHost) {
        self.supervisor = supervisor
        self.host = host
    }

    public var action: Action {
        guard let info = supervisor.info, supervisor.helperFailure == nil, info.moveParked != true else {
            return .retry
        }
        guard info.phonePaired else { return .pair }
        guard let enabled = info.unlockFromPhone else { return .retry }
        switch daemonStatus {
        // macOS says "not found" of a helper it was never given, as on every new Mac.
        case .notFound, .notRegistered: return .register
        case .requiresApproval: return .loginItems
        case .enabled:
            if accessibility.isOn { return enabled ? .finish : .enable }
            return accessibility == .off || accessibility == .denied ? .accessibility : .retry
        }
    }

    public var canLeaveOff: Bool { action != .finish }

    public func answer(saveWhy: String?, isAlone: Bool) -> String {
        if isSaving { return "Checking…" }
        switch action {
        case .pair: return "Pair phone"
        case .register: return saveWhy == nil ? "Set up unlock" : "Try again"
        case .loginItems: return "Open Login Items"
        case .accessibility: return "Open Settings"
        case .enable: return "Turn it on"
        case .finish: return isAlone ? "Done" : "Continue"
        case .retry: return "Try again"
        }
    }

    /// Reuse the supervisor's serialized unregister path only for a helper started by this visit.
    func resetRegistration() {
        if registeredThisVisit, supervisor.info?.unlockFromPhone == false {
            supervisor.onUnlockFromPhone?(false)
        }
        registeredThisVisit = false
        daemonStatus = .notRegistered
        accessibility = .checking
    }
}

extension Setup {
    public typealias UnlockAction = SetupUnlock.Action

    var isUnlockAlone: Bool { explicit == .unlock && supervisor.info?.started == true }
    public var unlockAnswer: String { unlock.answer(saveWhy: saveWhy, isAlone: isUnlockAlone) }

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
        unlock.daemonStatus = status
        unlock.accessibility = access ?? .fail
        supervisor.unlockDaemonNeedsApproval = supervisor.info?.unlockFromPhone == true && status == .requiresApproval
    }

    /// A tap authorizes only the step it named. Never run a different action if a grant changed in the meantime.
    public func answerUnlock() async {
        guard !unlock.isSaving, step == .unlock else { return }
        let action = unlock.action
        let attempt = permissionAttempt
        unlock.isSaving = true
        defer { unlock.isSaving = false }
        saveWhy = nil
        await supervisor.refresh()
        guard attempt == permissionAttempt, step == .unlock else { return }
        await readUnlockAccess()
        guard attempt == permissionAttempt, step == .unlock, action == unlock.action, !Task.isCancelled else { return }
        switch action {
        case .pair:
            jump(to: .pair)
        case .register:
            unlock.daemonStatus = host.registerUnlockDaemon()
            switch unlock.daemonStatus {
            case .enabled, .requiresApproval:
                unlock.registeredThisVisit = supervisor.info?.unlockFromPhone == false
                await readUnlockAccess()
            case .notRegistered, .notFound:
                saveWhy = "Life couldn’t register the background helper. Try again."
            }
        case .loginItems:
            host.openLoginItems()
        case .accessibility:
            await host.askPermission(.accessibility, unlock.accessibility)
        case .enable:
            // No switch to roll back on decline, close or restart. The supervisor adopts the registered helper.
            let saved = await writeSetting("host.unlockFromPhone", true)
            if saved { unlock.registeredThisVisit = false }
            guard attempt == permissionAttempt, step == .unlock, saved else { return }
            await supervisor.refresh()
            await readUnlockAccess()
            if attempt == permissionAttempt, unlock.action == .enable {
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
        unlock.resetRegistration()
        // Nothing brings him back to unlock. An explicit visit keeps no step, so the return record goes on its own.
        clearPermissionReturnRecord()
        if host.defaults.string(forKey: Self.keptStep) == SetupStep.unlock.rawValue {
            host.defaults.removeObject(forKey: Self.keptStep)
        }
    }

    public func leaveUnlockOff() async {
        guard !unlock.isSaving, step == .unlock else { return }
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
