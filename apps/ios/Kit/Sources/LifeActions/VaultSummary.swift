import Foundation
import LifeTransport
import MacLink
import Observation

/// What the Vault's pages show before any check: counts, computer statuses, and timestamps — never a name, site,
/// password or number. Lives in memory only; cleared on pairing change.
@preconcurrency @MainActor @Observable
public final class VaultSummary {
    public enum Read<Value: Equatable & Sendable>: Equatable, Sendable {
        case unread
        case known(Value, at: Date)
        case failed(last: Value?, at: Date?)

        public var value: Value? {
            switch self {
            case .unread: nil
            case .known(let value, _): value
            case .failed(let last, _): last
            }
        }

        public var at: Date? {
            switch self {
            case .unread: nil
            case .known(_, let at): at
            case .failed(_, let at): at
            }
        }

        public var isUnread: Bool {
            if case .unread = self { true } else { false }
        }

        public var isFailed: Bool {
            if case .failed = self { true } else { false }
        }
    }

    public struct Cards: Equatable, Sendable {
        public let count: Int
        public let expired: Int

        public init(count: Int, expired: Int) {
            self.count = count
            self.expired = expired
        }
    }

    public struct Compared: Equatable, Sendable {
        public let at: Date
        public let toDecide: Int
        public let toCopy: Int

        public init(at: Date, toDecide: Int, toCopy: Int) {
            self.at = at
            self.toDecide = toDecide
            self.toCopy = toCopy
        }
    }

    public private(set) var logins: Read<Int> = .unread
    public private(set) var cards: Read<Cards> = .unread
    public private(set) var isComputerPasswordSaved: Read<Bool> = .unread
    public private(set) var hasPasscode: Bool = true
    public private(set) var retainedSessions: Read<[SiteSignIn.RetainedSession]> = .unread
    public private(set) var onePassword: Read<VaultOnePassword.Status> = .unread
    public private(set) var compared: Compared?

    @ObservationIgnored private let readLogins: @MainActor @Sendable () async -> [SavedLogin]?
    @ObservationIgnored private let readCards: (@MainActor @Sendable () async -> [SavedCard]?)?
    @ObservationIgnored private let readPassword: (@MainActor @Sendable () async -> Bool?)?
    @ObservationIgnored private let readPasscode: @MainActor @Sendable () async -> Bool
    @ObservationIgnored private let readSessions: @MainActor @Sendable () async throws -> [SiteSignIn.RetainedSession]
    @ObservationIgnored private let readOnePassword: @MainActor @Sendable () async throws -> VaultOnePassword.Status
    @ObservationIgnored private let now: @Sendable () -> Date

    @ObservationIgnored private var localEpoch: UInt64 = 0
    @ObservationIgnored private var computerEpoch: UInt64 = 0
    @ObservationIgnored private var pairingEpoch: UInt64 = 0

    @preconcurrency public init(
        readLogins: @escaping @MainActor @Sendable () async -> [SavedLogin]?,
        readCards: (@MainActor @Sendable () async -> [SavedCard]?)?,
        readPassword: (@MainActor @Sendable () async -> Bool?)?,
        readPasscode: (@MainActor @Sendable () async -> Bool)? = nil,
        readSessions: @escaping @MainActor @Sendable () async throws -> [SiteSignIn.RetainedSession],
        readOnePassword: @escaping @MainActor @Sendable () async throws -> VaultOnePassword.Status,
        now: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.readLogins = readLogins
        self.readCards = readCards
        self.readPassword = readPassword
        self.readPasscode = readPasscode ?? { await SavedLogins.readDeviceHasPasscode() }
        self.readSessions = readSessions
        self.readOnePassword = readOnePassword
        self.now = now
    }

    /// Reads local Keychain metadata off the main thread without prompting Face ID.
    public func refreshLocal() async {
        localEpoch &+= 1
        let epoch = localEpoch
        let pairing = pairingEpoch
        let timestamp = now()
        async let loginsResult = readLogins()
        async let cardsResult: [SavedCard]? = {
            if let readCards { return await readCards() }
            return []
        }()
        async let passwordResult: Bool? = {
            if let readPassword { return await readPassword() }
            return false
        }()
        async let passcodeResult = readPasscode()

        let (foundLogins, foundCards, foundPassword, devicePasscode) = await (
            loginsResult, cardsResult, passwordResult, passcodeResult
        )
        guard epoch == localEpoch else { return }
        hasPasscode = devicePasscode
        if let foundLogins {
            logins = .known(foundLogins.count, at: timestamp)
        } else {
            logins = .failed(last: logins.value, at: logins.at)
        }
        if let foundCards {
            let expiredCount = foundCards.filter { $0.face.expiry.isPast(timestamp) }.count
            cards = .known(Cards(count: foundCards.count, expired: expiredCount), at: timestamp)
        } else {
            cards = .failed(last: cards.value, at: cards.at)
        }
        if pairing == pairingEpoch {
            if let foundPassword {
                isComputerPasswordSaved = .known(foundPassword, at: timestamp)
            } else {
                isComputerPasswordSaved = .failed(last: isComputerPasswordSaved.value, at: isComputerPasswordSaved.at)
            }
        }
    }

    /// Reads `GET /sign-in/sessions` and `GET /vault/1password` in parallel, preserving last-known value and timestamp
    /// on failure.
    public func refreshComputer() async {
        computerEpoch &+= 1
        let epoch = computerEpoch
        let pairing = pairingEpoch
        let timestamp = now()
        async let sessionsResult: Result<[SiteSignIn.RetainedSession], any Error> = {
            do { return .success(try await self.readSessions()) } catch { return .failure(error) }
        }()
        async let onePasswordResult: Result<VaultOnePassword.Status, any Error> = {
            do { return .success(try await self.readOnePassword()) } catch { return .failure(error) }
        }()
        let (sessionsOutcome, opOutcome) = await (sessionsResult, onePasswordResult)
        guard epoch == computerEpoch, pairing == pairingEpoch else { return }
        switch sessionsOutcome {
        case .success(let list):
            retainedSessions = .known(list, at: timestamp)
        case .failure:
            retainedSessions = .failed(last: retainedSessions.value, at: retainedSessions.at)
        }
        switch opOutcome {
        case .success(let status):
            onePassword = .known(status, at: timestamp)
        case .failure:
            onePassword = .failed(last: onePassword.value, at: onePassword.at)
        }
    }

    public func refreshAll() async {
        async let local: Void = refreshLocal()
        async let computer: Void = refreshComputer()
        _ = await (local, computer)
    }

    /// Records the latest Sync comparison counts for this app run only (no titles or key IDs).
    public func recordCompared(rows: [VaultSync.Row], at date: Date? = nil) {
        let decisionIDs = Set(rows.filter { $0.state == .conflict || $0.state == .duplicate }.map(\.itemID))
        let toCopy = rows.filter(\.isNew).count
        compared = Compared(at: date ?? now(), toDecide: decisionIDs.count, toCopy: toCopy)
    }

    public func updateOnePassword(_ status: VaultOnePassword.Status) {
        computerEpoch &+= 1
        onePassword = .known(status, at: now())
    }

    public func updateRetainedSessions(_ sessions: [SiteSignIn.RetainedSession]) {
        computerEpoch &+= 1
        retainedSessions = .known(sessions, at: now())
    }

    public func updateComputerPasswordSaved(_ saved: Bool) {
        isComputerPasswordSaved = .known(saved, at: now())
    }

    /// Clears all computer, computer-password, and sync-comparison state when pairing changes or unpairs.
    public func clearForPairingChange() {
        pairingEpoch &+= 1
        computerEpoch &+= 1
        isComputerPasswordSaved = .unread
        retainedSessions = .unread
        onePassword = .unread
        compared = nil
    }
}
