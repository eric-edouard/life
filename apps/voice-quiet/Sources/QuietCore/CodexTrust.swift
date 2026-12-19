import Foundation
import Synchronization

/// Managed Codex verification, Security.framework Apple-anchored verification, byte-bound 0700/0500 staging,
/// and standalone context-scoped compatibility caching for the Mac voice helper (D01, D02, D05).
public enum CodexTrust {
    /// Target macOS CPU architecture for native Codex binary validation.
    public enum Architecture: Equatable, Sendable {
        /// Apple Silicon (`arm64`).
        case arm64
        /// Intel 64-bit (`x86_64`).
        case x64

        /// Current host architecture.
        public static var current: Self {
            #if arch(arm64)
                return .arm64
            #else
                return .x64
            #endif
        }

        internal var label: String {
            switch self {
            case .arm64: "arm64"
            case .x64: "x64"
            }
        }

        internal var cpuType: UInt32 {
            switch self {
            case .arm64: CodexTrust.cpuTypeArm64
            case .x64: CodexTrust.cpuTypeX64
            }
        }
    }

    /// Snapshot of a staged binary's path, content digest, and inode identity.
    public struct BinaryIdentity: Equatable, Sendable {
        /// Canonical path of the staged file.
        public let path: String
        /// Hex-encoded SHA-256 content digest.
        public let sha256: String
        /// Device ID (`st_dev`).
        public let dev: UInt64
        /// Inode number (`st_ino`).
        public let ino: UInt64
        /// File size in bytes (`st_size`).
        public let size: Int64
        /// Modification timestamp seconds.
        public let mtimeSec: Int
        /// Modification timestamp nanoseconds.
        public let mtimeNsec: Int
        /// Metadata change timestamp seconds.
        public let ctimeSec: Int
        /// Metadata change timestamp nanoseconds.
        public let ctimeNsec: Int

        /// Creates a binary identity snapshot.
        public init(
            path: String,
            sha256: String,
            dev: UInt64,
            ino: UInt64,
            size: Int64,
            mtimeSec: Int,
            mtimeNsec: Int,
            ctimeSec: Int,
            ctimeNsec: Int
        ) {
            self.path = path
            self.sha256 = sha256
            self.dev = dev
            self.ino = ino
            self.size = size
            self.mtimeSec = mtimeSec
            self.mtimeNsec = mtimeNsec
            self.ctimeSec = ctimeSec
            self.ctimeNsec = ctimeNsec
        }
    }

    /// Publisher-verified executable staged in a private `0700`/`0500` directory.
    public struct StagedBinary: Equatable, Sendable {
        /// Original discovered source path.
        public let sourcePath: String
        /// Private read-only staged path executed at launch.
        public let stagedPath: String
        /// Verified digest and inode identity of `stagedPath`.
        public let identity: BinaryIdentity

        /// Creates a staged binary record.
        public init(sourcePath: String, stagedPath: String, identity: BinaryIdentity) {
            self.sourcePath = sourcePath
            self.stagedPath = stagedPath
            self.identity = identity
        }
    }

    /// Active version record inside `<VOICE_CODEX_ROOT>/active.json`, pointing to `<root>/versions/<sha256>/codex`.
    public struct ManagedActive: Equatable, Sendable, Decodable {
        /// Semantic or release version string for the active binary.
        public let version: String
        /// Lowercase 64-character SHA-256 digest of the active binary.
        public let sha256: String

        /// Creates an active manifest entry.
        public init(version: String, sha256: String) {
            self.version = version
            self.sha256 = sha256
        }
    }

    /// Active manifest written under `<VOICE_CODEX_ROOT>/active.json`.
    public struct ManagedManifest: Equatable, Sendable, Decodable {
        /// Active binary pointer.
        public let active: ManagedActive
        /// Optional model slug stored alongside the active version.
        public let model: String?

        /// Creates a managed manifest record.
        public init(active: ManagedActive, model: String? = nil) {
            self.active = active
            self.model = model
        }
    }

    /// Machine-readable reason a Codex candidate was rejected.
    public enum RejectionCode: Equatable, Sendable {
        /// Active binary SHA-256 digest does not match `active.json`.
        case digestMismatch
        /// Managed root or `active.json` manifest is malformed, symlinked, or invalid.
        case invalidManifest
        /// Candidate missing or broken symlink.
        case missing
        /// Staging or hashing failed.
        case stageFailed
        /// OS publisher signature failed verification.
        case untrustedSignature
        /// Candidate or its parent directory is world-writable.
        case worldWritable
        /// Native executable architecture does not match the host.
        case wrongArch
        /// File is not a valid native Mach-O executable.
        case wrongFormat
    }

    /// Detailed rejection for one Codex candidate.
    public struct Rejection: Error, Equatable, Sendable {
        /// Candidate path that failed validation.
        public let candidate: String
        /// Categorized rejection code.
        public let code: RejectionCode
        /// Diagnostic detail.
        public let detail: String
    }

    /// Outcome of a standalone Swift isolation probe for one `(binary, model, config)` context.
    public struct VerificationReport: Equatable, Sendable {
        /// Whether strict zero-tool and output verification passed.
        public let isPassed: Bool
        /// Model slug probed.
        public let model: String
        /// Tools declared in outgoing model requests.
        public let exposedTools: [String]
        /// Tools that executed instead of failing closed.
        public let executedTools: [String]
        /// Seeded instruction or file sentinels leaked.
        public let leakedSentinels: [String]
        /// Human-readable summary.
        public let detail: String

        /// Creates a verification report.
        public init(
            isPassed: Bool,
            model: String,
            exposedTools: [String] = [],
            executedTools: [String] = [],
            leakedSentinels: [String] = [],
            detail: String = ""
        ) {
            self.isPassed = isPassed
            self.model = model
            self.exposedTools = exposedTools
            self.executedTools = executedTools
            self.leakedSentinels = leakedSentinels
            self.detail = detail
        }
    }

    /// Outcome of an OS publisher signature check.
    public struct SignatureResult: Equatable, Sendable {
        /// Whether signature verification succeeded.
        public let isValid: Bool
        /// Diagnostic detail on failure.
        public let detail: String

        /// Creates a signature verification result.
        public init(isValid: Bool, detail: String = "") {
            self.isValid = isValid
            self.detail = detail
        }
    }

    internal struct CacheState: Sendable {
        internal var publisher: [String: StagedBinary] = [:]
        internal var isolation: [String: VerificationReport] = [:]
    }

    /// Exact Apple-anchored Developer ID requirement for OpenAI's signed macOS Codex CLI executable.
    public static let appleRequirement: String =
        #"identifier "codex" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = "2DC432GLL2""#

    internal static let cache: Mutex<CacheState> = .init(.init())
    internal static let cpuTypeArm64: UInt32 = 0x0100_000C
    internal static let cpuTypeX64: UInt32 = 0x0100_0007

    /// Clears process-local publisher and isolation caches (used by tests).
    public static func clearCaches() {
        cache.withLock { state in
            state.publisher.removeAll()
            state.isolation.removeAll()
        }
    }
}
