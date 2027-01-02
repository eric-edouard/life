import Foundation
import LifeActions
import LifeTransport
import MacLink
import Synchronization
import Testing

@MainActor
struct VaultSummaryTests {
    nonisolated private static let t1 = Date(timeIntervalSince1970: 1_800_000_000)
    nonisolated private static let t2 = Date(timeIntervalSince1970: 1_800_000_600)

    private static func makeLogin(_ host: String, _ account: String) -> SavedLogin {
        SavedLogin(
            origin: SavedLogins.Origin(URL(string: "https://\(host)"))!,
            account: account,
            ref: Data((host + account).utf8)
        )
    }

    private static func makeCard(lastFour: String, year: Int, month: Int, ref: UInt8) -> SavedCard {
        let expiry = PaymentCard.Expiry(year: year, month: month)!
        return SavedCard(
            face: PaymentCard.Face(brand: "Visa", lastFour: lastFour, expiry: expiry),
            ref: Data([ref]),
            position: Int(ref)
        )
    }

    @Test func savedCardDisplayNamesAndOrdering() {
        let active1 = Self.makeCard(lastFour: "4242", year: 2030, month: 8, ref: 1)
        let expired = Self.makeCard(lastFour: "4242", year: 2025, month: 3, ref: 2)
        let unique = Self.makeCard(lastFour: "1111", year: 2029, month: 1, ref: 3)
        let ordered = SavedCard.ordered([expired, active1, unique], now: Self.t1)
        #expect(ordered.map(\.ref) == [active1.ref, unique.ref, expired.ref])
        let names = SavedCard.displayNames(for: ordered)
        #expect(names[active1.ref] == "Visa ending 4242, card 1")
        #expect(names[expired.ref] == "Visa ending 4242, card 2")
        #expect(names[unique.ref] == "Visa ending 1111")
    }

    @Test func failedReadPreservesLastKnownValueAndTimestamp() async {
        let clock = Mutex(Self.t1)
        let shouldFailLocal = Mutex(false)
        let shouldFailComputer = Mutex(false)
        let sampleSession = SiteSignIn.RetainedSession(
            id: "s1", origin: "https://shop.example", account: "sam@mail.example", state: "active",
            lastUsedAt: "2026-12-28T09:00:00.000Z")
        let sampleOP = VaultOnePassword.Status(
            connected: true, opFound: true, opSupported: true, opVersion: "2.30", vaultName: "Household")
        let sampleLogin = Self.makeLogin("shop.example", "sam@mail.example")

        let summary = VaultSummary(
            readLogins: { shouldFailLocal.withLock { $0 } ? nil : [sampleLogin] },
            readCards: { shouldFailLocal.withLock { $0 } ? nil : [] },
            readPassword: { shouldFailLocal.withLock { $0 } ? nil : true },
            readPasscode: { true },
            readSessions: {
                if shouldFailComputer.withLock({ $0 }) { throw URLError(.cannotConnectToHost) }
                return [sampleSession]
            },
            readOnePassword: {
                if shouldFailComputer.withLock({ $0 }) { throw URLError(.cannotConnectToHost) }
                return sampleOP
            },
            now: { clock.withLock { $0 } }
        )

        #expect(summary.logins == .unread)
        #expect(summary.retainedSessions == .unread)
        #expect(summary.onePassword == .unread)

        await summary.refreshAll()
        #expect(summary.logins == .known(1, at: Self.t1))
        #expect(summary.cards == .known(.init(count: 0, expired: 0), at: Self.t1))
        #expect(summary.isComputerPasswordSaved == .known(true, at: Self.t1))
        #expect(summary.retainedSessions == .known([sampleSession], at: Self.t1))
        #expect(summary.onePassword == .known(sampleOP, at: Self.t1))

        clock.withLock { $0 = Self.t2 }
        shouldFailLocal.withLock { $0 = true }
        shouldFailComputer.withLock { $0 = true }
        await summary.refreshAll()

        #expect(summary.logins == .failed(last: 1, at: Self.t1))
        #expect(summary.cards == .failed(last: .init(count: 0, expired: 0), at: Self.t1))
        #expect(summary.isComputerPasswordSaved == .failed(last: true, at: Self.t1))
        #expect(summary.retainedSessions == .failed(last: [sampleSession], at: Self.t1))
        #expect(summary.onePassword == .failed(last: sampleOP, at: Self.t1))
    }

    @Test func newerRefreshWinsOverOlderSlowRefreshAndPairingChangeClearsState() async {
        let firstContinuation = Mutex<CheckedContinuation<[SiteSignIn.RetainedSession], any Error>?>(nil)
        let callCount = Mutex(0)
        let firstSession = SiteSignIn.RetainedSession(
            id: "old", origin: "https://old.example", account: "a", state: "active")
        let secondSession = SiteSignIn.RetainedSession(
            id: "new", origin: "https://new.example", account: "b", state: "active")
        let opStatus = VaultOnePassword.Status(connected: false, opFound: true, opSupported: true)

        let summary = VaultSummary(
            readLogins: { [] },
            readCards: { [] },
            readPassword: { true },
            readPasscode: { true },
            readSessions: {
                let count = callCount.withLock { value -> Int in
                    value += 1
                    return value
                }
                if count == 1 {
                    return try await withCheckedThrowingContinuation { cont in
                        firstContinuation.withLock { $0 = cont }
                    }
                }
                return [secondSession]
            },
            readOnePassword: { opStatus },
            now: { Self.t1 }
        )

        let slowTask = Task { await summary.refreshComputer() }
        while firstContinuation.withLock({ $0 == nil }) { await Task.yield() }

        // A second, faster refresh finishes first.
        await summary.refreshComputer()
        #expect(summary.retainedSessions == .known([secondSession], at: Self.t1))

        // Now the older slow refresh finishes and must NOT overwrite the newer value.
        firstContinuation.withLock { $0 }?.resume(returning: [firstSession])
        await slowTask.value
        #expect(summary.retainedSessions == .known([secondSession], at: Self.t1))

        // Record a sync comparison, then change pairing: computer + password + compared all clear.
        await summary.refreshLocal()
        summary.recordCompared(rows: [], at: Self.t1)
        #expect(summary.compared == .init(at: Self.t1, toDecide: 0, toCopy: 0))
        #expect(summary.isComputerPasswordSaved == .known(true, at: Self.t1))

        summary.clearForPairingChange()
        #expect(summary.compared == nil)
        #expect(summary.isComputerPasswordSaved == .unread)
        #expect(summary.retainedSessions == .unread)
        #expect(summary.onePassword == .unread)
        // Local logins/cards stay known across pairing change.
        #expect(summary.logins == .known(0, at: Self.t1))
    }

    @Test func manualLoginValidationAcceptsBareHostAndRefusesHttpAndCredentials() {
        let valid = LoginImport.login(address: "accounts.shop.example", account: "sam@mail.example", password: "secret")
        #expect(valid?.origin.text == "accounts.shop.example")
        #expect(LoginImport.login(address: "http://shop.example", account: "sam", password: "secret") == nil)
        #expect(LoginImport.login(address: "https://user:pass@shop.example", account: "sam", password: "secret") == nil)
        #expect(LoginImport.login(address: "not-a-host", account: "sam", password: "secret") == nil)
        let tooLong = String(repeating: "a", count: LoginImport.maxFieldChars + 1)
        #expect(LoginImport.login(address: "shop.example", account: tooLong, password: "secret") == nil)
        #expect(LoginImport.login(address: "shop.example", account: "sam", password: tooLong) == nil)
    }
}
