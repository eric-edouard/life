@testable import LifeWire
import Foundation
import LifeTransport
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

@Test func anOlderLifeSaysToUpdateAndABrokenAnswerIsUnsure() async throws {
    let request = AIAccountChangeRequest(
        act: .useSavedReset, instanceId: "claude_2", savedCount: 1, creditId: nil)
    func api(answering error: String) -> MCPLifeAPI {
        let host = newHost()
        let session = Stub.session(host: host) { _ in
            .json(#"{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"\#(error)"}}"#)
        }
        let life = LifeSession(
            store: MemoryStore(credentials(host: host, access: "access-1")),
            oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
        return MCPLifeAPI(client: MCPClient(session: life, urlSession: session))
    }
    await #expect(throws: MCPError.refused("Update Life on your computer to do this from your iPhone.")) {
        try await api(answering: "Tool change_ai_account not found").changeAIAccount(request)
    }
    #expect(try await api(answering: "Internal error").changeAIAccount(request) == request.unsure)
}
