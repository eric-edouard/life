import Foundation
import Security
import Testing

@testable import MacLink

@Test func parseGooglePasswordCsvHandlesBomQuotesNewlinesAndRejectsUnsafeRows() {
    let csv = """
        \u{FEFF}name,url,username,password,note
        Utility,https://billing.example.test:443/login,alex@example.test,"pass,with""quotes
        and-newline",ok
        Duplicate,HTTPS://BILLING.EXAMPLE.TEST/other,alex@example.test,other-pass,dup
        HttpOnly,http://insecure.example.test/login,alex@example.test,pass,no
        EmbeddedCreds,https://user:secret@billing.example.test/login,alex@example.test,pass,no
        EmptyPass,https://empty.example.test/login,alex@example.test,,no
        Ported,https://portal.example.test:8443/sign-in,sam@example.test,s3cr3t!,ok
        """
    let parsed = LoginImport.parseGooglePasswordCsv(Data(csv.utf8))
    #expect(!parsed.truncated)
    #expect(parsed.duplicates == 1)
    #expect(parsed.rejected == 3)
    #expect(parsed.candidates.count == 2)
    #expect(parsed.candidates[0].origin.text == "billing.example.test")
    #expect(parsed.candidates[0].account == "alex@example.test")
    #expect(parsed.candidates[0].password == "pass,with\"quotes\nand-newline")
    #expect(parsed.candidates[1].origin.text == "portal.example.test:8443")
    #expect(parsed.candidates[1].password == "s3cr3t!")
    #expect(!parsed.candidates[0].description.contains("quotes"))
}

@MainActor @Test func importBatchRespectsConflictPolicyAndReportsExactCounts() async throws {
    let items = FakeSavedLoginItems()
    items.rows = [FakeSavedLoginItems.row("billing.example.test", account: "alex@example.test", ref: "existing")]
    let logins = SavedLogins(items: items, hasPasscode: { true })

    let existingOrigin = try #require(SavedLogins.Origin(URL(string: "https://billing.example.test/")))
    let newOrigin = try #require(SavedLogins.Origin(URL(string: "https://portal.example.test/")))
    let batch = [
        ImportCandidate(origin: existingOrigin, account: "alex@example.test", password: "updated-pass"),
        ImportCandidate(origin: newOrigin, account: "sam@example.test", password: "new-pass"),
        ImportCandidate(origin: newOrigin, account: "sam@example.test", password: "dup-pass"),
    ]

    let keepResult = await logins.importBatch(batch, conflictPolicy: .keepExisting, reason: "Import logins")
    #expect(keepResult == ImportBatchResult(saved: 1, updated: 0, skipped: 2, failed: 0))
    #expect(items.added.count == 1)
    #expect(items.updated.isEmpty)

    let replaceResult = await logins.importBatch(
        [ImportCandidate(origin: existingOrigin, account: "alex@example.test", password: "updated-pass")],
        conflictPolicy: .replaceExisting,
        reason: "Replace existing login"
    )
    #expect(replaceResult == ImportBatchResult(saved: 0, updated: 1, skipped: 0, failed: 0))
    #expect(items.updated.count == 1)

    let noPasscode = SavedLogins(items: FakeSavedLoginItems(), hasPasscode: { false })
    let refused = await noPasscode.importBatch(batch, reason: "Import")
    #expect(refused == ImportBatchResult(saved: 0, updated: 0, skipped: 0, failed: 3))
}
