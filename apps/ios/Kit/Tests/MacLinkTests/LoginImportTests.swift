import AuthenticationServices
import Foundation
import LocalAuthentication
import Security
import Synchronization
import Testing

@testable import MacLink

@Test func parseGooglePasswordCsvHandlesBomCrlfQuotesCombiningMarksAndRejectsMalformedRows() {
    let csv =
        "\u{FEFF}name,url,username,password,note\r\n"
        + "Utility,https://billing.example.test:443/login,alex@example.test,\"\u{0301}pass,with\"\"quotes\nand-newline\",ok\r\n"
        + "Duplicate,HTTPS://BILLING.EXAMPLE.TEST/other,alex@example.test,other-pass,dup\r\n"
        + "HttpOnly,http://insecure.example.test/login,alex@example.test,pass,no\r\n"
        + "EmbeddedCreds,https://user:secret@billing.example.test/login,alex@example.test,pass,no\r\n"
        + "EmptyPass,https://empty.example.test/login,alex@example.test,,no\r\n"
        + "Ported,https://portal.example.test:8443/sign-in,sam@example.test,s3cr3t!,ok\r\n"
    let parsed = LoginImport.parseGooglePasswordCsv(Data(csv.utf8))
    #expect(!parsed.truncated)
    #expect(parsed.duplicates == 1)
    #expect(parsed.rejected == 3)
    #expect(parsed.candidates.count == 2)
    #expect(parsed.candidates[0].origin.text == "billing.example.test")
    #expect(parsed.candidates[0].account == "alex@example.test")
    #expect(parsed.candidates[0].password == "\u{0301}pass,with\"quotes\nand-newline")
    #expect(parsed.candidates[1].origin.text == "portal.example.test:8443")
    #expect(parsed.candidates[1].password == "s3cr3t!")
    #expect(!parsed.candidates[0].description.contains("quotes"))

    // Unclosed quote at EOF must be rejected rather than swallowing subsequent rows.
    let unclosed =
        "name,url,username,password\r\n"
        + "Good,https://good.example.test/,a@example.test,okpass\r\n"
        + "Broken,https://broken.example.test/,b@example.test,\"never-closed\r\n"
        + "Swallowed,https://next.example.test/,c@example.test,secret\r\n"
    let badParsed = LoginImport.parseGooglePasswordCsv(Data(unclosed.utf8))
    #expect(badParsed.candidates.count == 1)
    #expect(badParsed.candidates[0].origin.text == "good.example.test")
    #expect(badParsed.rejected == 1)

    // Non-UTF-8 bytes must be rejected whole.
    let latin1 = Data([0x6E, 0x61, 0x6D, 0x65, 0x2C, 0x75, 0x72, 0x6C, 0xFF])
    let badUtf8 = LoginImport.parseGooglePasswordCsv(latin1)
    #expect(badUtf8.candidates.isEmpty)
    #expect(badUtf8.rejected == 1)
}

private func basic(_ account: String?, _ password: String?) -> ASImportableCredential {
    func field(_ value: String?) -> ASImportableEditableField? {
        value.map { ASImportableEditableField(id: nil, fieldType: .string, value: $0) }
    }
    return .basicAuthentication(.init(userName: field(account), password: field(password)))
}

private func dated(_ password: String, _ changed: TimeInterval?) -> ASImportableItem {
    ASImportableItem(
        id: Data([2]), lastModified: changed.map(Date.init(timeIntervalSince1970:)), title: "Made up",
        scope: .init(urls: [URL(string: "https://shop.example.test")!]), credentials: [basic("sam", password)])
}

@Test func itemEditsDoNotProveAPasswordChanged() throws {
    let cases = try String(contentsOf: fixtures.appending(path: "vault-item-edits.tsv"), encoding: .utf8)
    func kept(_ items: ASImportableItem...) -> String? {
        let parsed = LoginImport.parseTransfer([
            ASImportableAccount(id: Data([1]), userName: "", email: "", collections: [], items: items)
        ])
        #expect(parsed.candidates.count == 1 && parsed.duplicates == items.count - 1)
        #expect(parsed.candidates.first?.changedAt == nil)
        return parsed.candidates.first?.password
    }
    for row in cases.split(separator: "\n") {
        let values = row.components(separatedBy: "\t")
        #expect(kept(dated("first", Double(values[0])), dated("second", Double(values[1]))) == values[2])
    }
    #expect(kept(dated("old", 100), dated("new", 200)) == "old")
    #expect(kept(dated("new", 200), dated("old", 100)) == "new")
    #expect(kept(dated("first", 100), dated("same day", 100)) == "first")
    // A missing date proves nothing.
    #expect(kept(dated("first", nil), dated("dated", 200)) == "first")
    #expect(kept(dated("first", 100), dated("undated", nil)) == "first")
}

@MainActor @Test func aSavedLoginGivesWayOnlyToANewerPassword() async throws {
    let origin = try #require(SavedLogins.Origin(URL(string: "https://shop.example.test")))
    func outcome(held: String?, incoming: TimeInterval?) async -> ImportBatchResult {
        let items = FakeSavedLoginItems()
        var row = FakeSavedLoginItems.row("shop.example.test", account: "sam", ref: "ref")
        row[kSecAttrComment as String] = held
        items.rows = [row]
        let result = await SavedLogins(items: items, hasPasscode: { true }).importBatch(
            [
                ImportCandidate(
                    origin: origin, account: "sam", password: "in",
                    changedAt: incoming.map(Date.init(timeIntervalSince1970:)))
            ], reason: "Save")
        #expect(items.updated.count == result.updated)
        return result
    }
    let kept = ImportBatchResult(saved: 0, updated: 0, skipped: 1, failed: 0)
    #expect(
        await outcome(held: "100.0", incoming: 200) == ImportBatchResult(saved: 0, updated: 1, skipped: 0, failed: 0))
    #expect(await outcome(held: "200.0", incoming: 100) == kept)
    #expect(await outcome(held: "100.0", incoming: nil) == kept)
    #expect(await outcome(held: "", incoming: 200) == kept)
    #expect(await outcome(held: nil, incoming: 200) == kept)
}

private func transfer(_ items: [(urls: [String], credentials: [ASImportableCredential])]) -> ImportParseResult {
    LoginImport.parseTransfer([
        ASImportableAccount(
            id: Data([1]), userName: "", email: "", collections: [],
            items: items.map { item in
                ASImportableItem(
                    id: Data([2]), title: "Made up",
                    scope: .init(urls: item.urls.compactMap { URL(string: $0) }), credentials: item.credentials)
            })
    ])
}

@Test func transferKeepsOneLoginPerSiteAndLeavesTheRestBehind() {
    let parsed = transfer([
        // Two sites, one of them twice, its password untouched.
        (
            ["https://shop.example.test/a", "https://shop.example.test/b", "pay.example.test"],
            [basic(" sam@example.test ", " p w ")]
        ),
        // Two accounts on one site.
        (["https://mail.example.test"], [basic("one", "1"), basic("two", "2")]),
        // The same login again.
        (["https://shop.example.test"], [basic("sam@example.test", "other")]),
        // Left behind, once each.
        (["http://plain.example.test"], [basic("sam", "x")]),
        (["https://sam:secret@url.example.test"], [basic("sam", "x")]),
        (["androidapp://com.example.test"], [basic("sam", "x")]),
        ([], [basic("sam", "x")]),
        (["https://nopass.example.test"], [basic("sam", nil)]),
        (["https://nouser.example.test"], [basic(nil, "x")]),
        (["https://long.example.test"], [basic("sam", String(repeating: "x", count: 1_025))]),
        (["https://codes.example.test"], []),
    ])
    #expect(
        parsed.candidates.map(\.id) == [
            "shop.example.test|sam@example.test", "pay.example.test|sam@example.test",
            "mail.example.test|one", "mail.example.test|two",
        ])
    #expect(parsed.candidates.first?.password == " p w ")
    #expect(parsed.rejected == 8)
    #expect(parsed.duplicates == 1)
    #expect(!parsed.truncated)
    #expect(!"\(parsed)".contains(" p w "))
}

@Test func transferStopsAtTheLimit() {
    let parsed = transfer((0...LoginImport.maxRows).map { (["https://s\($0).example.test"], [basic("sam", "x")]) })
    #expect(parsed.candidates.count == LoginImport.maxRows)
    #expect(parsed.truncated)
}

@MainActor @Test func importBatchSharesOneAuthContextAndStopsImmediatelyOnCancel() async throws {
    let items = FakeSavedLoginItems()
    let held = ["a", "b"].map { name in
        FakeSavedLoginItems.row("\(name).example.test", account: "alex@example.test", ref: "ref-\(name)")
            .merging([kSecAttrComment as String: "100.0"]) { $1 }
    }
    items.rows = held
    let logins = SavedLogins(items: items, hasPasscode: { true })

    let aOrigin = try #require(SavedLogins.Origin(URL(string: "https://a.example.test/")))
    let bOrigin = try #require(SavedLogins.Origin(URL(string: "https://b.example.test/")))
    let cOrigin = try #require(SavedLogins.Origin(URL(string: "https://c.example.test/")))

    let later = Date(timeIntervalSince1970: 200)
    let replaceBatch = [
        ImportCandidate(origin: aOrigin, account: "alex@example.test", password: "p1", changedAt: later),
        ImportCandidate(origin: bOrigin, account: "alex@example.test", password: "p2", changedAt: later),
    ]
    let replaceResult = await logins.importBatch(replaceBatch, reason: "Replace logins")
    #expect(replaceResult == ImportBatchResult(saved: 0, updated: 2, skipped: 0, failed: 0))
    #expect(items.updated.count == 2)
    let firstCtx = items.updated[0].query[kSecUseAuthenticationContext as String] as? LAContext
    let secondCtx = items.updated[1].query[kSecUseAuthenticationContext as String] as? LAContext
    #expect(firstCtx != nil && firstCtx === secondCtx)

    // Cancel on the first update stops immediately without touching remaining items.
    let cancelling = FakeSavedLoginItems()
    cancelling.rows = held
    cancelling.updateStatus = errSecUserCanceled
    let cancelLogins = SavedLogins(items: cancelling, hasPasscode: { true })
    let cancelled = await cancelLogins.importBatch(
        replaceBatch + [ImportCandidate(origin: cOrigin, account: "sam@example.test", password: "p3")],
        reason: "Replace logins")
    #expect(cancelled == ImportBatchResult(saved: 0, updated: 0, skipped: 0, failed: 3, refusal: .cancelled))
    #expect(cancelling.updated.count == 1)

    // Only the system's own words name a cause.
    cancelling.updateStatus = errSecAuthFailed
    #expect(
        await cancelLogins.importBatch(replaceBatch, reason: "Replace logins")
            == ImportBatchResult(saved: 0, updated: 0, skipped: 0, failed: 2))
    #expect(
        await SavedLogins(items: items, hasPasscode: { false }).importBatch(replaceBatch, reason: "Replace logins")
            .refusal == .noPasscode)
    // What can't be read is not empty: nothing is added over it.
    cancelling.unavailable.withLock { $0 = true }
    #expect(
        await cancelLogins.importBatch(replaceBatch, reason: "Replace logins")
            == ImportBatchResult(saved: 0, updated: 0, skipped: 0, failed: 2))
    #expect(cancelling.added.isEmpty)
}

@MainActor @Test func aPartialSaveKeepsOnlyWhatFailedAndNeverRepeatsTheRest() async throws {
    let heldLogins = FakeSavedLoginItems()
    heldLogins.rows = [
        FakeSavedLoginItems.row("old.example.test", account: "sam", ref: "ref-old")
            .merging([kSecAttrComment as String: "100.0"]) { $1 }
    ]
    let heldCards = FakeSavedLoginItems()
    heldCards.rows = [
        [kSecAttrAccount as String: "Visa|4242|2031-04", kSecValuePersistentRef as String: Data("a".utf8)]
    ]
    let logins = SavedLogins(items: heldLogins, hasPasscode: { true })
    let cards = SavedCards(items: heldCards, hasPasscode: { true })
    let old = ImportCandidate(
        origin: try #require(SavedLogins.Origin(URL(string: "https://old.example.test/"))), account: "sam",
        password: "p1", changedAt: Date(timeIntervalSince1970: 200))
    let new = ImportCandidate(
        origin: try #require(SavedLogins.Origin(URL(string: "https://new.example.test/"))), account: "sam",
        password: "p2")
    let expiry = try #require(PaymentCard.Expiry(year: 2031, month: 4))
    func card(_ number: String) throws -> PaymentCard {
        try #require(PaymentCard(number: number, holder: "Sam", expiry: expiry, code: nil, now: Date()))
    }
    // The first card was left out: the second keeps its own place.
    let arrived = ImportParseResult(
        candidates: [old, new], cards: [try card("5555555555554444"), try card("4242424242424242")], rejected: 0,
        duplicates: 0, truncated: false)
    func save(_ picked: Set<String>, _ pickedCards: Set<Int>) async -> ImportSaveOutcome {
        await arrived.save(logins: picked, cards: pickedCards, into: logins, cards, reason: "Save")
    }

    // One login fails with no named cause: the other is saved, no card is tried.
    heldLogins.updateStatus = errSecIO
    let first = await save([old.id, new.id], [1])
    #expect(first.logins.saved == 1 && first.logins.refusal == nil && !first.isComplete)
    #expect(first.unsavedLogins == [old.id] && first.unsavedCards == [1])
    #expect(heldCards.reads.isEmpty)

    // The logins are in and the card check fails with no named cause: not done, and the card stays picked.
    heldLogins.updateStatus = errSecSuccess
    heldCards.readFailure = errSecInteractionNotAllowed
    let second = await save(first.unsavedLogins, first.unsavedCards)
    #expect(second.logins.updated == 1 && second.cards.refusal == nil && !second.isComplete)
    #expect(second.unsavedLogins.isEmpty && second.unsavedCards == [1])
    #expect(heldCards.added.isEmpty)

    // The card held under the same label is another one.
    heldCards.password = #"{"number":"4000000000024242","holder":"Sam"}"#
    let third = await save(second.unsavedLogins, second.unsavedCards)
    #expect(third.isComplete && third.cards.saved == 1)
    #expect(heldLogins.added.count == 1 && heldLogins.updated.count == 2 && heldCards.added.count == 1)
}

@Test func maskedAccountsAreDistinctWithinASite() {
    let parsed = LoginImport.parseGooglePasswordCsv(
        Data(
            "url,username,password\nhttps://example.test,alex@example.test,one\nhttps://example.test,amy@example.test,two\n"
                .utf8))
    let labels = importAccountLabels(parsed.candidates)
    #expect(Set(labels.values).count == 2)
    #expect(labels.values.allSatisfy { $0.hasPrefix("a•••@example.test · Account ") })
}
