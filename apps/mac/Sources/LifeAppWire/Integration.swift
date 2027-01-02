import LifeWire

/// The Mac's setup and menu projections of Life's shared integration shape.
extension Integration {
    /// Whether he turned it on: anything but off has a row in the menu.
    public var isSwitchedOn: Bool { state != .off }

    /// Whether a pendant is actually paired (matches Windows `tray.ts`: an unpaired phone reports `done: false`).
    public var isPendantPaired: Bool {
        requirements.first { $0.kind == "device" && $0.what == "pendant" }?.done ?? true
    }

    /// The permission macOS grants by hand in System Settings, when this integration needs it.
    public var fullDiskAccessRequirement: Requirement? {
        requirements.first { $0.kind == "permission" && $0.check == "full_disk_access" }
    }

    /// Whether this integration declares a Full Disk Access requirement (regardless of whether granted yet).
    public var requiresFullDiskAccess: Bool { fullDiskAccessRequirement != nil }
    /// Confirmed missing: a check that couldn't be read proves no refusal.
    public var isMissingFullDiskAccess: Bool { needsFullDiskAccess }
}

extension Integration.HowFarBack {
    /// The tapped range, else Life's pick, else the first offered range.
    public func choice(for far: String?) -> Choice? {
        choices.first { $0.from == far } ?? choices.first { $0.pick == true } ?? choices.first
    }
}

extension Integration {
    /// Only an unmet Full Disk Access permission on a blocked row warrants opening System Settings (never an absent local library).
    public var menuOpensDiskAccess: Bool {
        isMissingFullDiskAccess && state == .waitingOnUser && storeAbsent != true
    }

    /// Only offer bridge sign-in when the bridge itself needs it, never for missing disk access.
    public var menuShowsSignIn: Bool {
        needsSignIn == true && !menuOpensDiskAccess && storeAbsent != true
    }

    /// The setup page that fixes what a check proved missing from Google or the AI. Nil while it works or is off, and for an
    /// outage or a check that couldn't be read: neither proves anything of his to do.
    public var menuSetupPage: String? {
        let missing = requirements.first { $0.done == false && $0.kind != "device" && $0.optional != true }
        switch (id, state) {
        case ("google", .waitingOnUser): return missing?.isUnread == true ? nil : "sources"
        case ("ai", .waitingOnUser): return missing?.isUnread == true ? nil : "ai"
        case ("ai", .broken):
            // Memory's own key comes first and is undone here only when refused. Offline, what the portraits lack may follow.
            return requirements.first?.kind == "key" && requirements.first == missing ? "ai" : nil
        default: return nil
        }
    }

    /// The row's title in the menu bar: a stopped voice service names itself plainly.
    public var menuTitle: String {
        id == "voice" && state == .broken ? "Voice service stopped" : name
    }

    public var menuStatus: String {
        if state == .unknown { return "Status unavailable" }
        if let why, !why.isEmpty { return why }
        if let backfill, !backfill.isEmpty { return backfill }
        switch state {
        case .connecting:
            return id == "pendant" ? "Waiting for speech to sync from your phone" : "Connecting…"
        case .working: return holds ?? "Working"
        case .broken: return "Can’t connect"
        case .waitingOnUser: return "Needs setup"
        case .off: return "Off"
        case .unknown: return "Status unavailable"
        }
    }

    public var menuHelp: String {
        switch id {
        case "pendant":
            return "Open Life on your phone to check the pendant connection and sync progress."
        case "source:photos":
            return
                "Life looks in Pictures for Photos Library.photoslibrary. Check that the library is there and opens in Photos."
        default:
            return privacy
        }
    }
}
