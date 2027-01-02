import Foundation
import LifeNavigation
import LifeWire

/// What stopped and needs him now, on Settings' first screen: one shows, the rest wait behind it in this order. What was
/// never set up is a step of setup (`SetupProgress`), never one of these.
public enum SettingsAlert: Hashable, Sendable, Identifiable {
    /// Why the AI that builds his memory can't run.
    public enum AIStop: Hashable, Sendable {
        case usedUp(name: String, until: Date)
        case signedOut(name: String)
        /// Life's own reason, when it has one.
        case other(why: String?)
    }

    /// His password may still be typed on the computer's lock screen: first of all, and it can't be put away.
    case leftTyped
    // Life doesn't work now.
    /// The iPhone itself has no internet: nothing is known of the computer.
    case offline
    case outOfReach
    /// The computer refused this phone's pairing: its own id so "Never remind me" for a sleeping computer never hides it.
    case unknownPhone
    case memoryAIStopped(AIStop)
    case accessGone
    // Something is being lost now.
    case backupStopped
    /// A messaging app Life is signed out of, by its source and its name; `fromPhone`: a phone can sign it in again.
    case signedOut(source: String, name: String, fromPhone: Bool = true)
    case pendantFull
    /// Any other computer step that worked and broke.
    case stepStopped(id: String, name: String, about: String?)

    /// The same thing whatever its reason is today: what "remind me later" holds on to.
    public var id: String {
        switch self {
        case .leftTyped: "leftTyped"
        case .offline: "offline"
        case .outOfReach: "outOfReach"
        case .unknownPhone: "unknownPhone"
        case .memoryAIStopped: "memoryAI"
        case .accessGone: "access"
        case .backupStopped: "backup"
        case .signedOut(let source, _, _): "network:\(source)"
        case .pendantFull: "pendantFull"
        case .stepStopped(let id, _, _): "step:\(id)"
        }
    }

    /// Its name in a list of several.
    public var name: String {
        switch self {
        case .leftTyped: "Unlock"
        case .offline: "Internet"
        case .outOfReach, .unknownPhone: "Connection"
        case .memoryAIStopped: "Memory AI"
        case .accessGone: "Access"
        case .backupStopped: "Backup"
        case .signedOut(_, let name, _), .stepStopped(_, let name, _): name
        case .pendantFull: "Pendant"
        }
    }

    /// The same after the first of a list: a product keeps its capital.
    public var nameInside: String {
        switch self {
        case .leftTyped, .memoryAIStopped, .signedOut, .stepStopped: name
        case .offline, .outOfReach, .unknownPhone, .accessGone, .backupStopped, .pendantFull: name.lowercased()
        }
    }

    /// Which of his three things it is about.
    public var thing: SettingsArea {
        switch self {
        case .leftTyped, .outOfReach, .unknownPhone, .memoryAIStopped, .accessGone, .backupStopped, .stepStopped:
            .computer
        case .offline, .signedOut: .phone
        case .pendantFull: .pendant
        }
    }

    /// Everything that needs him, most serious first. What Life hasn't said is left out, never guessed broken, and what
    /// he turned off is settled.
    /// - Parameter isPendantFull: what the phone itself hears from a pendant connected now.
    /// - Parameter isLeftTyped: what this phone holds of its last try (`UnlockMemory`): in reach or not, it stays.
    public static func inOrder(
        isOutOfReach: Bool, isOffline: Bool = false, isUnknownPhone: Bool = false, view: SettingsView?,
        integrations: IntegrationList?,
        isPendantFull: Bool = false, isLeftTyped: Bool = false, now: Date
    ) -> [SettingsAlert] {
        let typed: [SettingsAlert] = isLeftTyped ? [.leftTyped] : []
        // What the computer said before it went away may no longer be so.
        guard !isOutOfReach else {
            let reach: SettingsAlert = isOffline ? .offline : isUnknownPhone ? .unknownPhone : .outOfReach
            return typed + [reach] + (isPendantFull ? [.pendantFull] : [])
        }
        var alerts: [SettingsAlert] = typed
        let on = (integrations?.all ?? []).filter { $0.state != .off }
        if let stop = aiStop(on, view, now) { alerts.append(.memoryAIStopped(stop)) }
        // Life already read something of it: the permission was there and went. Its own step says first that it is back.
        if view?.macStep(fullDiskAccess)?.status != .done,
            on.contains(where: { $0.needsFullDiskAccess && $0.holds != nil })
        {
            alerts.append(.accessGone)
        }
        if isBackupStopped(view) { alerts.append(.backupStopped) }
        for app in on where app.isSignedOut && app.holds != nil {
            if let source = app.network {
                alerts.append(
                    .signedOut(source: source, name: app.name, fromPhone: app.canReconnectFromPhone == true))
            }
        }
        if isPendantFull { alerts.append(.pendantFull) }
        let isGoogleGone = on.contains { $0.holds != nil && $0.isMissing("sign_in", with: "google") }
        let isSignedOut = on.contains { $0.isSignedOut && $0.holds != nil }
        // Each of these has its own card above.
        let said = ["ai", "full_disk_access", "backup"] + (isSignedOut ? ["messaging"] : [])
        for step in view?.setupSteps ?? [] where !said.contains(step.id) {
            guard step.state == .broken || step.id == "google" && step.state == .waiting && isGoogleGone else {
                continue
            }
            alerts.append(.stepStopped(id: step.id, name: step.label, about: step.reason))
        }
        return alerts
    }

    /// The requests for a fix that none of `alerts` already says, so Settings shows each problem once and misses none.
    public static func unsaid(_ fixes: [RequestForOwner], by alerts: [SettingsAlert]) -> [RequestForOwner] {
        let said = Set(alerts.map(\.id))
        return fixes.filter { request in
            let id: String =
                switch request.ref {
                case "fix:broken/ai": "memoryAI"
                case "fix:broken/access": "access"
                case "fix:broken/backup": "backup"
                case let ref where ref.hasPrefix("fix:signed-out/"): "network:\(ref.dropFirst("fix:signed-out/".count))"
                case let ref: "step:\(ref.dropFirst("fix:broken/".count))"
                }
            return !said.contains(id)
        }
    }

    public static let fullDiskAccess = "permission:full_disk_access"

    /// Used up is read from its own account; the rest from what it still lacks, once it has worked before.
    private static func aiStop(_ on: [Integration], _ view: SettingsView?, _ now: Date) -> AIStop? {
        let memory = view?.aiOverview?.memory
        if let memory, let usage = memory.usage, usage.usedPercent >= 100, let until = usage.resetsAt, until > now {
            return .usedUp(name: memory.provider, until: until)
        }
        guard let ai = on.first(where: { $0.id == "ai" }), ai.isKnownStopped else { return nil }
        let step = view?.macStep("ai")?.status
        // Opened at the computer, its step no longer says whether it had worked: what Life holds does.
        let hasWorked =
            ai.state == .broken || step == .broken || step == .waiting && on.contains { $0.holds != nil }
        guard hasWorked else { return nil }
        return ai.isMissing("sign_in") ? .signedOut(name: memory?.provider ?? ai.name) : .other(why: ai.why)
    }

    /// What a backup alert says: an unchecked copy keeps its own title, and the step's own reason wins when present.
    public static func backupWords(for step: ListedSetupStep?) -> (title: String, line: String) {
        if step?.problem == "unchecked" {
            return (
                title: "Backup couldn’t be checked",
                line: step?.reason ?? "The last backup was made, but checking it failed."
            )
        }
        return (
            title: "Backup stopped",
            line: step?.reason ?? "Nothing new is copied."
        )
    }

    /// Opening the step on the computer settles nothing: `waiting` is still what it was. Off by his choice is `done`.
    private static func isBackupStopped(_ view: SettingsView?) -> Bool {
        switch view?.backupStep?.state {
        case .broken: true
        case .waiting: view?.setting("backup")?.value.isOn == true
        case .needed, .working, .done, .skipped, .unknown, nil: false
        }
    }
}

extension SettingsView {
    /// The backup's own setup step, whose reason and problem a backup alert says.
    public var backupStep: ListedSetupStep? { setupSteps?.first { $0.id == "backup" } }
}

extension Integration {
    /// Signed out of its messaging network.
    var isSignedOut: Bool { needsSignIn == true }

    fileprivate func isMissing(_ kind: String, with: String? = nil) -> Bool {
        requirements.contains { $0.kind == kind && $0.done == false && (with == nil || $0.with == with) }
    }

    /// It can't run, for a reason Life has read. A balance it couldn't read proves nothing.
    fileprivate var isKnownStopped: Bool {
        guard state == .broken || state == .waitingOnUser else { return false }
        let unmet = requirements.filter { $0.done == false }
        return unmet.isEmpty || unmet.contains { $0.isUnread != true }
    }
}
