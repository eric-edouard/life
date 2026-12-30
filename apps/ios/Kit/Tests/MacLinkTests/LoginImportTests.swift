import Foundation
import LocalAuthentication
import Security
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

@MainActor @Test func importBatchSharesOneAuthContextAndStopsImmediatelyOnCancel() async throws {
    let items = FakeSavedLoginItems()
    items.rows = [
        FakeSavedLoginItems.row("a.example.test", account: "alex@example.test", ref: "ref-a"),
        FakeSavedLoginItems.row("b.example.test", account: "alex@example.test", ref: "ref-b"),
    ]
    let logins = SavedLogins(items: items, hasPasscode: { true })

    let aOrigin = try #require(SavedLogins.Origin(URL(string: "https://a.example.test/")))
    let bOrigin = try #require(SavedLogins.Origin(URL(string: "https://b.example.test/")))
    let cOrigin = try #require(SavedLogins.Origin(URL(string: "https://c.example.test/")))

    let replaceBatch = [
        ImportCandidate(origin: aOrigin, account: "alex@example.test", password: "p1"),
        ImportCandidate(origin: bOrigin, account: "alex@example.test", password: "p2"),
    ]
    let replaceResult = await logins.importBatch(
        replaceBatch, conflictPolicy: .replaceExisting, reason: "Replace logins")
    #expect(replaceResult == ImportBatchResult(saved: 0, updated: 2, skipped: 0, failed: 0))
    #expect(items.updated.count == 2)
    let firstCtx = items.updated[0].query[kSecUseAuthenticationContext as String] as? LAContext
    let secondCtx = items.updated[1].query[kSecUseAuthenticationContext as String] as? LAContext
    #expect(firstCtx != nil && firstCtx === secondCtx)

    // Cancel on the first update stops immediately without touching remaining items.
    final class CancellingItems: SavedLoginItems, @unchecked Sendable {
        var updateCalls = 0
        let rows = [
            FakeSavedLoginItems.row("a.example.test", account: "alex@example.test", ref: "ref-a"),
            FakeSavedLoginItems.row("b.example.test", account: "alex@example.test", ref: "ref-b"),
        ]
        func add(_ item: [String: Any]) -> OSStatus { errSecSuccess }
        func update(_ query: [String: Any], with changes: [String: Any]) -> OSStatus {
            updateCalls += 1
            return errSecUserCanceled
        }
        func delete(_ query: [String: Any]) -> OSStatus { errSecSuccess }
        func copyMatching(_ query: [String: Any]) -> (OSStatus, AnyObject?) { (errSecSuccess, rows as NSArray) }
    }
    let cancelling = CancellingItems()
    let cancelLogins = SavedLogins(items: cancelling, hasPasscode: { true })
    let cancelled = await cancelLogins.importBatch(
        replaceBatch + [ImportCandidate(origin: cOrigin, account: "sam@example.test", password: "p3")],
        conflictPolicy: .replaceExisting,
        reason: "Replace logins")
    #expect(cancelled == ImportBatchResult(saved: 0, updated: 0, skipped: 0, failed: 3))
    #expect(cancelling.updateCalls == 1)
}
