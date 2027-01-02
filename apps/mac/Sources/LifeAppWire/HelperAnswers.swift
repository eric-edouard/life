import Foundation
import LifeWire

/// The helper's `app` answer (`apps/server/src/host/status/app-answer.ts`): what the app knows about this Mac without reading
/// Life's files.
public struct Info: Decodable, Sendable {
    public struct Owner: Decodable, Sendable {
        public let name: String
        public let email: String?
        public let phone: String?
        /// The languages he saved, as setup names them; empty until he does.
        public let languages: [String]?
    }

    public struct Encryption: Decodable, Sendable {
        public let state: String
        /// Why this Mac can never encrypt, in the words to show.
        public let cannotEncrypt: String?
    }

    public let started: Bool
    public let storageEncryption: Encryption?
    /// His backup's key was made and he hasn't said he saved it: setup shows it until he does. Never the key itself.
    public let backupKeyUnsaved: Bool?
    /// That key waits for the phone setup pairs next, which keeps it by itself: shown only if he pairs later.
    public let backupKeyWaitsForPhone: Bool?
    /// The owner's persisted name, email and phone from truth/people.yaml once started.
    public let owner: Owner?
    /// Whether a phone is paired.
    public let phonePaired: Bool
    /// How often the nightly's due work runs, its helper command, and how long a stopped helper command waits before it starts again.
    public let nightlyCommand: [String]
    public let nightlyEveryMinutes: Int
    public let restartAfterSeconds: Int
    /// The gateway helper command restarted when `gatewayFingerprint` changes.
    public let gatewayCommand: [String]
    /// The helper commands the host keeps running, each as its arguments (`supervisedOf`, host/processes/supervised.ts).
    public let supervised: [[String]]
    public let status: Status
    /// Whether Life opens at login (the `openAtLogin` setting), applied whenever it changes.
    public let openAtLogin: Bool
    /// Whether Unlock from iPhone (`host.unlockFromPhone`) is on, controlling the embedded root daemon.
    public let unlockFromPhone: Bool?
    /// Opaque settings revision; a change refreshes voice launch configuration without exposing values.
    public let settingsFingerprint: String?
    /// Changes restart only the gateway, preserving the configured issuer across pauses.
    public let gatewayFingerprint: String?
    /// Whether a ChatGPT or Claude export is being imported now, whoever started it: an update waits for its end.
    public let importRunning: Bool?
    /// Whether a live voice conversation runs now: an update waits for its end.
    public let liveVoiceRunning: Bool?
    public let analyticsSince: Int64?
    public let diagnosticsSince: Int64?
    /// Whether this computer is parked for migration (`move-parked.json`).
    public let moveParked: Bool?
    /// Whether a move's list is still open (`life move summary`): the menu's "Finish setup…".
    public let moveUnfinished: Bool?
    /// Whether Sparkle looks for updates (the `updateChecks` setting), applied whenever it changes.
    public let updateChecks: Bool
    /// Whether the offered update is downloaded before he chooses to install it (the `updateDownloads` setting).
    public let updateDownloads: Bool?
    /// What setup draws: its pages, lists and words (`SETUP_CATALOG`).
    public let setup: SetupCatalog
    /// Where an assistant (Claude, ChatGPT, any MCP app) adds Life, `<origin>/mcp` (`connectorAddressOf`, the phone's rule);
    /// nil while the connector is off or only this Mac reaches it.
    public let connectorAddress: String?
    /// Timestamped AI accounts overview shared across Mac, Windows and phone (`readAIAccountsOverview`).
    public let aiOverview: AIAccountsOverview?
    /// Read-only bootstrap Full Disk Access probe on macOS (`nil` on Windows or when unavailable).
    public let fullDiskAccess: Bool?
    /// Server-verified transcription setup readiness (`transcriptionStepStatus`: `"done"` or `"needed"`).
    public let transcriptionStatus: String?
    /// Whether "Teach Life your voice…" is offered outside a paired pendant (currently false).
    public let showTeachVoice: Bool?
    /// Whether "Export recordings…" is offered (recordings exist on this Mac).
    public let showExportRecordings: Bool?
}

/// Non-PII ownership lease read beside a Life `restic/` backup repository (`active-host.json`).
public struct MoveLease: Decodable, Equatable, Sendable {
    public let hostId: String
    public let platform: String
    public let state: String
    public let updatedAt: String
    public let parkedAt: String?
}

/// One discovered Life backup repository (`life move discover`).
public struct MoveSource: Decodable, Equatable, Identifiable, Sendable {
    public var id: String { repository }
    public let activeHost: MoveLease?
    public let isActiveHere: Bool?
    public var isActiveElsewhere: Bool { activeHost?.state == "active" && isActiveHere != true }
    public let folder: String
    public let hasConfig: Bool
    public let name: String
    public let repository: String
}

/// Structured progress line emitted by `life move prepare|restore --progress`.
public struct MoveProgressEvent: Decodable, Equatable, Sendable {
    public let type: String
    public let stage: Int
    public let phase: String
    public let label: String
}

/// JSON reply from `life move prepare|resume|restore`.
public struct MoveCommandReply: Decodable, Sendable {
    public let ok: Bool
    public let code: String?
    public let error: String?
}

/// What a move brought to this computer and what is left to reconnect (`life move summary`), each line read as it stands.
public struct MoveSummary: Decodable, Equatable, Sendable {
    public let brought: String
    public let lines: [MoveLine]

    public init(brought: String, lines: [MoveLine]) {
        self.brought = brought
        self.lines = lines
    }
}

/// One thing used on the old computer.
public struct MoveLine: Decodable, Equatable, Identifiable, Sendable {
    public enum State: String, Decodable, Sendable { case done, failed, todo, unknown }

    public let id: String
    public let name: String
    public let state: State
    /// Its button's words, and the setup page it opens. None: it is done on the phone, or in Terminal for plugins.
    public let act: String?
    public let step: String?
    /// Life can't be sure the old computer used it, or it can do without: said, but "Done" never waits for it.
    public let isOptional: Bool?

    public init(
        id: String, name: String, state: State, act: String? = nil, step: String? = nil, isOptional: Bool? = nil
    ) {
        self.isOptional = isOptional
        self.id = id
        self.name = name
        self.state = state
        self.act = act
        self.step = step
    }
}

/// What this computer is (`life computer`, `apps/server/src/host/platform/computer.ts`): its line for setup's first step, whether
/// it can hear his voice itself, and which languages local speech handles.
public struct Computer: Decodable, Sendable {
    public let line: String
    public let capable: Bool
    public let localLanguages: [String]?
}

/// JSON reply from `life satellite status` (pre-init isolated helper status on a parked Mac).
public struct SatelliteStatus: Decodable, Equatable, Sendable {
    public struct Collectors: Decodable, Equatable, Sendable {
        public let photos: Bool
        public let screenWords: Bool
    }

    public let collectors: Collectors?
    /// Whether the main Mac may read this Mac's files.
    public let files: Bool?
    public let hostName: String?
    /// The version its host last said it runs, newer or not.
    public let hostVersion: String?
    public let missingPermissions: [String]?
    public let name: String?
    public let origin: String?
    public let paired: Bool
    public let paused: Bool
    public let photosTotal: Int?
    public let screenSpoolCount: Int
    public let syncedPhotosCount: Int
    public let tokenStatus: String?
    /// The version this helper may install now: its host's, only while newer and freshly announced.
    public let updateTo: String?
}

/// JSON reply from `life satellite unpair`.
public struct SatelliteUnpairReply: Decodable, Equatable, Sendable {
    public let localPurged: Bool
    public let note: String
    public let remoteRevoked: Bool
}

/// A parsed `LIFE1-...` pairing key copied from the owner's main Mac.
public struct SatellitePairKey: Equatable, Sendable {
    private struct Payload: Decodable {
        let o: String
        let c: String
        let p: String
        let n: String?
    }

    public enum ParseError: Error, Equatable, Sendable {
        case invalidFormat
        case invalidPayload
    }

    public let raw: String
    public let origin: String
    public let host: String
    public let name: String

    public static func parse(_ raw: String) throws -> SatellitePairKey {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("LIFE1-") else { throw ParseError.invalidFormat }
        let b64url = String(trimmed.dropFirst("LIFE1-".count))
        var b64 = b64url.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let rem = b64.count % 4
        if rem != 0 { b64 += String(repeating: "=", count: 4 - rem) }
        guard let data = Data(base64Encoded: b64) else { throw ParseError.invalidFormat }
        let payload: Payload
        do {
            payload = try JSONDecoder().decode(Payload.self, from: data)
        } catch {
            throw ParseError.invalidPayload
        }
        guard !payload.c.isEmpty,
            !payload.p.isEmpty,
            let url = URL(string: payload.o),
            url.scheme?.lowercased() == "https",
            let host = url.host, !host.isEmpty
        else {
            throw ParseError.invalidPayload
        }
        let trimmedName = payload.n?.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = (trimmedName?.isEmpty == false ? trimmedName : nil) ?? host
        return SatellitePairKey(raw: trimmed, origin: payload.o, host: host, name: name)
    }

    /// Parses a pairing key into a `Result` without requiring callers in SwiftUI views to handle thrown errors.
    public static func parseResult(_ raw: String) -> Result<SatellitePairKey, ParseError> {
        do {
            return .success(try parse(raw))
        } catch let error as ParseError {
            return .failure(error)
        } catch {
            return .failure(.invalidPayload)
        }
    }
}
