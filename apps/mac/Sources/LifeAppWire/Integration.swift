import LifeWire

/// The Mac's setup and menu projections of Life's shared integration shape.
extension Integration {
    /// Whether he turned it on: anything but off has a row in the menu.
    public var isSwitchedOn: Bool { state != .off }

    /// The permission macOS grants by hand in System Settings, when this integration needs it.
    public var fullDiskAccessRequirement: Requirement? {
        requirements.first { $0.kind == "permission" && $0.check == "full_disk_access" }
    }

    /// Whether this integration declares a Full Disk Access requirement (regardless of whether granted yet).
    public var requiresFullDiskAccess: Bool { fullDiskAccessRequirement != nil }
    public var isMissingFullDiskAccess: Bool { fullDiskAccessRequirement?.done == false }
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

    /// Only offer bridge sign-in when the bridge itself needs it, never for missing disk access or a broken Desktop reader.
    public var menuShowsSignIn: Bool {
        needsSignIn == true && !menuOpensDiskAccess && storeAbsent != true
            && !(id == "network:whatsapp" && state == .broken)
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
        case "network:whatsapp":
            if state == .working { return privacy }
            if storeAbsent == true {
                return
                    "Open WhatsApp Desktop on this Mac and link it if it shows a QR code. Life reads local chats separately from signing in to send."
            }
            if state == .connecting {
                return
                    "Life copies WhatsApp chats from this Mac in passes. Existing chats stay readable while it finishes."
            }
            return
                "Open WhatsApp on this Mac and check that your chats are visible. Life reads the Mac app separately from signing in to send."
        case "source:photos":
            return
                "Life looks in Pictures for Photos Library.photoslibrary. Check that the library is there and opens in Photos."
        default:
            return privacy
        }
    }
}
