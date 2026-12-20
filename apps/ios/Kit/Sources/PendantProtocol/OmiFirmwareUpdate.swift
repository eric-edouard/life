import Foundation

/// Updating an Omi's firmware from Life: which Omi may take the image the app carries, what that image is, and how one
/// update runs. The upload is MCUmgr over Bluetooth (the app's `OmiFirmwareUpdater`), as in Omi's own app; every CV1
/// firmware from 3.0.2 to 3.0.26 builds its SMP service in (`CONFIG_NCS_SAMPLE_MCUMGR_BT_OTA_DFU`, `omi.conf`). Its
/// MCUboot overwrites the running image (`SB_CONFIG_MCUBOOT_MODE_OVERWRITE_ONLY`): there is no way back once it restarts.
public enum OmiFirmwareUpdate {
    /// Device Information's model number (0x2A24, `CONFIG_BT_DIS_MODEL`) on every CV1 firmware. Its hardware revision
    /// isn't checked: 3.0.2 to 3.0.9 report "Based Hardware Omi", later ones "5.0".
    public static let cv1Model = "Omi CV 1"
    /// Omi's own floor (`kFirmwareUpdateMinBattery`): below it, only an Omi on its charger may start.
    public static let minimumBattery = 30

    /// Never offered below 3.0.6: every 3.0.2 to 3.0.5 build carries the stock MCUboot, and Omi's own floor was 3.0.6
    /// (`omi/firmware/docs/cv1-bootloader-release-audit.md`). Life can't use or update such an Omi.
    public static let oldestUpdatable = [3, 0, 6]

    /// Which revisions may take the bundled image (evidence: BasedHardware/omi, 19 Dec 2026).
    /// - 3.0.20 and 3.0.21 never: units shipped on 3.0.21 carry a stock MCUboot without the SD card prelude, which
    ///   can't read the uploaded image and erases it (`omi/firmware/docs/cv1-manufacturing-and-field-recovery.md`,
    ///   issue #23940). Omi saw 63 of 127 installs from 3.0.21 fail (`not_installed`) and set its release's
    ///   `minimum_firmware_required` to 3.0.22 (PR #28982). A 3.0.20 or 3.0.21 revision can't tell that loader apart.
    ///   They sync as they are.
    /// - 3.0.6 to 3.0.19: their loaders have the prelude (the audit above); Omi's jig installed over BLE from 3.0.19.
    ///   Their audio is in LittleFS on the SD card, which 3.0.20 and later don't read: an empty ring starts at 0
    ///   (`load_ring_metadata`), so what they recorded can't be read after the update.
    /// - 3.0.22 to 3.0.25: Omi's own release takes them; their ring keeps its records across the update.
    public static let skippedRevisions: (first: [Int], last: [Int]) = ([3, 0, 20], [3, 0, 21])

    /// Whether this Omi may take an image of `imageVersion`: a CV1 on a readable revision from `oldestUpdatable`, older
    /// than the image and not one of `skippedRevisions`. An unreadable revision is never offered.
    public static func isOffered(kind: DeviceKind?, model: String?, revision: String?, imageVersion: [Int]) -> Bool {
        guard let version = cv1Version(kind: kind, model: model, revision: revision) else { return false }
        return !precedes(version, oldestUpdatable) && precedes(version, imageVersion) && !isSkipped(version)
    }

    /// A CV1 below `oldestUpdatable`: Life can't use or update its firmware.
    public static func isTooOldToUpdate(kind: DeviceKind?, model: String?, revision: String?) -> Bool {
        cv1Version(kind: kind, model: model, revision: revision).map { precedes($0, oldestUpdatable) } ?? false
    }

    /// A CV1 an update may take, from `oldestUpdatable`: below `OmiFirmware.oldestSpoken`, the Omis the update card
    /// offers to.
    public static func isUpdatable(model: String?, revision: String?) -> Bool {
        cv1Version(kind: .omi, model: model, revision: revision).map { !precedes($0, oldestUpdatable) } ?? false
    }

    /// Its revision as numbers when it is a CV1: model "Omi CV 1", or no model read and a 3.x revision (DevKits report
    /// 1.x and 2.x, Omi Glass another model).
    static func cv1Version(kind: DeviceKind?, model: String?, revision: String?) -> [Int]? {
        guard kind == .omi, let version = revision.flatMap(OmiFirmware.version) else { return nil }
        switch trimmed(model) {
        case cv1Model: return version
        case nil, "": return version.first == 3 ? version : nil
        default: return nil
        }
    }

    /// Whether what it recorded before can't be read after the update (LittleFS firmware, 3.0.19 and older).
    public static func losesEarlierRecordings(_ revision: String?) -> Bool {
        guard let version = revision.flatMap(OmiFirmware.version) else { return false }
        return precedes(version, skippedRevisions.first)
    }

    /// Battery and charger allow a start: an unknown battery doesn't.
    public static func hasPowerToStart(battery: Int?, isCharging: Bool) -> Bool {
        isCharging || (battery ?? -1) >= minimumBattery
    }

    /// "3.0.19" for any revision the firmware gave ("v3.0.19-beta" too), `nil` when it reads as no version.
    public static func versionWords(_ revision: String?) -> String? {
        revision.flatMap(OmiFirmware.version).map { $0.map(String.init).joined(separator: ".") }
    }

    /// On these CV1 revisions the phone cannot tell if the bootloader can install an update.
    public static func skipsWirelessUpdate(model: String?, revision: String?) -> Bool {
        cv1Version(kind: .omi, model: model, revision: revision).map(isSkipped) ?? false
    }

    static func isSkipped(_ version: [Int]) -> Bool {
        !precedes(version, skippedRevisions.first) && !precedes(skippedRevisions.last, version)
    }

    /// `a < b`, 3.1 read as 3.1.0.
    static func precedes(_ a: [Int], _ b: [Int]) -> Bool {
        let length = max(a.count, b.count)
        func padded(_ parts: [Int]) -> [Int] { parts + Array(repeating: 0, count: length - parts.count) }
        return padded(a).lexicographicallyPrecedes(padded(b))
    }

    private static func trimmed(_ value: String?) -> String? {
        value?.trimmingCharacters(in: .whitespacesAndNewlines.union(.controlCharacters))
    }
}

/// An MCUboot image's header (`image.h`): its magic and the version it was signed with, which is the version the Omi
/// reports once it runs it (`CONFIG_MCUBOOT_IMGTOOL_SIGN_VERSION` beside `CONFIG_BT_DIS_FW_REV_STR`).
public struct MCUbootImage: Sendable, Equatable {
    public static let magic: UInt32 = 0x96f3_b83d
    public let version: [Int]
    public let size: Int

    /// `nil` unless `data` starts with an MCUboot header whose body fits in it.
    public init?(_ data: Data) {
        let bytes = [UInt8](data.prefix(24))
        guard bytes.count == 24 else { return nil }
        func u16(_ at: Int) -> Int { Int(bytes[at]) | Int(bytes[at + 1]) << 8 }
        func u32(_ at: Int) -> UInt32 { (0..<4).reduce(0) { $0 | UInt32(bytes[at + $1]) << (8 * $1) } }
        guard u32(0) == Self.magic, u16(8) + Int(u32(12)) <= data.count else { return nil }
        version = [Int(bytes[20]), Int(bytes[21]), u16(22)]
        size = data.count
    }

    public var versionWords: String { version.map(String.init).joined(separator: ".") }
}

/// What the uploader and the link report during an update.
public enum OmiUpdateEvent: Sendable, Equatable {
    case sent(bytes: Int, of: Int)
    /// The image is on the Omi and the uploader moved on: it is marked and the Omi restarts into it.
    case uploaded
    /// The uploader is done, whether it says it succeeded or not: only the revision read afterwards says.
    case uploaderEnded(failed: Bool)
    /// The firmware revision read on the first link after the uploader ended.
    case revisionRead(String)
}

public enum OmiUpdateState: Sendable, Equatable {
    case idle
    case uploading(sent: Int, total: Int)
    /// Sent: the Omi installs it, restarts, and Life reads its version again.
    case restarting
    case installed
    /// It restarted on its old firmware: the image didn't install. Never retried by Life.
    case notInstalled(revision: String)
    /// The upload stopped before the Omi was told to install: it runs its old firmware, untouched. Try again is safe.
    case uploadFailed(timedOut: Bool)
    /// It didn't come back within `OmiUpdateRun.restartLimit`: check again reads its version, nothing is sent again.
    case unreachable

    public var isRunning: Bool {
        switch self {
        case .uploading, .restarting: true
        case .idle, .installed, .notInstalled, .uploadFailed, .unreachable: false
        }
    }

    /// The telemetry reason for an outcome that isn't installed.
    public var failureReason: String? {
        switch self {
        case .uploadFailed(let timedOut): timedOut ? "timed_out" : "upload_failed"
        case .notInstalled: "not_installed"
        case .unreachable: "no_reconnect"
        case .idle, .uploading, .restarting, .installed: nil
        }
    }
}

/// One update's states, from its events and the time since it began: every wait is bounded. Pure.
public struct OmiUpdateRun: Sendable, Equatable {
    /// Upload with no byte sent for this long has failed (connecting counts, iOS's pairing request included).
    public static let stallLimit: Duration = .seconds(60)
    /// The whole upload: about a minute at Bluetooth's pace for 270 KB.
    public static let uploadLimit: Duration = .seconds(300)
    /// MCUboot copies the image, the Omi restarts, the link comes back and its version is read.
    public static let restartLimit: Duration = .seconds(180)

    public private(set) var state: OmiUpdateState
    public let imageVersion: [Int]
    public private(set) var hasUploaderEnded = false
    private var changedAt: Duration = .zero

    public init(imageVersion: [Int], total: Int) {
        self.imageVersion = imageVersion
        state = .uploading(sent: 0, total: total)
    }

    public mutating func apply(_ event: OmiUpdateEvent, at elapsed: Duration) {
        switch (event, state) {
        case (.sent(let bytes, let total), .uploading(let sent, _)) where bytes > sent:
            state = .uploading(sent: bytes, total: total)
            changedAt = elapsed
        case (.uploaded, .uploading), (.uploaderEnded(failed: false), .uploading):
            state = .restarting
            changedAt = elapsed
            hasUploaderEnded = event != .uploaded
        case (.uploaderEnded(failed: true), .uploading):
            state = .uploadFailed(timedOut: false)
        case (.uploaderEnded, .restarting):
            hasUploaderEnded = true
            changedAt = elapsed
        case (.revisionRead(let revision), .restarting) where hasUploaderEnded,
            (.revisionRead(let revision), .unreachable):
            let isNew = OmiFirmware.version(revision).map { !OmiFirmwareUpdate.precedes($0, imageVersion) } ?? false
            state = isNew ? .installed : .notInstalled(revision: revision)
        default: break
        }
    }

    /// Time passed with no event: past a limit it failed.
    public mutating func tick(at elapsed: Duration) {
        switch state {
        case .uploading where elapsed - changedAt >= Self.stallLimit || elapsed >= Self.uploadLimit:
            state = .uploadFailed(timedOut: true)
        case .restarting where elapsed - changedAt >= Self.restartLimit:
            state = .unreachable
        default: break
        }
    }
}
