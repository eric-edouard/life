/// Persisted state and backup verification metadata for `StorageConversion`.
public struct StorageConversionJournal: Codable, Equatable, Sendable {
    public enum Step: Int, Codable, Sendable {
        /// The volume may or may not exist: found by its name.
        case making
        /// Volume, key and `fstab` line are there. Life's folder is still the original.
        case ready
        /// The copy is whole and compared. From here the volume takes the folder's place.
        case copied
        /// Life may write to the volume: never back to the original.
        case inPlace
    }
    public let id: String?
    public var bytes: Int64?
    public let name: String
    public var uuid: String
    public var step: Step
    /// Life's launchd jobs that were loaded, to load again.
    public var jobs: [String]
    /// The original as it was when the copy matched it: written to since, it is the one to keep.
    public var seen: String?

    public init(id: String? = nil, bytes: Int64? = nil, name: String, uuid: String, step: Step, jobs: [String], seen: String? = nil) {
        self.id = id
        self.bytes = bytes
        self.name = name
        self.uuid = uuid
        self.step = step
        self.jobs = jobs
        self.seen = seen
    }
}

public enum StorageConversionRefusal: String, Codable, Error, Sendable {
    case space, volume, key, approval, busy, copy, changed, mount
}

/// Why the last try ended with nothing changed, for the screen.
public struct StorageConversionFailure: Codable, Equatable, Sendable {
    public let id: String?
    public let missingBytes: Int64?
    public let why: StorageConversionRefusal
    public let at: Int64

    public init(id: String? = nil, missingBytes: Int64? = nil, why: StorageConversionRefusal, at: Int64) {
        self.id = id
        self.missingBytes = missingBytes
        self.why = why
        self.at = at
    }
}

/// Subset of `state/backup.json` checked before a conversion starts.
public struct StorageConversionBackup: Decodable, Sendable {
    public let verifiedAt: String?
    public let verifiedHostId: String?
    public let verifyError: String?
}
