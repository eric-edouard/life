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
    /// It failed, and its volume couldn't be removed: the next launch does it.
    public var isLeftover: Bool?
    /// A new Life's folder, with nothing in it yet: until `inPlace` all of it is undone, and the next launch begins again.
    public var isNewLife: Bool?

    public init(
        id: String? = nil, bytes: Int64? = nil, name: String, uuid: String, step: Step, jobs: [String],
        seen: String? = nil, isNewLife: Bool? = nil
    ) {
        self.id = id
        self.bytes = bytes
        self.name = name
        self.uuid = uuid
        self.step = step
        self.jobs = jobs
        self.seen = seen
        self.isNewLife = isNewLife
    }
}

public enum StorageConversionRefusal: String, Codable, Error, Sendable {
    case space, volume, key, approval, busy, copy, changed, mount
}

/// Why the last try ended with nothing changed, for the screen.
public struct StorageConversionFailure: Codable, Equatable, Sendable {
    public let id: String?
    public let missingBytes: Int64?
    public var requiredBytes: Int64?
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
    public let error: String?
}

package struct StorageDeletion: Codable, Sendable {
    package let id: String
    package let freedBytes: Int64
    package init(id: String, freedBytes: Int64) {
        self.id = id
        self.freedBytes = freedBytes
    }
}

package struct StorageConversionRequest: Codable, Sendable {
    package let id: String
    package let at: Int64
    package let swappedAt: Int64?
    package let hasVoice: Bool?
}

package struct StorageConversionOriginal: Codable, Sendable {
    package let uuid: String
    package let name: String
    package let inode: String
    package let bytes: Int64
    package let swappedAt: Int64
    package let boot: String
    package var opened: String?
    package var device: Int32?
    package init(uuid: String, name: String, inode: String, bytes: Int64, swappedAt: Int64, boot: String) {
        self.uuid = uuid
        self.name = name
        self.inode = inode
        self.bytes = bytes
        self.swappedAt = swappedAt
        self.boot = boot
    }
}
