@testable import LifeWire
import Foundation
import Testing
import Wire

/// His phone's acts on one AI account, as Life's server tests wrote its answers.
@Test func aSavedResetNamesOneAccountAndTheCountHeSaw() throws {
    let overview = try JSONDecoder.wire.decode(
        AIAccountsOverview.self, from: Data(wireText("life/read_settings_ai_accounts.json").utf8))
    let accounts = try #require(overview.accounts)
    let use = try #require(AIAccountChangeRequest.useSavedReset(of: accounts[1]))
    let sent = try #require(
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(use)) as? [String: AnyHashable])
    #expect(
        sent == ["act": "use_saved_reset", "confirmed": true, "instanceId": "claude_2", "savedCount": 1])
    #expect(AIAccountChangeRequest.useSavedReset(of: accounts[0]) == nil)

    let allow = try #require(
        try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(AIAccountChangeRequest.allowUsageAccess(to: accounts[0])))
            as? [String: AnyHashable])
    #expect(allow == ["act": "allow_usage_access", "confirmed": true, "instanceId": "claudeAgent"])
    #expect(use.unsure.result == .unsure && use.unsure.note?.contains("may have been used") == true)
}

@Test func anAccountChangeIsDoneWithFreshUsageOrUnsure() throws {
    let done = try AIAccountChanged.parsed(wireText("life/change_ai_account.json"))
    #expect(done.result == .done && done.note == nil)
    #expect(done.usage?.instanceId == "claude_2" && done.usage?.savedResets?.count == 0)

    let unsure = try AIAccountChanged.parsed(wireText("life/change_ai_account_unsure.json"))
    #expect(unsure.result == .unsure && unsure.usage == nil && unsure.note?.contains("may have been used") == true)
}
