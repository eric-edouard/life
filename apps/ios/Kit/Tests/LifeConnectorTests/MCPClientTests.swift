@testable import LifeTransport
@testable import LifeWire
import Foundation
import Glance
import MacLink
import Synchronization
import Testing
import Wire

private func client(
    host: String, access: String = "access-1",
    events: @escaping @Sendable (String, [String: String]) -> Void = { _, _ in },
    _ handler: @escaping @Sendable (Seen) -> Reply
) -> MCPClient {
    let session = Stub.session(host: host, handler)
    let life = LifeSession(
        store: MemoryStore(credentials(host: host, access: access)),
        oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    return MCPClient(session: life, urlSession: session, events: events)
}

private func progress(_ token: String, _ message: String) -> String {
    #"data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"\#(token)","progress":1,"message":"\#(message)"}}"#
        + "\n\n"
}

@Test func aJSONAnswerGivesTheToolsTextAndTheRequestCarriesTheEnvelope() async throws {
    let host = newHost()
    let sent = Mutex<Seen?>(nil)
    let mcp = client(host: host) { request in
        sent.withLock { $0 = request }
        return .json(resultMessage(#"{"total":0}"#))
    }
    #expect(try await mcp.call("read_matter", ["id": "matter_a"]) == #"{"total":0}"#)
    let request = try #require(sent.withLock { $0 })
    #expect(request.url.path == "/mcp")
    #expect(request.method == "POST")
    let header = { (name: String) in request.headers.first { $0.key.lowercased() == name }?.value }
    #expect(header("authorization") == "Bearer access-1")
    #expect(header("accept") == "application/json, text/event-stream")
    #expect(header("mcp-protocol-version") == "2026-07-28")
    #expect(header("mcp-method") == "tools/call")
    #expect(header("mcp-name") == "read_matter")
    let params = try #require(request.json["params"] as? [String: Any])
    #expect(params["name"] as? String == "read_matter")
    #expect((params["arguments"] as? [String: String]) == ["id": "matter_a"])
    let meta = try #require(params["_meta"] as? [String: Any])
    #expect(meta["io.modelcontextprotocol/protocolVersion"] as? String == "2026-07-28")
    #expect((meta["io.modelcontextprotocol/clientInfo"] as? [String: String])?["name"] == "Life for iPhone")
    // No progress asked, no token sent.
    #expect(meta["progressToken"] == nil)
}

@Test func aTapsKeyTravelsInTheEnvelopeBesideTheProgressToken() async throws {
    let sent = Mutex<Seen?>(nil)
    let mcp = client(host: newHost()) { request in
        sent.withLock { $0 = request }
        return .json(resultMessage("ok"))
    }
    _ = try await mcp.call("answer_request_for_owner", ["ref": "dec_1"], answerKey: "tap-key") { _ in }
    let params = try #require(sent.withLock { $0 }?.json["params"] as? [String: Any])
    let meta = try #require(params["_meta"] as? [String: Any])
    #expect(meta["life/answerKey"] as? String == "tap-key")
    #expect(meta["progressToken"] is String)
}

@Test func aSendFromTheChatSaysSoBesideTheTapsKeyNeverAsAnArgument() async throws {
    var answer = AnswerRequest(ref: "dec_1", options: ["send"], cardVersion: "v1")
    for isFromChat in [true, false] {
        answer.isFromChat = isFromChat
        let sent = Mutex<Seen?>(nil)
        let mcp = client(host: newHost()) { request in
            sent.withLock { $0 = request }
            return .json(resultMessage("ok"))
        }
        _ = try await mcp.call(
            "answer_request_for_owner", answer, answerKey: "tap-key", isFromChat: answer.isFromChat
        ) { _ in }
        let params = try #require(sent.withLock { $0 }?.json["params"] as? [String: Any])
        let meta = try #require(params["_meta"] as? [String: Any])
        #expect(meta["life/fromChat"] as? Bool == (isFromChat ? true : nil))
        // An older Life refuses an argument it doesn't know.
        #expect(Set(try #require(params["arguments"] as? [String: Any]).keys) == ["ref", "options", "cardVersion"])
    }
}

@Test func aStreamGivesItsProgressThenTheResult() async throws {
    let mcp = client(host: newHost()) { request in
        let params = request.json["params"] as? [String: Any]
        let token = (params?["_meta"] as? [String: Any])?["progressToken"] as? String ?? ""
        return .stream(
            progress("someone-else", "ignored"), progress(token, "one"),
            #"data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"\#(token)","progress":2}}"#
                + "\n\n",
            progress(token, "two"), "data: \(resultMessage("done"))\n\n")
    }
    let heard = Mutex<[String]>([])
    let text = try await mcp.call("change_registered_agent", ["action": "start"]) { message in
        heard.withLock { $0.append(String(decoding: message, as: UTF8.self)) }
    }
    #expect(text == "done")
    #expect(heard.withLock { $0 } == ["one", "two"])
}

@Test func aStreamThatEndsWithNoResultIsDropped() async throws {
    let host = newHost()
    let mcp = client(host: host) { _ in .stream(progress("x", "one")) }
    await #expect(throws: MCPError.streamDropped) { try await mcp.call("answer_request_for_owner") { _ in } }
    // Cut mid-event, or by the connection.
    let cut = client(host: newHost()) { _ in .stream("data: {\"jsonrpc\"", failure: .networkConnectionLost) }
    await #expect(throws: MCPError.streamDropped) { try await cut.call("answer_request_for_owner") { _ in } }
}

@Test func aResultFlaggedAsAnErrorIsRefusedWithItsText() async throws {
    let mcp = client(host: newHost()) { _ in .json(resultMessage("not sent: no chat", isError: true)) }
    await #expect(throws: MCPError.refused("not sent: no chat")) { try await mcp.call("answer_request_for_owner") }
}

/// Refused arguments are told by Life's `_meta` `life/refusal`, never by the words' prefix (ios-state audit #3).
@Test func refusedArgumentsAreReadFromTheRefusalsKind() async throws {
    let reply =
        #"{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"too small at words"}],"isError":true,"_meta":{"life/refusal":"invalid_arguments"}}}"#
    let mcp = client(host: newHost()) { _ in .json(reply) }
    await #expect(throws: MCPError.invalidArguments("too small at words")) { try await mcp.call("ask_life") }
    let gone = client(host: newHost()) { _ in .json(reply.replacing("invalid_arguments", with: "already_removed")) }
    await #expect(throws: MCPError.alreadyRemoved) { try await gone.call("delete_from_memory") }
}

/// `HeldReports.refused` costs the report a part of it: only a Life too old for it may ask that.
@Test func aReportIsRefusedOnlyByA400() async throws {
    let report = PhoneReport.Submission(
        .dictationFailure(phone: "failed", computer: "timed_out", languages: [], missing: [], outcome: "failed"))
    let old = client(host: newHost()) { _ in Reply(status: 400) }
    await #expect {
        try await old.reportToDeveloper(report)
    } throws: { error in
        if case .refused? = error as? MCPError { true } else { false }
    }
    let broken = client(host: newHost()) { _ in Reply(status: 500) }
    await #expect(throws: MCPError.failed("Life answered 500.")) { try await broken.reportToDeveloper(report) }
}

@Test func aServerErrorOrAJSONRPCErrorFails() async throws {
    let broken = client(host: newHost()) { _ in Reply(status: 500) }
    await #expect(throws: MCPError.failed("Life answered 500.")) {
        try await broken.call("read_pending_owner_requests")
    }
    let rpc = client(host: newHost()) { _ in
        .json(#"{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"Invalid arguments"}}"#)
    }
    await #expect(throws: MCPError.failed("Invalid arguments")) { try await rpc.call("read_pending_owner_requests") }
    let garbage = client(host: newHost()) { _ in .json("<html>") }
    await #expect(throws: MCPError.failed("Life’s answer is not JSON-RPC.")) {
        try await garbage.call("read_pending_owner_requests")
    }
}

@Test(arguments: [
    URLError.Code.cannotFindHost, .cannotConnectToHost, .timedOut, .networkConnectionLost,
    .secureConnectionFailed, .serverCertificateUntrusted,
])
func aMacOutOfReachIsUnreachable(code: URLError.Code) async throws {
    let mcp = client(host: newHost()) { _ in Reply(failure: code) }
    await #expect(throws: MCPError.unreachable) { try await mcp.call("read_pending_owner_requests") }
}

/// #5017: a proxy's 502, 503, 504 or 530 means the computer did not answer, not that it answered with an error.
@Test(arguments: [502, 503, 504, 530])
func aProxyGatewayStatusIsUnreachable(status: Int) async throws {
    let mcp = client(host: newHost()) { _ in Reply(status: status) }
    await #expect(throws: MCPError.unreachable) { try await mcp.call("read_pending_owner_requests") }
}

@Test func a401IsRetriedOnceWithAFreshToken() async throws {
    let host = newHost()
    let seenBearers = Mutex<[String]>([])
    let mcp = client(host: host) { request in
        if request.url.path.hasSuffix("/token") { return tokenReply(access: "access-2") }
        let bearer = request.headers.first { $0.key.lowercased() == "authorization" }?.value ?? ""
        seenBearers.withLock { $0.append(bearer) }
        return bearer == "Bearer access-2" ? .json(resultMessage("ok")) : Reply(status: 401)
    }
    #expect(try await mcp.call("read_pending_owner_requests") == "ok")
    #expect(seenBearers.withLock { $0 } == ["Bearer access-1", "Bearer access-2"])
    // Refused again with the new token: unknownPhone (pairing kept).
    let refused = client(host: newHost()) { request in
        request.url.path.hasSuffix("/token") ? tokenReply(access: "access-2") : Reply(status: 401)
    }
    await #expect(throws: MCPError.unknownPhone) { try await refused.call("read_pending_owner_requests") }
}

@Test func anUnpairedPhoneCallsNothing() async throws {
    let host = newHost()
    let session = Stub.session(host: host) { _ in Reply(status: 500) }
    let mcp = MCPClient(
        session: LifeSession(store: MemoryStore(), oauth: LifeOAuth(session: session)), urlSession: session)
    await #expect(throws: MCPError.notPaired) { try await mcp.call("read_pending_owner_requests") }
    #expect(!Stub.requested(host))
}

/// A large reply arriving in 16 KB chunks must use the whole-body read, never the per-byte progress loop.
@Test func aBigReplyReadsOneWholeBody() async throws {
    let card =
        #"{"ref":"dec_000000000001","group":"agent question","title":"t","question":"q","asker":"a","options":[],"context":"> \#(String(repeating: "word ", count: 120))\n\n*someone*\n\n\#(String(repeating: "more ", count: 200))"}"#
    let text =
        #"{"requestsForOwner":[\#(Array(repeating: card, count: 265).joined(separator: ","))],"counts":{},"total":265,"deadlinesToday":0}"#
    let body = Data(resultMessage(text).utf8)
    let chunks = stride(from: 0, to: body.count, by: 16_384).map { body[$0..<min($0 + 16_384, body.count)] }
    let reply = Reply(headers: ["content-type": "application/json"], chunks: chunks.map { Data($0) })
    var mcp = client(host: newHost()) { _ in reply }
    let reads = Mutex(0)
    let readBody = mcp.readBody
    mcp.readBody = { request, reportConnectionLost in
        reads.withLock { $0 += 1 }
        return try await readBody(request, reportConnectionLost)
    }
    #expect(try await mcp.call("read_pending_owner_requests") == text)
    #expect(reads.withLock { $0 } == 1)
}

@Test func aPushReadAsksLifeForThatOneCardAndTheThreadReadForItsPageAndVersion() async throws {
    let sent = Mutex<[Data]>([])
    let host = newHost()
    let mcp = client(host: host) { request in
        let params = request.json["params"] as? [String: Any]
        let arguments = params?["arguments"] as? [String: Any] ?? [:]
        sent.withLock { $0.append((try? JSONSerialization.data(withJSONObject: arguments)) ?? Data()) }
        return .json(resultMessage(#"{"items":[],"earlier":null}"#))
    }
    let api = MCPLifeAPI(client: mcp)
    _ = try await api.readPendingOwnerRequests(
        pushId: "0123456789abcdef", for: PairingTarget(origin: testURL("https://\(host)")))
    _ = try await api.readLifeConversation(before: nil, beforeId: nil, ifNot: nil)
    _ = try await api.readLifeConversation(before: "2026-11-20", beforeId: 42, ifNot: "v1")
    let arguments = try sent.withLock {
        try $0.map { try #require(JSONSerialization.jsonObject(with: $0) as? [String: Any]) }
    }
    #expect(arguments[0]["pushId"] as? String == "0123456789abcdef")
    #expect(arguments[1]["before"] == nil && arguments[1]["beforeId"] == nil && arguments[1]["ifNot"] == nil)
    #expect(arguments[2]["before"] as? String == "2026-11-20")
    #expect(arguments[2]["beforeId"] as? Int == 42)
    #expect(arguments[2]["ifNot"] as? String == "v1")
}

@Test func noInternetIsOfflineNotUnreachable() async throws {
    let mcp = client(host: newHost()) { _ in Reply(failure: .notConnectedToInternet) }
    await #expect(throws: MCPError.offline) { _ = try await mcp.call("read_pending_owner_requests") }
}

@Test func everyRequestIsBoundedEvenTheTokenRefresh() async throws {
    let host = newHost()
    let seen = Mutex<[String: TimeInterval]>([:])
    let session = Stub.session(host: host) { request in
        seen.withLock { $0[request.url.path] = request.timeout }
        return request.url.path == "/mcp" ? .json(resultMessage("ok")) : tokenReply(access: "access-2")
    }
    let store = MemoryStore(credentials(host: host, expiresIn: 30))
    let life = LifeSession(store: store, oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    let mcp = MCPClient(session: life, urlSession: session)
    _ = try await mcp.call("read_pending_owner_requests")
    _ = try await mcp.call("answer_request_for_owner", ["ref": "dec_1"], answerKey: "k") { _ in }
    #expect(seen.withLock { $0["/auth/oauth2/token"] } == MCPClient.readTimeoutSeconds)
    #expect(seen.withLock { $0["/mcp"] } == MCPClient.actionIdleTimeoutSeconds)
}

/// A call that Life refused (401) after the phone was paired again with the Life at the same address: its resend never
/// takes the new pairing's bearer, it ends not paired (#818).
@Test func a401AfterARepairingAtTheSameAddressIsNeverResentWithTheNewBearer() async throws {
    let host = newHost()
    let store = MemoryStore(credentials(host: host))
    let bearers = Mutex<[String]>([])
    let session = Stub.session(host: host) { request in
        if request.url.path.hasSuffix("/token") { return tokenReply(access: "access-2") }
        bearers.withLock { $0.append(request.headers.first { $0.key.lowercased() == "authorization" }?.value ?? "") }
        store.save(
            LifeCredentials(
                endpoint: LifeEndpoint(
                    origin: testURL("https://\(host)"), clientID: "client-new",
                    tokenEndpoint: testURL("https://\(host)/auth/oauth2/token"), resource: "https://\(host)/mcp"),
                tokens: LifeTokens(
                    access: "access-new", refresh: "refresh-new", expiresAt: epoch.addingTimeInterval(3600))))
        return Reply(status: 401)
    }
    let life = LifeSession(store: store, oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    await #expect(throws: MCPError.notPaired) {
        try await MCPClient(session: life, urlSession: session).call("read_pending_owner_requests")
    }
    #expect(bearers.withLock { $0 } == ["Bearer access-1"])
    #expect(store.load()?.tokens.access == "access-new")
}

/// A call that streams no progress is the phone's own outage: `life.call.failed` names the tool and why, whatever the
/// tool. A call that acts streams its steps, so its failure is its `life.action`'s and records nothing here.
@Test func aFailedCallIsAnEvent() async throws {
    let recorded = Mutex<[(name: String, tool: String, reason: String)]>([])
    let refused = client(
        host: newHost(),
        events: { name, fields in recorded.withLock { $0.append((name, fields["tool"] ?? "", fields["reason"] ?? "")) }
        }
    ) { _ in Reply(status: 500) }
    await #expect(throws: MCPError.failed("Life answered 500.")) {
        try await refused.call("read_matter", ["id": "matter_a"])
    }
    // An action without a stream of its own goes through the same door: the event names what the code decides.
    await #expect(throws: MCPError.failed("Life answered 500.")) {
        _ = try await refused.call("change_setting", ["monthlyUsd": "40"])
    }
    let mine = recorded.withLock { $0 }
    #expect(mine.map(\.tool) == ["read_matter", "change_setting"])
    #expect(mine.map(\.name) == ["life.call.failed", "life.call.failed"])
    #expect(mine.map(\.reason) == ["failed", "failed"])
    await #expect(throws: MCPError.failed("Life answered 500.")) {
        _ = try await refused.call("change_matter", ["id": "matter_a"]) { _ in }
    }
    #expect(recorded.withLock { $0.count } == 2)
}

@Test func transientErrorsAreOnlyUnreachableAndDroppedStreams() {
    #expect(MCPError.unreachable.isTransient)
    #expect(MCPError.streamDropped.isTransient)
    #expect(!MCPError.timedOut.isTransient)
    #expect(!MCPError.notPaired.isTransient)
    #expect(!MCPError.failed("Life answered 500.").isTransient)
}

@Test func aFileGoesAsItsBytesWithTheBearerAndComesBackByItsIdOrItsCard() async throws {
    let host = newHost()
    let target = PairingTarget(origin: testURL("https://\(host)"))
    let seen = Mutex<[Seen]>([])
    let mcp = client(host: host) { request in
        if request.url.path.hasSuffix("/token") { return tokenReply(access: "access-2") }
        seen.withLock { $0.append(request) }
        if header(request, "authorization") == "Bearer access-1" { return Reply(status: 401) }
        if request.method == "POST" { return .json(#"{"id":"file_a","size":3}"#) }
        if request.url.path.hasSuffix("/files/dec_000000000001/review/0") {
            return Reply(chunks: [Data("review-pdf".utf8)])
        }
        if request.url.path.hasSuffix("/files/dec_000000000001/1") { return Reply(chunks: [Data("pdf".utf8)]) }
        return request.url.path.hasSuffix("/files/file_a")
            ? Reply(chunks: [Data("abc".utf8)]) : Reply(status: 404)
    }
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try Data("abc".utf8).write(to: file)
    defer { try? FileManager.default.removeItem(at: file) }
    func read(_ download: URL) throws -> Data {
        defer { try? FileManager.default.removeItem(at: download) }
        return try Data(contentsOf: download)
    }
    let chat = ChatRef(source: "line", key: "!kít:life.local")
    let kept = try await mcp.uploadFile(
        file, type: "image/jpeg", chat: chat, for: target, sent: { _ in /* Unread. */ })
    #expect(kept == "file_a")
    let sent = try #require(seen.withLock { $0.last })
    #expect(sent.method == "POST" && sent.url.path.hasSuffix("/files") && sent.body == Data("abc".utf8))
    // The chat it is for, never in the address.
    #expect(header(sent, "x-life-chat")?.removingPercentEncoding == chat.description && sent.url.query == nil)
    #expect(header(sent, "content-type") == "image/jpeg" && header(sent, "authorization") == "Bearer access-2")
    #expect(try read(await mcp.readFile("file_a", for: target)) == Data("abc".utf8))
    #expect(try #require(seen.withLock { $0.last }).url.absoluteString.hasSuffix("/files/file_a"))
    await #expect(throws: MCPError.failed("Life no longer has this file.")) {
        try await mcp.readFile("file_b", for: target)
    }
    // A card's file, by the card and its place in the draft.
    #expect(
        try read(await mcp.readCardFile("dec_000000000001", index: 1, thumb: false, for: target)) == Data("pdf".utf8))
    #expect(try #require(seen.withLock { $0.last }).url.query == nil)
    // A tile's picture of it: a video's poster frame.
    #expect(
        try read(await mcp.readCardFile("dec_000000000001", index: 1, thumb: true, for: target)) == Data("pdf".utf8))
    #expect(try #require(seen.withLock { $0.last }).url.query == "form=thumb")
    // A card's bound review file, full bytes and thumbnail form.
    #expect(
        try read(await mcp.readReviewFile("dec_000000000001", index: 0, thumb: false, for: target))
            == Data("review-pdf".utf8))
    #expect(try #require(seen.withLock { $0.last }).url.query == nil)
    #expect(
        try read(await mcp.readReviewFile("dec_000000000001", index: 0, thumb: true, for: target))
            == Data("review-pdf".utf8))
    #expect(try #require(seen.withLock { $0.last }).url.query == "form=thumb")
    // Life's own words when the Mac's disk is full or his chat can't take it; nothing for a minute reads as a dropped
    // connection.
    let full = MCPError.failed("The Mac’s disk is full.")
    let old = MCPError.failed("Update Life on your computer to send files over 25 MB.")
    for (status, error) in [(507, full), (422, full), (413, old), (408, .streamDropped)] {
        let refusing = newHost()
        let refused = client(host: refusing) { _ in
            Reply(status: status, chunks: [Data("The Mac’s disk is full.".utf8)])
        }
        await #expect(throws: error) {
            try await refused.uploadFile(
                file, type: "image/jpeg", chat: nil, for: PairingTarget(origin: testURL("https://\(refusing)")),
                sent: { _ in /* Unread. */ })
        }
    }
}

private func header(_ seen: Seen, _ name: String) -> String? {
    seen.headers.first { $0.key.lowercased() == name }?.value
}

/// A chat file goes through the file door with its form as a real query (never a percent-encoded `?` in the path), at
/// 60 s: a first `playable` may transcode for longer than a read's 10 s. An iCloud-offloaded file is gone (410).
@Test func aChatFileCarriesItsFormAsAQueryAtSixtySecondsAndAnOffloadedOneIsGone() async throws {
    let seen = Mutex<Seen?>(nil)
    let mcp = client(host: newHost()) { request in
        seen.withLock { $0 = request }
        return request.url.path.hasSuffix("/chat-files/cf_offloaded")
            ? .json(#"{"reason":"On iCloud, not on this Mac"}"#, status: 410) : Reply(chunks: [Data("jpg".utf8)])
    }
    #expect(try await mcp.readChatFile("cf_abc", form: .thumb) == Data("jpg".utf8))
    let sent = try #require(seen.withLock { $0 })
    #expect(sent.url.path.hasSuffix("/chat-files/cf_abc"))
    #expect(sent.url.query == "form=thumb")
    #expect(sent.timeout == 60)
    await #expect(throws: MCPError.gone) { try await mcp.readChatFile("cf_offloaded", form: .full) }
}

/// Regression case `messaging-phone-speed`: a chat file is read from the Mac once per form, a second ask under way
/// waits for the first, and the bytes stay in memory until the cache is cleared (a hide, a deletion, a new pairing).
@Test func aChatFileIsReadOnceAndKeptUntilCleared() async throws {
    let asked = Mutex<[String]>([])
    let mcp = client(host: newHost()) { request in
        asked.withLock { $0.append("\(request.url.lastPathComponent) \(request.url.query ?? "")") }
        usleep(100_000)  // slow enough for the second ask to find the first under way
        return Reply(chunks: [Data("jpg".utf8)])
    }
    async let row = mcp.readChatFile("cf_abc", form: .thumb)
    async let ahead = mcp.readChatFile("cf_abc", form: .thumb)
    #expect(try await [row, ahead] == [Data("jpg".utf8), Data("jpg".utf8)])
    #expect(try await mcp.readChatFile("cf_abc", form: .thumb) == Data("jpg".utf8))
    #expect(asked.withLock { $0 } == ["cf_abc form=thumb"])
    _ = try await mcp.readChatFile("cf_abc", form: .full)
    #expect(asked.withLock { $0.count } == 2)
    mcp.clearChatFileCache()
    _ = try await mcp.readChatFile("cf_abc", form: .thumb)
    #expect(asked.withLock { $0.count } == 3)
}

@Test func aHeldPollIsAnEventsPollWithItsOwnTimeoutAndSharesTheBearerRefresh() async throws {
    let seen = Mutex<[Seen]>([])
    let poll = try wireText("life/events_poll_chat_changed.json")
    let mcp = client(host: newHost()) { request in
        if request.url.path.hasSuffix("/token") { return tokenReply(access: "access-2") }
        seen.withLock { $0.append(request) }
        let bearer = request.headers.first { $0.key.lowercased() == "authorization" }?.value
        guard bearer == "Bearer access-2" else { return Reply(status: 401) }
        let method = request.json["method"] as? String
        return .json(
            method == "events/poll"
                ? #"{"jsonrpc":"2.0","id":1,"result":\#(poll)}"#
                : resultMessage(
                    #"{"chats":[],"networkReach":[],"unreadChats":0,"archivedCount":0,"earlier":null,"version":"v1","#
                        + #""owner":{"languages":null,"translateInto":null,"sendsFromHere":false}}"#))
    }
    let api = MCPLifeAPI(client: mcp)
    let text = try await api.pollChatChanges(cursor: "c1", wait: .seconds(50))
    #expect(text.events.count == 4)
    _ = try await api.readChatList(archived: false, before: nil, filter: nil, ifNot: nil, merged: true, sources: nil)
    let requests = seen.withLock { $0 }
    // The poll's 401, then its retry with the fresh token, then the read: one request path for both methods.
    #expect(requests.count == 3)
    let header = { (request: Seen, name: String) in request.headers.first { $0.key.lowercased() == name }?.value }
    let polled = requests[1]
    #expect(header(polled, "mcp-method") == "events/poll")
    #expect(header(polled, "mcp-name") == nil)
    #expect(polled.timeout == 65)
    let params = try #require(polled.json["params"] as? [String: Any])
    #expect(params["name"] as? String == "chat.changed")
    #expect(params["cursor"] as? String == "c1")
    #expect(params["wait"] as? Int == 50000)
    #expect(params["_meta"] is [String: Any])
    let read = requests[2]
    #expect(header(read, "mcp-method") == "tools/call")
    #expect(header(read, "mcp-name") == "read_chat_list")
    #expect(read.timeout == MCPClient.readTimeoutSeconds)
    let arguments = try #require((read.json["params"] as? [String: Any])?["arguments"] as? [String: Any])
    #expect(arguments["merged"] as? Bool == true && arguments["archived"] == nil)
}

@Test func aChatMarksChangeIsTheServersShapeWithAClearedPinAsNull() async throws {
    let ben = try #require(ChatRef("chat:whatsapp|33600000001@s.whatsapp.net"))
    let change = ChatMarksChange(
        .chats([.init(ben, readInLifeThrough: MessageRef("msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/9"))]),
        pinned: .clear, mutedUntil: .set(.always), archived: true)
    let json = try #require(
        JSONSerialization.jsonObject(with: JSONEncoder().encode(change)) as? [String: Any])
    let chats = try #require(json["chats"] as? [[String: Any]])
    #expect(chats.first?["chat"] as? String == "chat:whatsapp|33600000001@s.whatsapp.net")
    #expect(chats.first?["readInLifeThrough"] as? String == "msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/9")
    #expect(json["pinned"] is NSNull)
    #expect(json["mutedUntil"] as? String == "always")
    #expect(json["archived"] as? Bool == true)
    #expect(Set(json.keys) == ["chats", "pinned", "mutedUntil", "archived"])
    let notify = try #require(
        JSONSerialization.jsonObject(with: JSONEncoder().encode(ChatMarksChange(.source("line"), notify: .set(.quiet))))
            as? [String: String])
    #expect(notify == ["source": "line", "notify": "quiet"])
}

/// Regression case `messaging-phone-speed`: invalidating chat files actually evicts a stored response.
@Test func clearingChatFilesEvictsCachedResponses() throws {
    let host = newHost()
    let mcp = client(host: host) { _ in .json("{}") }
    let url = try #require(URL(string: "https://\(host)/chat-files/token?form=full"))
    let request = URLRequest(url: url)
    let response = try #require(
        HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: nil, headerFields: ["Cache-Control": "private, max-age=600"]))
    mcp.fileCache.storeCachedResponse(
        CachedURLResponse(response: response, data: Data("photo".utf8), storagePolicy: .allowedInMemoryOnly),
        for: request)
    #expect(mcp.fileCache.cachedResponse(for: request) != nil)
    mcp.clearChatFileCache()
    #expect(mcp.fileCache.cachedResponse(for: request) == nil)
    #expect(mcp.fileCache.diskCapacity == 0)
}

@Test func hostUpdateUsesPairedBearerAndNeverRepeatsARejectedDecision() async throws {
    let host = newHost()
    let target = PairingTarget(origin: testURL("https://\(host)"), clientID: "client-1")
    let id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
    let posts = Mutex(0)
    let mcp = client(host: host) { request in
        #expect(request.url.path == "/host-update")
        #expect(request.headers.first { $0.key.lowercased() == "authorization" }?.value == "Bearer access-1")
        if request.method == "GET" {
            return .json(
                """
                {"platform":"mac","current":"1.0.0","target":"2.0.0","phase":"available","offerId":"\(id)"}
                """)
        }
        posts.withLock { $0 += 1 }
        #expect(request.json as? [String: String] == ["action": "update", "offerId": id])
        return Reply(status: 401)
    }
    guard case .status(let status, _, _) = try await mcp.hostUpdate(for: target, decision: nil) else {
        Issue.record("missing offer")
        return
    }
    let decision = try #require(HostUpdate.Decision(status: status, action: .update))
    await #expect(throws: URLError.self) { try await mcp.hostUpdate(for: target, decision: decision) }
    #expect(posts.withLock { $0 } == 1)
}

@Test func hostUpdateHeadersSurviveAnIdleOrNewerUpdater() async throws {
    for code in [204, 200] {
        let host = newHost()
        let target = PairingTarget(origin: testURL("https://\(host)"), clientID: "client-1")
        let mcp = client(host: host) { _ in
            Reply(
                status: code, headers: ["Life-Protocol": "2-3", "Life-Pilot-Build": "20261218.1422"],
                chunks: code == 200 ? [Data(#"{"phase":"future"}"#.utf8)] : [])
        }
        guard case .inactive(let phone, _) = try await mcp.hostUpdate(for: target, decision: nil) else {
            Issue.record("missing phone version fit")
            return
        }
        #expect(phone?.advice == .updatePhone)
        #expect(phone?.pilotBuild == "20261218.1422")
    }
}

@Test func hostUpdateParsesHostMovingHeaderWhenParked() async throws {
    let host = newHost()
    let target = PairingTarget(origin: testURL("https://\(host)"), clientID: "client-1")
    let mcp = client(host: host) { _ in
        Reply(
            status: 204,
            headers: ["Life-Protocol": "1-1", "Life-Host-Moving": "2026-12-26T12:00:00.000Z"])
    }
    guard case .inactive(_, let hostMovingSince) = try await mcp.hostUpdate(for: target, decision: nil) else {
        Issue.record("expected inactive response with moving header")
        return
    }
    #expect(hostMovingSince == "2026-12-26T12:00:00.000Z")
}

@Test func artifactPreviewVerifiesWrapperDigestAndRejectsTampering() async throws {
    let host = newHost()
    let target = PairingTarget(origin: testURL("https://\(host)"), clientID: "client-1")
    let ref = try #require(ArtifactRef(parsing: "artifact:art_0123456789abcdef/rev_fedcba9876543210"))
    let wrapper = "<!doctype html><html><body><iframe sandbox=\"\" srcdoc=\"hi\"></iframe></body></html>"
    let wrapperDigest = sha256Hex(Data(wrapper.utf8))
    let manifestDigest = sha256Hex(Data("manifest".utf8))
    let manifestJSON = """
        {"manifest":{"artifactId":"\(ref.artifactId)","revisionId":"\(ref.revisionId)","title":"Kyoto Guide","format":"markdown","digest":"\(manifestDigest)","wrapperDigest":"\(wrapperDigest)","documentDigest":"\(wrapperDigest)","bytes":\(wrapper.utf8.count),"warnings":[]}}
        """

    let goodClient = client(host: host) { request in
        if request.url.path.hasSuffix("/manifest") {
            return .json(manifestJSON)
        }
        return Reply(
            status: 200,
            headers: [
                "Cache-Control": "no-store",
                "Content-Disposition": "attachment; filename=\"artifact-preview.bin\"",
                "Content-Type": "application/octet-stream",
                "X-Content-Type-Options": "nosniff",
                "X-Life-Artifact-Digest": manifestDigest,
            ],
            chunks: [Data(wrapper.utf8)]
        )
    }
    let loaded = try await goodClient.readArtifactPreview(ref, for: target)
    #expect(loaded.manifest.title == "Kyoto Guide")
    #expect(loaded.wrapperHTML == wrapper)
    #expect(loaded.verifiedDigest == manifestDigest)

    // Preview served as text/html instead of application/octet-stream must be rejected.
    let htmlContentTypeClient = client(host: host) { request in
        if request.url.path.hasSuffix("/manifest") {
            return .json(manifestJSON)
        }
        return Reply(
            status: 200,
            headers: [
                "Content-Type": "text/html; charset=utf-8",
                "X-Life-Artifact-Digest": manifestDigest,
            ],
            chunks: [Data(wrapper.utf8)]
        )
    }
    await #expect(throws: URLError.self) { _ = try await htmlContentTypeClient.readArtifactPreview(ref, for: target) }

    // Tampered bytes must fail closed even if header digest and content type match.
    let tamperedClient = client(host: host) { request in
        if request.url.path.hasSuffix("/manifest") {
            return .json(manifestJSON)
        }
        return Reply(
            status: 200,
            headers: [
                "Content-Type": "application/octet-stream",
                "X-Life-Artifact-Digest": manifestDigest,
            ],
            chunks: [Data((wrapper + "<script>evil()</script>").utf8)]
        )
    }
    await #expect(throws: URLError.self) { _ = try await tamperedClient.readArtifactPreview(ref, for: target) }
}

private func activityClient(
    host: String, _ handler: @escaping @Sendable (Seen) -> Reply
) -> MCPClient {
    let c = credentials(host: host)
    let e = c.endpoint
    let link = MacLinkAddress(mac: String(repeating: "a1", count: 32), relay: "https://relay.example")
    let endpoint = LifeEndpoint(
        origin: e.origin, clientID: e.clientID, tokenEndpoint: e.tokenEndpoint, resource: e.resource, macLink: link)
    let session = Stub.session(host: host, handler)
    let life = LifeSession(
        store: MemoryStore(LifeCredentials(endpoint: endpoint, tokens: c.tokens)),
        oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    return MCPClient(session: life, urlSession: session, activityRegistration: isolatedActivityKeys().registration)
}

@Test func liveActivityTokenUsesPairedOAuthBearerAndFailsNotPairedOnRevoke() async throws {
    let seen = Mutex<[Seen]>([])
    let mcp = activityClient(host: newHost()) { request in
        seen.withLock { $0.append(request) }
        return .json(#"{"stored":true}"#)
    }
    let api = MCPLifeAPI(client: mcp)
    let token = String(repeating: "ab", count: 32)
    let askId = UUID()
    try await api.setLiveActivityToken(token, askId: nil)
    try await api.setLiveActivityToken(token, askId: askId)
    try await api.clearLiveActivityTokens()
    try await api.setLiveActivityToken(token, askId: nil)

    let calls = seen.withLock { $0 }
    try #require(calls.count == 4)
    for call in calls {
        #expect(call.url.path == "/live-activity-token")
        #expect(call.headers.first { $0.key.lowercased() == "authorization" }?.value == "Bearer access-1")
        #expect(call.macLink != nil)
    }
    #expect(calls.map(\.method) == ["PUT", "PUT", "DELETE", "PUT"])
    let key = try #require(calls[0].json["activityKey"] as? String)
    #expect(Data(base64Encoded: key)?.count == 32)
    #expect(calls[0].json["token"] as? String == token)
    #expect(calls[0].json["askId"] == nil)
    #expect(calls[1].json["askId"] as? String == askId.uuidString)
    #expect(calls[1].json["activityKey"] as? String == key)
    #expect(calls[2].json["activityKey"] == nil)
    #expect(calls[3].json["activityKey"] as? String != key)
    let generations = calls.compactMap { $0.json["generation"] as? Int64 }
    try #require(generations.count == 4)
    #expect(generations[0] == generations[1])
    #expect(generations[1] < generations[2])
    #expect(generations[2] < generations[3])

    let revoked = activityClient(host: newHost()) { request in
        request.url.path.hasSuffix("/token")
            ? Reply.json(#"{"error":"invalid_grant"}"#, status: 400)
            : Reply(status: 401)
    }
    await #expect(throws: MCPError.unknownPhone) {
        try await revoked.setLiveActivityToken(token, askId: nil)
    }
    await #expect(throws: MCPError.unknownPhone) { try await revoked.clearLiveActivityTokens() }
}

@Test func liveActivityKeyNeverLeavesWithoutMacLinkAndRenewsOnConflict() async throws {
    let direct = client(host: newHost()) { _ in
        Issue.record("unexpected direct registration")
        return .json("{}")
    }
    let token = String(repeating: "ab", count: 32)
    await #expect(throws: MCPError.notPaired) { try await direct.setLiveActivityToken(token, askId: nil) }
    let seen = Mutex<[Seen]>([])
    let linked = activityClient(host: newHost()) { request in
        seen.withLock {
            $0.append(request)
            return $0.count == 1
                ? .json(#"{"generation":4102444800000}"#, status: 409)
                : .json(#"{"stored":true}"#)
        }
    }
    await #expect(throws: ActivityKeyRenewed.self) { try await linked.setLiveActivityToken(token, askId: nil) }
    try await linked.setLiveActivityToken(token, askId: nil)
    let calls = seen.withLock { $0 }
    try #require(calls.count == 2)
    #expect(calls[0].json["activityKey"] as? String != calls[1].json["activityKey"] as? String)
    #expect(calls[1].json["generation"] as? Int64 == 4102444800001)
}

@Test func liveActivityReconnectRetriesDisableWithoutReinstatingRetiredKey() async throws {
    let calls = Mutex<[Seen]>([])
    let mcp = activityClient(host: newHost()) { request in
        calls.withLock {
            $0.append(request)
            return $0.count == 2 ? Reply(failure: .networkConnectionLost) : .json("{}")
        }
    }
    let token = String(repeating: "ab", count: 32)
    try await mcp.setLiveActivityToken(token, askId: nil)
    await #expect(throws: MCPError.unreachable) { try await mcp.clearLiveActivityTokens() }
    try await mcp.clearLiveActivityTokens()
    try await mcp.setLiveActivityToken(token, askId: nil)
    let requests = calls.withLock { $0 }
    try #require(requests.count == 4)
    #expect(requests[1].body == requests[2].body)
    #expect(requests[0].json["activityKey"] as? String != requests[3].json["activityKey"] as? String)
}

/// Regression case (#5129): `reconnect_messaging_network` refuses to send passwords, codes, or cookies when the pairing
/// has no end-to-end encrypted Mac link, and makes zero network requests.
@Test func reconnectMessagingNetworkRefusesWithoutMacLink() async throws {
    let host = newHost()
    let calls = Mutex(0)
    let mcp = client(host: host) { _ in
        calls.withLock { $0 += 1 }
        return .json(resultMessage(#"{"status":"done","network":"instagram"}"#))
    }
    let api = MCPLifeAPI(client: mcp)
    await #expect(throws: MCPError.failed(MCPClient.macLinkRequiredReason)) {
        _ = try await api.reconnectMessagingNetwork(.start("instagram"))
    }
    #expect(calls.withLock { $0 } == 0)
}

/// A pairing with no encrypted Mac link never asks for the recovery key, and makes no request.
@Test func recoveryKeyIsNeverAskedForWithoutMacLink() async throws {
    let calls = Mutex(0)
    let mcp = client(host: newHost()) { _ in
        calls.withLock { $0 += 1 }
        return .json(#"{"key":"made-up-recovery-key"}"#)
    }
    await #expect(throws: MCPError.failed(MCPClient.macLinkRequiredReason)) {
        _ = try await MCPLifeAPI(client: mcp).askForRecoveryKey()
    }
    #expect(calls.withLock { $0 } == 0)
}

@Test(arguments: ["read_life_conversation", "search_phone", "fetch"])
func allowlistedReadsRetryOnceOnDroppedConnectionWithoutRecordingFailure(tool: String) async throws {
    let attempts = Mutex(0)
    let recorded = Mutex<[String]>([])
    let mcp = client(
        host: newHost(),
        events: { name, _ in recorded.withLock { $0.append(name) } }
    ) { _ in
        let attempt = attempts.withLock {
            $0 += 1
            return $0
        }
        return attempt == 1 ? Reply(failure: .networkConnectionLost) : .json(resultMessage(#"{"ok":true}"#))
    }
    #expect(try await mcp.call(tool) == #"{"ok":true}"#)
    #expect(attempts.withLock { $0 } == 2)
    #expect(recorded.withLock { $0 }.isEmpty)
}

@Test func pollAndGetRoutesRetryOnceOnDroppedConnection() async throws {
    let host = newHost()
    let target = PairingTarget(origin: testURL("https://\(host)"), clientID: "client-1")
    let counts = Mutex<[String: Int]>([:])
    let ref = try #require(ArtifactRef(parsing: "artifact:art_0123456789abcdef/rev_fedcba9876543210"))
    let wrapper = "<!doctype html><html><body>ok</body></html>"
    let wrapperDigest = sha256Hex(Data(wrapper.utf8))
    let manifestDigest = sha256Hex(Data("manifest".utf8))
    let manifestJSON = """
        {"manifest":{"artifactId":"\(ref.artifactId)","revisionId":"\(ref.revisionId)","title":"Guide","format":"markdown","digest":"\(manifestDigest)","wrapperDigest":"\(wrapperDigest)","documentDigest":"\(wrapperDigest)","bytes":\(wrapper.utf8.count),"warnings":[]}}
        """

    let mcp = client(host: host) { request in
        let key = "\(request.method) \(request.url.path)"
        let count = counts.withLock {
            $0[key, default: 0] += 1
            return $0[key]!
        }
        if count == 1 { return Reply(failure: .networkConnectionLost) }
        switch request.url.path {
        case "/mcp":
            return .json(#"{"jsonrpc":"2.0","id":1,"result":{"cursor":"c2","events":[]}}"#)
        case "/files/file_a":
            return Reply(chunks: [Data("abc".utf8)])
        case "/chat-files/cf_1":
            return Reply(chunks: [Data("jpg".utf8)])
        case "/host-update":
            return Reply(status: 204)
        case "/artifacts/\(ref.artifactId)/revisions/\(ref.revisionId)/manifest":
            return .json(manifestJSON)
        case "/artifacts/\(ref.artifactId)/revisions/\(ref.revisionId)/preview":
            return Reply(
                status: 200,
                headers: ["Content-Type": "application/octet-stream", "X-Life-Artifact-Digest": manifestDigest],
                chunks: [Data(wrapper.utf8)])
        default:
            return Reply(status: 404)
        }
    }

    #expect(try await mcp.poll("chat.changed", cursor: "c1", wait: .seconds(5)).contains("c2"))
    let downloaded = try await mcp.readFile("file_a", for: target)
    defer { try? FileManager.default.removeItem(at: downloaded) }
    #expect(try Data(contentsOf: downloaded) == Data("abc".utf8))
    #expect(try await mcp.readChatFile("cf_1", form: .thumb) == Data("jpg".utf8))
    guard case .inactive = try await mcp.hostUpdate(for: target, decision: nil) else {
        Issue.record("expected inactive host update")
        return
    }
    let preview = try await mcp.readArtifactPreview(ref, for: target)
    #expect(preview.wrapperHTML == wrapper)

    let seen = counts.withLock { $0 }
    #expect(seen["POST /mcp"] == 2)
    #expect(seen["GET /files/file_a"] == 2)
    #expect(seen["GET /chat-files/cf_1"] == 2)
    #expect(seen["GET /host-update"] == 2)
    #expect(seen["GET /artifacts/\(ref.artifactId)/revisions/\(ref.revisionId)/manifest"] == 2)
    #expect(seen["GET /artifacts/\(ref.artifactId)/revisions/\(ref.revisionId)/preview"] == 2)
}

@Test func secondConsecutiveDropFailsUnreachable() async throws {
    let attempts = Mutex(0)
    let mcp = client(host: newHost()) { _ in
        attempts.withLock { $0 += 1 }
        return Reply(failure: .networkConnectionLost)
    }
    await #expect(throws: MCPError.unreachable) { try await mcp.call("read_life_conversation") }
    #expect(attempts.withLock { $0 } == 2)
}

@Test func dropRetryBudgetIsSharedAcross401BearerRefresh() async throws {
    // drop -> 401 -> refresh -> ok (3 resource requests)
    do {
        let requests = Mutex(0)
        let mcp = client(host: newHost()) { request in
            if request.url.path.hasSuffix("/token") { return tokenReply(access: "access-2") }
            let n = requests.withLock {
                $0 += 1
                return $0
            }
            switch n {
            case 1: return Reply(failure: .networkConnectionLost)
            case 2: return Reply(status: 401)
            default: return .json(resultMessage("ok"))
            }
        }
        #expect(try await mcp.call("read_life_conversation") == "ok")
        #expect(requests.withLock { $0 } == 3)
    }

    // drop -> 401 -> refresh -> drop (exactly 3 resource requests, fails unreachable)
    do {
        let requests = Mutex(0)
        let mcp = client(host: newHost()) { request in
            if request.url.path.hasSuffix("/token") { return tokenReply(access: "access-2") }
            let n = requests.withLock {
                $0 += 1
                return $0
            }
            return n == 2 ? Reply(status: 401) : Reply(failure: .networkConnectionLost)
        }
        await #expect(throws: MCPError.unreachable) { try await mcp.call("read_life_conversation") }
        #expect(requests.withLock { $0 } == 3)
    }

    // 401 -> refresh -> drop -> ok (3 resource requests)
    do {
        let requests = Mutex(0)
        let mcp = client(host: newHost()) { request in
            if request.url.path.hasSuffix("/token") { return tokenReply(access: "access-2") }
            let n = requests.withLock {
                $0 += 1
                return $0
            }
            switch n {
            case 1: return Reply(status: 401)
            case 2: return Reply(failure: .networkConnectionLost)
            default: return .json(resultMessage("ok"))
            }
        }
        #expect(try await mcp.call("read_life_conversation") == "ok")
        #expect(requests.withLock { $0 } == 3)
    }

    // files GET: drop -> 401 -> refresh -> drop (exactly 3 resource requests, fails unreachable)
    do {
        let host = newHost()
        let requests = Mutex(0)
        let mcp = client(host: host) { request in
            if request.url.path.hasSuffix("/token") { return tokenReply(access: "access-2") }
            let n = requests.withLock {
                $0 += 1
                return $0
            }
            return n == 2 ? Reply(status: 401) : Reply(failure: .networkConnectionLost)
        }
        await #expect(throws: MCPError.unreachable) {
            _ = try await mcp.readChatFile("cf_budget", form: .full)
        }
        #expect(requests.withLock { $0 } == 3)
    }
}

@Test(arguments: [
    "read_hey_life_request_end", "read_custom_action", "search_custom_action",
    "ask_life", "answer_request_for_owner", "act_in_chat", "change_setting",
])
func nonAllowlistedAndInferenceToolsNeverRetryOnDrop(tool: String) async throws {
    let attempts = Mutex(0)
    let mcp = client(host: newHost()) { _ in
        attempts.withLock { $0 += 1 }
        return Reply(failure: .networkConnectionLost)
    }
    await #expect(throws: MCPError.unreachable) { try await mcp.call(tool) }
    #expect(attempts.withLock { $0 } == 1)
}

@Test func independentExclusionsAndMutationsNeverRetryOnDrop() async throws {
    // Allowed tool with answerKey != nil: his tap, which may have left on the connection it lost
    do {
        let attempts = Mutex(0)
        let mcp = client(host: newHost()) { _ in
            attempts.withLock { $0 += 1 }
            return Reply(failure: .networkConnectionLost)
        }
        await #expect(throws: MCPError.streamDropped) {
            try await mcp.call("read_life_conversation", answerKey: "tap-1")
        }
        #expect(attempts.withLock { $0 } == 1)
    }

    // Allowed tool with onProgress != nil
    do {
        let attempts = Mutex(0)
        let mcp = client(host: newHost()) { _ in
            attempts.withLock { $0 += 1 }
            return Reply(failure: .networkConnectionLost)
        }
        await #expect(throws: MCPError.unreachable) {
            try await mcp.call("read_life_conversation") { _ in }
        }
        #expect(attempts.withLock { $0 } == 1)
    }

    // POST /host-update (decision != nil)
    do {
        let host = newHost()
        let target = PairingTarget(origin: testURL("https://\(host)"), clientID: "client-1")
        let attempts = Mutex(0)
        let mcp = client(host: host) { _ in
            attempts.withLock { $0 += 1 }
            return Reply(failure: .networkConnectionLost)
        }
        let status = try JSONDecoder().decode(
            HostUpdate.self,
            from: Data(
                """
                {"platform":"mac","current":"1.0.0","target":"2.0.0","phase":"available","offerId":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"}
                """.utf8))
        let decision = try #require(HostUpdate.Decision(status: status, action: .update))
        await #expect(throws: MCPError.unreachable) {
            _ = try await mcp.hostUpdate(for: target, decision: decision)
        }
        #expect(attempts.withLock { $0 } == 1)
    }

    // POST /files (uploadFile)
    do {
        let host = newHost()
        let target = PairingTarget(origin: testURL("https://\(host)"), clientID: "client-1")
        let attempts = Mutex(0)
        let mcp = client(host: host) { _ in
            attempts.withLock { $0 += 1 }
            return Reply(failure: .networkConnectionLost)
        }
        let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try Data("abc".utf8).write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        await #expect(throws: MCPError.unreachable) {
            _ = try await mcp.uploadFile(file, type: "image/jpeg", chat: nil, for: target, sent: { _ in })
        }
        #expect(attempts.withLock { $0 } == 1)
    }

    // PUT /live-activity-token
    do {
        let attempts = Mutex(0)
        let mcp = activityClient(host: newHost()) { _ in
            attempts.withLock { $0 += 1 }
            return Reply(failure: .networkConnectionLost)
        }
        await #expect(throws: MCPError.unreachable) {
            try await mcp.setLiveActivityToken(String(repeating: "ab", count: 32), askId: nil)
        }
        #expect(attempts.withLock { $0 } == 1)
    }
}

@Test func nonDropErrorsNeverRetryEvenOnAllowlistedRead() async throws {
    let urlErrors: [URLError.Code] = [
        .timedOut, .cannotConnectToHost, .notConnectedToInternet, .userAuthenticationRequired,
    ]
    for code in urlErrors {
        let attempts = Mutex(0)
        let mcp = client(host: newHost()) { _ in
            attempts.withLock { $0 += 1 }
            return Reply(failure: code)
        }
        await #expect(throws: MCPError.self) { try await mcp.call("read_pending_owner_requests") }
        #expect(attempts.withLock { $0 } == 1)
    }
    let gatewayAttempts = Mutex(0)
    let gateway = client(host: newHost()) { _ in
        gatewayAttempts.withLock { $0 += 1 }
        return Reply(status: 502)
    }
    await #expect(throws: MCPError.unreachable) { try await gateway.call("read_pending_owner_requests") }
    #expect(gatewayAttempts.withLock { $0 } == 1)
}

@Test func overviewRequestAddsBearerPreservesRealStatusesAndRefreshesOn401() async throws {
    let host = newHost()
    let target = PairingTarget(origin: testURL("https://\(host)"), clientID: "client-1")
    let attempts = Mutex(0)
    let api = MCPLifeAPI(
        client: client(host: host) { request in
            if request.url.path.hasSuffix("/token") {
                return tokenReply(access: "access-2")
            }
            let auth = request.headers.first { $0.key.lowercased() == "authorization" }?.value
            switch request.url.path {
            case "/status/overview":
                let count = attempts.withLock { n -> Int in
                    n += 1
                    return n
                }
                if count == 1 {
                    #expect(auth == "Bearer access-1")
                    return Reply(status: 401)
                }
                #expect(auth == "Bearer access-2")
                return .json(#"{"headline":"All good"}"#)
            case "/overview/press":
                #expect(request.method == "POST")
                #expect(auth == "Bearer access-2")
                return Reply(
                    status: 400, headers: ["content-type": "application/json"],
                    chunks: [Data(#"{"error":"Refused: needs confirmation."}"#.utf8)])
            default:
                return Reply(status: 404)
            }
        })
    let ok = try await api.overviewRequest(
        method: "GET", path: "/status/overview", query: [], body: nil, contentType: nil, timeout: 20, for: target)
    #expect(ok.statusCode == 200)
    #expect(String(decoding: ok.data, as: UTF8.self).contains("All good"))

    let refused = try await api.overviewRequest(
        method: "POST", path: "/overview/press", query: [],
        body: Data(#"{"kind":"choose","control":"x","choice":"y"}"#.utf8), contentType: "application/json",
        timeout: 65, for: target)
    #expect(refused.statusCode == 400)
    #expect(String(decoding: refused.data, as: UTF8.self).contains("needs confirmation"))

    let missing = try await api.overviewRequest(
        method: "GET", path: "/overview/key-unsaved", query: [], body: nil, contentType: nil, timeout: 20, for: target)
    #expect(missing.statusCode == 404)

    await #expect(throws: (any Error).self) {
        _ = try await api.overviewRequest(
            method: "GET", path: "/status/overview", query: [], body: nil, contentType: nil, timeout: 20,
            for: PairingTarget(origin: target.origin, clientID: "different"))
    }
}

@Test func overviewRequestRethrowsNetworkFailureDuring401Refresh() async throws {
    let host = newHost()
    let target = PairingTarget(origin: testURL("https://\(host)"), clientID: "client-1")
    let api = MCPLifeAPI(
        client: client(host: host) { request in
            if request.url.path.hasSuffix("/token") {
                return Reply(failure: .notConnectedToInternet)
            }
            return Reply(status: 401)
        })
    await #expect(throws: (any Error).self) {
        _ = try await api.overviewRequest(
            method: "GET", path: "/status/overview", query: [], body: nil, contentType: nil, timeout: 20, for: target)
    }
}

@Test func messageVaultTransport() async throws {
    let host = newHost()
    let target = PairingTarget(origin: testURL("https://\(host)"), clientID: "client-1")
    let api = client(host: host) { request in
        if request.url.path.hasSuffix("/token") { return tokenReply(access: "access-2") }
        guard request.url.path == "/code-saves" else { return Reply(status: 404) }
        guard request.headers.values.contains("Bearer access-2") else { return Reply(status: 401) }
        if request.method == "GET" { return .json("null") }
        return Reply(status: 413, chunks: [Data("Encrypted saves are full".utf8)])
    }
    #expect(try await api.readCodeSaves(for: target) == nil)
    await #expect(throws: MCPError.failed("Encrypted saves are full")) {
        try await api.changeCodeSaves(.init(vault: "synthetic", save: nil, remove: "test"), for: target)
    }
}

@Test func vaultItemsUseOnlyThePairedOwnerReplaceRouteAndRequireConfirmation() async throws {
    let host = newHost()
    let target = PairingTarget(origin: testURL("https://\(host)"), clientID: "client-1")
    let capturedBody = Mutex<String?>(nil)
    let api = client(host: host) { request in
        guard request.headers.values.contains("Bearer access-1") else { return Reply(status: 404) }
        if request.method == "GET", request.url.path == "/vault/items" { return .json("null") }
        if request.method == "POST", request.url.path == "/vault/items/replace" {
            capturedBody.withLock { $0 = String(bytes: request.body, encoding: .utf8) }
            return .json(#"{"ok":false}"#)
        }
        return Reply(status: 404)
    }
    #expect(try await api.readVaultItems(for: target) == nil)
    let replacement = CodeSaves(
        vault: String(repeating: "a", count: 64),
        records: [.init(id: String(repeating: "b", count: 32), sealed: Data(repeating: 0xfe, count: 32))],
        deleted: [])
    await #expect(throws: MCPError.failed("Couldn’t confirm the change.")) {
        try await api.replaceVaultItems(.init(expected: nil, replacement: replacement), for: target)
    }
    let body = try #require(capturedBody.withLock { $0 })
    #expect(body.contains(#""expected":null"#))
    #expect(!body.contains(#"\/"#))
    await #expect(throws: (any Error).self) {
        try await api.readVaultItems(for: .init(origin: target.origin, clientID: "another-client"))
    }
}
