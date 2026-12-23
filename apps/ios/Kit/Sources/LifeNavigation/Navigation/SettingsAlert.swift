import LifeWire

/// What needs him now, on Settings' first screen: one shows, the rest wait behind it in this order.
public enum SettingsAlert: Hashable, Sendable {
    // Life doesn't work now.
    /// The iPhone itself has no internet: nothing is known of the computer.
    case offline
    case outOfReach
    /// The AI that builds his memory can't run; Life's own reason, when it has one.
    case memoryAIStopped(why: String?)
    case accessGone
    // Something is being lost now.
    case backupStopped
    /// A messaging app Life is signed out of, by its source and its name.
    case signedOut(source: String, name: String)
    case pendantFull
    // Setup unfinished.
    case noBackup
    case canSleep
    /// The rest of setup, as one. Its place in the order; nothing gives it nor draws it yet.
    case setupUnfinished

    /// Which of his three things it is about; nil for setup as a whole.
    public var thing: SettingsArea? {
        switch self {
        case .outOfReach, .memoryAIStopped, .accessGone, .backupStopped, .noBackup, .canSleep: .computer
        case .offline, .signedOut: .phone
        case .pendantFull: .pendant
        case .setupUnfinished: nil
        }
    }

    /// Everything that needs him, most serious first. What Life hasn't said is left out, never guessed broken, and what
    /// he turned off is settled.
    /// - Parameter isPendantFull: what the phone itself hears from a pendant connected now.
    public static func inOrder(
        isOutOfReach: Bool, isOffline: Bool = false, view: SettingsView?, integrations: IntegrationList?,
        isPendantFull: Bool = false, isSetupUnfinished: Bool = false
    ) -> [SettingsAlert] {
        var alerts: [SettingsAlert] = []
        // What the computer said before it went away may no longer be so.
        guard !isOutOfReach else { return [isOffline ? .offline : .outOfReach] + (isPendantFull ? [.pendantFull] : []) }
        let on = (integrations?.all ?? []).filter { $0.state != .off }
        if let ai = on.first(where: { $0.id == "ai" }), ai.isKnownStopped {
            alerts.append(.memoryAIStopped(why: ai.why))
        }
        if on.contains(where: \.needsFullDiskAccess) { alerts.append(.accessGone) }
        let backup = backup(in: view)
        if backup == .backupStopped { alerts.append(.backupStopped) }
        for app in on where app.needsSignIn == true && app.canReconnectFromPhone == true {
            if let source = app.network { alerts.append(.signedOut(source: source, name: app.name)) }
        }
        if isPendantFull { alerts.append(.pendantFull) }
        if backup == .noBackup { alerts.append(.noBackup) }
        if view?.setting("host.neverSleep")?.value.isOn == true, view?.hostPower?.state == "needsGrant" {
            alerts.append(.canSleep)
        }
        if isSetupUnfinished { alerts.append(.setupUnfinished) }
        return alerts
    }

    /// Opening the step on the computer settles nothing: `waiting` is still what it was. Off by his choice is `done`.
    private static func backup(in view: SettingsView?) -> SettingsAlert? {
        switch view?.macStep("backup")?.status {
        case .needed: .noBackup
        case .broken: .backupStopped
        case .waiting: view?.setting("backup")?.value.isOn == true ? .backupStopped : .noBackup
        case .done, .unknown, nil: nil
        }
    }
}

extension Integration {
    /// It can't run, for a reason Life has read. A balance it couldn't read proves nothing.
    fileprivate var isKnownStopped: Bool {
        guard state == .broken || state == .waitingOnUser else { return false }
        let unmet = requirements.filter { $0.done == false }
        return unmet.isEmpty || unmet.contains { $0.isUnread != true }
    }
}
