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
