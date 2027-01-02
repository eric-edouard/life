import Foundation
import LocalAuthentication
import Security
import Testing

@testable import MacLink

private let link = "linkofthepairedcomputer0000000000"
private let other = "linkofanothercomputer000000000000"

private struct Unreachable: Error {}

private func row(_ account: String) -> [String: Any] { [kSecAttrAccount as String: account] }

@MainActor private func store(
    _ items: FakeSavedLoginItems, biometry: Bool = true, faceID: Bool = true
) -> MacPassword {
    MacPassword(items: items, hasBiometry: { biometry }, authenticate: { _ in faceID }, faces: { nil })
}

@MainActor @Test func aTypedPasswordIsKeptOnlyOnceAcceptedAsExactlyThisItem() async throws {
    let items = FakeSavedLoginItems()
    var sent: [String] = []
    let approval = await store(items).approve(typed: "synthetic-pass", link: link, reason: "Run") {
        sent.append($0)
        #expect(items.added.isEmpty)
        return .accepted
    }
    #expect(approval == .sent(.accepted))
    #expect(sent == ["synthetic-pass"])
    let item = try #require(items.added.first)
    #expect(item[kSecClass as String] as? String == kSecClassGenericPassword as String)
    #expect(item[kSecAttrService as String] as? String == "life.mac-password")
    #expect(item[kSecAttrAccount as String] as? String == link)
    #expect(item[kSecValueData as String] as? Data == Data("synthetic-pass".utf8))
    #expect(item[kSecAttrSynchronizable as String] as? Bool == false)
    #expect(item[kSecAttrAccessControl as String] != nil)
    #expect(item.count == 6)
}

@MainActor @Test func aRefusedPasswordIsForgottenAndNeverKept() async {
    let items = FakeSavedLoginItems()
    #expect(await store(items).approve(typed: "wrong", link: link, reason: "Run") { _ in .refused } == .sent(.refused))
    #expect(items.added.isEmpty)
    #expect(items.deleted.last?[kSecAttrAccount as String] as? String == link)
}

@MainActor @Test func notAskedAndALostConnectionKeepAndForgetNothing() async {
    let items = FakeSavedLoginItems()
    let password = store(items)
    _ = await password.approve(typed: "pass", link: link, reason: "Run") { _ in .notAsked }
    await #expect(throws: Unreachable.self) {
        _ = try await password.approve(typed: "pass", link: link, reason: "Run") { _ in throw Unreachable() }
    }
    #expect(items.added.isEmpty && items.deleted.isEmpty)
}

@MainActor @Test func faceIDCancelledSendsNothing() async {
    let items = FakeSavedLoginItems()
    var sends = 0
    let typed = await store(items, faceID: false).approve(typed: "pass", link: link, reason: "Run") { _ in
        sends += 1
        return .accepted
    }
    let kept = await store(items).approve(typed: nil, link: link, reason: "Run") { _ in
        sends += 1
        return .accepted
    }
    #expect(typed == .notSent && kept == .notSent && sends == 0)
    #expect(items.deleted.isEmpty)
}

@MainActor @Test func aKeptPasswordIsReadBehindAFreshContextAndNotKeptAgain() async throws {
    let items = FakeSavedLoginItems()
    items.password = "kept-pass"
    var sent: String?
    _ = await store(items).approve(typed: nil, link: link, reason: "Run") {
        sent = $0
        return .accepted
    }
    #expect(sent == "kept-pass" && items.added.isEmpty)
    let read = try #require(items.reads.first)
    #expect(read[kSecUseAuthenticationContext as String] != nil)
    #expect(read[kSecAttrAccount as String] as? String == link)
}

@MainActor @Test func aPhoneWithoutBiometryKeepsNothing() async {
    let items = FakeSavedLoginItems()
    _ = await store(items, biometry: false).approve(typed: "pass", link: link, reason: "Run") { _ in .accepted }
    #expect(items.added.isEmpty)
}

@MainActor @Test func unpairingAndAnotherComputerDeleteWhatIsNotTheirs() {
    let items = FakeSavedLoginItems()
    items.rows = [row(link), row(other)]
    store(items).sweep(keeping: link)
    #expect(items.deleted.compactMap { $0[kSecAttrAccount as String] as? String } == [other])
    store(items).sweep(keeping: nil)
    #expect(items.deleted.count == 2)
    #expect(items.deleted.last?[kSecAttrService as String] as? String == MacPassword.service)
    #expect(items.deleted.last?[kSecAttrAccount as String] == nil)
    let query = MacPassword.listQuery
    #expect(query[kSecReturnData as String] == nil)
    #expect((query[kSecUseAuthenticationContext as String] as? LAContext)?.interactionNotAllowed == true)
}

@MainActor @Test func oneThatFaceIDEnrolledAgainCannotReadIsRemoved() async {
    let items = FakeSavedLoginItems()
    items.readFailure = errSecItemNotFound
    #expect(await store(items).approve(typed: nil, link: link, reason: "Run") { _ in .accepted } == .notSent)
    #expect(items.deleted.compactMap { $0[kSecAttrAccount as String] as? String } == [link])
}

@MainActor @Test func aPasswordStillBeingCheckedWhenThePhoneUnpairsIsNotKept() async {
    for keeping in [nil, link] {
        let items = FakeSavedLoginItems()
        let password = store(items)
        let approval = await password.approve(typed: "pass", link: link, reason: "Run") { _ in
            // Unpaired, or paired again, while the computer checks it.
            password.sweep(keeping: keeping)
            return .accepted
        }
        #expect(approval == .sent(.accepted))
        #expect(items.added.isEmpty)
    }
}

@MainActor @Test func unlocksReadTellsACancelFromAPasswordThatIsGone() async {
    let items = FakeSavedLoginItems()
    items.readFailure = errSecUserCanceled
    #expect(await store(items).kept(for: link, reason: "Unlock") == .cancelled)
    #expect(items.deleted.isEmpty)
    items.readFailure = errSecItemNotFound
    #expect(await store(items).kept(for: link, reason: "Unlock") == .gone)
    #expect(items.deleted.count == 1)
}

@Test func whatFaceIDReadNeverWritesItselfOut() {
    let kept = MacPassword.Kept.read("made-up-secret")
    var dumped = ""
    dump(kept, to: &dumped)
    for text in ["\(kept)", String(describing: kept), String(reflecting: kept), dumped] {
        #expect(!text.contains("made-up-secret"))
    }
}

/// iOS may answer the same after a new face and after failed looks: only changed faces take the item with them.
@MainActor @Test func aFailedReadDeletesOnlyOnceTheEnrolledFacesChanged() async {
    let then = Data("then".utf8)
    let cases: [(kept: Data?, now: Data?, isGone: Bool)] = [
        (then, Data("anew".utf8), true), (then, then, false), (then, nil, false), (nil, then, false),
    ]
    for (kept, now, isGone) in cases {
        let items = FakeSavedLoginItems()
        items.readFailure = errSecAuthFailed
        items.rows = [row(link).merging(kept.map { [kSecAttrGeneric as String: $0] } ?? [:]) { $1 }]
        let password = MacPassword(items: items, hasBiometry: { true }, authenticate: { _ in true }, faces: { now })
        #expect(await password.approve(typed: nil, link: link, reason: "Run") { _ in .accepted } == .notSent)
        #expect(items.deleted.isEmpty != isGone)
    }
}

@MainActor @Test func theItemRecordsTheFacesItWasKeptWith() throws {
    let items = FakeSavedLoginItems()
    let password = MacPassword(
        items: items, hasBiometry: { true }, authenticate: { _ in true }, faces: { Data("then".utf8) })
    #expect(password.keep("made-up", for: link))
    let item = try #require(items.added.first)
    #expect(item[kSecAttrGeneric as String] as? Data == Data("then".utf8))
    #expect(item[kSecAttrAccessControl as String] != nil)
}
