import Foundation
import LocalAuthentication
import Security
import Testing

@testable import MacLink

private typealias FakeItems = FakeSavedLoginItems

private let site = URL(string: "https://billing.example.test/login")
private let now = Date(timeIntervalSince1970: 1_000_000)
private func typed(account: String? = "someone@example.test", ref: String = "ask_1") -> SavedLogins.Typed {
    .init(ref: ref, url: site, account: account, password: "synthetic-pass")
}

@Test func originsMatchOnlyTheExactHttpsOrigin() {
    let origin = SavedLogins.Origin(site)
    #expect(origin == SavedLogins.Origin(URL(string: "HTTPS://Billing.Example.TEST/other")))
    #expect(origin == SavedLogins.Origin(URL(string: "https://billing.example.test:443/")))
    #expect(origin == SavedLogins.Origin(URL(string: "https://billing.example.test./")))
    #expect(origin != SavedLogins.Origin(URL(string: "https://eu.billing.example.test/")))
    #expect(origin != SavedLogins.Origin(URL(string: "https://example.test/")))
    #expect(SavedLogins.Origin(URL(string: "http://billing.example.test/")) == nil)
    #expect(origin != SavedLogins.Origin(URL(string: "https://billing.example.test:8443/")))
    #expect(SavedLogins.Origin(URL(string: "https://billing.example.test:8443/"))?.text == "billing.example.test:8443")
}

@Test func originsNormalizeIPv6AndIDN() throws {
    let loopback = try #require(SavedLogins.Origin(URL(string: "https://[::1]:8443/login")))
    #expect(loopback.text == "[::1]:8443")
    #expect(SavedLogins.Origin(URL(string: "https://\(loopback.text)")) == loopback)
    #expect(SavedLogins.Origin(host: "[::1]", port: 8443) == loopback)
    #expect(SavedLogins.Origin(host: "::1", port: 8443) == loopback)
    let v6 = try #require(SavedLogins.Origin(URL(string: "https://[2001:DB8::1]:443/")))
    #expect(v6.text == "[2001:db8::1]")
    #expect(SavedLogins.Origin(URL(string: "https://\(v6.text)")) == v6)
    let idn = try #require(SavedLogins.Origin(URL(string: "https://MÜNCHEN.example/")))
    #expect(idn == SavedLogins.Origin(URL(string: "https://münchen.example:443/")))
    #expect(idn != SavedLogins.Origin(URL(string: "https://sub.münchen.example/")))
    let puny = try #require(SavedLogins.Origin(URL(string: "https://XN--MNCHEN-3YA.example/")))
    #expect(puny.text == "xn--mnchen-3ya.example")
    #expect(SavedLogins.Origin(URL(string: "https://\(puny.text)")) == puny)
}

@MainActor @Test func aCardListsOnlyItsOriginsLogins() {
    let items = FakeItems()
    items.rows = [
        FakeItems.row("billing.example.test", account: "someone@example.test", ref: "a"),
        FakeItems.row("billing.example.test", port: 8443, account: "someone@example.test", ref: "b"),
        FakeItems.row("example.test", account: "someone@example.test", ref: "c"),
        FakeItems.row("eu.billing.example.test", account: "someone@example.test", ref: "d"),
        FakeItems.row("billing.example.test", port: 443, account: "other@example.test", ref: "e"),
        FakeItems.row("billing.example.test", port: 0, account: "third@example.test", ref: "f"),
    ]
    let logins = SavedLogins(items: items, hasPasscode: { true })
    #expect(Set(logins.matching(site).map(\.ref)) == Set(["a", "e", "f"].map { Data($0.utf8) }))
    #expect(logins.matching(URL(string: "https://billing.example.test:8443")).map(\.ref) == [Data("b".utf8)])
    #expect(logins.matching(URL(string: "http://billing.example.test")).isEmpty)
    #expect(logins.list().count == 6)
}

@Test func listingReadsAttributesOnlyAndNeverPrompts() {
    let query = SavedLogins.listQuery
    #expect(query[kSecClass as String] as? String == kSecClassInternetPassword as String)
    #expect(query[kSecReturnAttributes as String] as? Bool == true)
    #expect(query[kSecReturnData as String] == nil)
    #expect(query[kSecUseAuthenticationUI as String] == nil)
    #expect((query[kSecUseAuthenticationContext as String] as? LAContext)?.interactionNotAllowed == true)
}

@MainActor @Test func saveAddsOneItemBehindThePasscodeAndUserPresence() async throws {
    let items = FakeItems()
    let logins = SavedLogins(items: items, hasPasscode: { true })
    logins.startSignIn(typed(), now: now)
    #expect(logins.offer(ref: "ask_1", now: now) == .init(site: "billing.example.test", action: .save))
    #expect(await logins.savePending(ref: "ask_1", reason: "Update", now: now))
    #expect(!logins.hasPending)
    let item = try #require(items.added.first)
    #expect(item[kSecClass as String] as? String == kSecClassInternetPassword as String)
    #expect(item[kSecAttrServer as String] as? String == "billing.example.test")
    #expect(item[kSecAttrProtocol as String] as? String == kSecAttrProtocolHTTPS as String)
    #expect(item[kSecAttrPort as String] == nil)
    #expect(item[kSecAttrAccount as String] as? String == "someone@example.test")
    #expect(item[kSecValueData as String] as? Data == Data("synthetic-pass".utf8))
    #expect(item[kSecAttrComment as String] as? String == "1000000.0")
    #expect(item[kSecAttrAccessible as String] == nil)
    let access = item[kSecAttrAccessControl as String] as CFTypeRef?
    #expect(access.map { CFGetTypeID($0) } == SecAccessControlGetTypeID())
    #expect(items.updated.isEmpty)
}

@MainActor @Test func aPortIsKeptOnlyWhenNotTheDefault() throws {
    let other = try #require(SavedLogins.Origin(URL(string: "https://billing.example.test:8443")))
    #expect(
        SavedLogins.newItem(other, account: "a", password: "p", changedAt: nil)?[kSecAttrPort as String] as? Int == 8443
    )
}

@MainActor @Test func anExistingLoginIsUpdatedInPlaceByItsHandle() async throws {
    let items = FakeItems()
    items.rows = [FakeItems.row("billing.example.test", account: "someone@example.test", ref: "a")]
    let logins = SavedLogins(items: items, hasPasscode: { true })
    logins.startSignIn(typed(), now: now)
    #expect(logins.offer(ref: "ask_1", now: now)?.action == .update)
    #expect(await logins.savePending(ref: "ask_1", reason: "Update the login", now: now))
    let update = try #require(items.updated.first)
    #expect(update.query[kSecValuePersistentRef as String] as? Data == Data("a".utf8))
    #expect(update.changes.keys.sorted() == [kSecAttrComment as String, kSecValueData as String].sorted())
    #expect(items.added.isEmpty)
}

@MainActor @Test func deleteAndReadReachOneItemByItsHandle() async throws {
    let items = FakeItems()
    items.rows = [FakeItems.row("billing.example.test", account: "someone@example.test", ref: "a")]
    let logins = SavedLogins(items: items, hasPasscode: { true })
    let login = try #require(logins.list().first)
    items.password = "synthetic-pass"
    #expect(await logins.password(for: login, reason: "Sign in") == "synthetic-pass")
    #expect(items.reads.first?[kSecValuePersistentRef as String] as? Data == Data("a".utf8))
    #expect(items.reads.first?[kSecUseAuthenticationUI as String] == nil)
    items.password = nil
    #expect(await logins.password(for: login, reason: "Sign in") == nil)
    logins.delete(login)
    let deleted = try #require(items.deleted.first)
    #expect(deleted[kSecValuePersistentRef as String] as? Data == Data("a".utf8))
    #expect(deleted[kSecClass as String] as? String == kSecClassInternetPassword as String)
}

@MainActor @Test func noSaveIsOfferedWithoutAPasscodeOrAnAccount() async {
    let items = FakeItems()
    let noPasscode = SavedLogins(items: items, hasPasscode: { false })
    noPasscode.startSignIn(typed(), now: now)
    #expect(noPasscode.offer(ref: "ask_1", now: now) == .init(site: "billing.example.test", action: nil))
    #expect(!(await noPasscode.savePending(ref: "ask_1", reason: "", now: now)))

    let noAccount = SavedLogins(items: items, hasPasscode: { true })
    noAccount.startSignIn(typed(account: "  "), now: now)
    #expect(noAccount.offer(ref: "ask_1", now: now)?.action == nil)
    #expect(!(await noAccount.savePending(ref: "ask_1", reason: "", now: now)))
    #expect(items.added.isEmpty)
}

@MainActor @Test func everySignInCallClearsThePendingSaveWhateverItsSource() {
    let logins = SavedLogins(items: FakeItems(), hasPasscode: { true })
    logins.startSignIn(typed(), now: now)
    logins.startSignIn(nil, now: now)
    #expect(!logins.hasPending)
    #expect(logins.offer(ref: "ask_1", now: now) == nil)
    logins.startSignIn(typed(ref: "ask_1"), now: now)
    logins.startSignIn(typed(ref: "ask_2"), now: now)
    #expect(logins.offer(ref: "ask_1", now: now) == nil)
    #expect(logins.offer(ref: "ask_2", now: now) != nil)
}

@MainActor @Test func thePendingSaveGoesOnItsDeadlinesAFailureAndStartOver() {
    let logins = SavedLogins(items: FakeItems(), hasPasscode: { true })
    let deadline = logins.startSignIn(typed(), now: now)
    #expect(deadline == now.addingTimeInterval(SavedLogins.keptFor))
    logins.dropExpired(now: now.addingTimeInterval(SavedLogins.keptFor - 1))
    #expect(logins.hasPending)
    logins.dropExpired(now: now.addingTimeInterval(SavedLogins.keptFor))
    #expect(!logins.hasPending)

    logins.startSignIn(typed(), now: now)
    _ = logins.offer(ref: "ask_1", now: now)
    logins.dropExpired(now: now.addingTimeInterval(SavedLogins.offeredFor))
    #expect(!logins.hasPending)

    logins.startSignIn(typed(), now: now)
    logins.drop()  // a failure, a refusal, Start over
    #expect(!logins.hasPending)
}

@MainActor @Test func anEarlierToastNeverSavesALaterSignInsLogin() async {
    let items = FakeItems()
    let logins = SavedLogins(items: items, hasPasscode: { true })
    logins.startSignIn(typed(ref: "ask_1"), now: now)
    _ = logins.offer(ref: "ask_1", now: now)
    logins.startSignIn(typed(ref: "ask_2"), now: now)
    #expect(!(await logins.savePending(ref: "ask_1", reason: "", now: now)))
    #expect(items.added.isEmpty)
}

@MainActor @Test func anExpiredPendingSaveIsNeverSaved() async {
    let items = FakeItems()
    let logins = SavedLogins(items: items, hasPasscode: { true })
    logins.startSignIn(typed(), now: now)
    _ = logins.offer(ref: "ask_1", now: now)
    let late = now.addingTimeInterval(SavedLogins.offeredFor + 1)
    #expect(!(await logins.savePending(ref: "ask_1", reason: "", now: late)))
    #expect(items.added.isEmpty)
}

@MainActor @Test func vaultMetadataDistinguishesEmptyFromIncompleteWithoutReadingSecrets() async {
    let items = FakeItems()
    let logins = SavedLogins(items: items, hasPasscode: { true })
    let cards = SavedCards(items: items, hasPasscode: { true })
    #expect(await logins.readAvailableMetadata(requireComplete: true) == [])
    #expect(await cards.readAvailableMetadata(requireComplete: true) == [])
    items.rows = [[:]]
    #expect(await logins.readAvailableMetadata(requireComplete: true) == nil)
    #expect(await cards.readAvailableMetadata(requireComplete: true) == nil)
    items.rows = [FakeItems.row("shop.example", account: "demo", ref: "one"), [:]]
    #expect(await logins.readAvailableMetadata(requireComplete: true) == nil)
    #expect(items.reads.isEmpty)
}
