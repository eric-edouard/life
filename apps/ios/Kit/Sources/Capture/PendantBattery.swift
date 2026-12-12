/// Standard BLE battery reporting (0x2A19): percent state of charge.
enum PendantBattery {
    /// Values outside this range are ignored (UNVERIFIED as a percent on some firmware).
    static let stateOfChargeRange: ClosedRange<Int64> = 0...100
}
