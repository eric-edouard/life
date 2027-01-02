import Foundation
import Glance
import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeThreadState
import LifeTransport
import LifeWire
import Synchronization
import Testing

@Test func second401AfterGoodRefreshIsUnknownPhoneAndKeepsPairing() async throws {
    let host = newHost()
    let calls = Mutex(0)
    let session = Stub.session(host: host) { request in
        if request.url.path.hasSuffix("/token") {
            return tokenReply(access: "access-2", refresh: "refresh-2")
        }
        calls.withLock { $0 += 1 }
        return Reply(status: 401)
    }
    let initial = credentials(host: host)
    let store = MemoryStore(initial)
    let client = MCPClient(
        session: LifeSession(store: store, oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch }),
        urlSession: session)
    await #expect(throws: MCPError.unknownPhone) {
        _ = try await client.call("read_settings", [String: String]())
    }
    #expect(calls.withLock { $0 } == 2)
    #expect(store.load()?.endpoint == initial.endpoint)
    #expect(store.load()?.tokens.refresh == "refresh-2")
}

@Test func macOverviewThrowsOnRefusedRefreshAndSecond401ThenRecovers() async throws {
    let host = newHost()
    let phase = Mutex(0)
    let session = Stub.session(host: host) { request in
        if request.url.path.hasSuffix("/token") {
            let current = phase.withLock { $0 }
            if current == 0 {
                return .json(#"{"error":"invalid_grant"}"#, status: 400)
            }
            return tokenReply(access: "access-2", refresh: "refresh-2")
        }
        let current = phase.withLock { $0 }
        if current <= 1 { return Reply(status: 401) }
        return .json(#"{"ok":true}"#, status: 200)
    }
    let initial = credentials(host: host)
    let store = MemoryStore(initial)
    let api = MCPLifeAPI(
        client: MCPClient(
            session: LifeSession(store: store, oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch }),
            urlSession: session))
    let target = PairingTarget(origin: initial.endpoint.origin, clientID: initial.endpoint.clientID)

    // Phase 0: 401 + refused refresh -> throws unknownPhone (OverviewSchemeHandler answers 503).
    await #expect(throws: MCPError.unknownPhone) {
        _ = try await api.overviewRequest(
            method: "GET", path: "/overview", query: [], body: nil, contentType: nil, timeout: 10, for: target)
    }
    #expect(store.load()?.endpoint == initial.endpoint)

    // Phase 1: 401 + good refresh + second 401 -> throws unknownPhone (OverviewSchemeHandler answers 503).
    phase.withLock { $0 = 1 }
    await #expect(throws: MCPError.unknownPhone) {
        _ = try await api.overviewRequest(
            method: "GET", path: "/overview", query: [], body: nil, contentType: nil, timeout: 10, for: target)
    }
    #expect(store.load()?.endpoint == initial.endpoint)

    // Phase 2: server answers 200 -> recovers with no tap.
    phase.withLock { $0 = 2 }
    let reply = try await api.overviewRequest(
        method: "GET", path: "/overview", query: [], body: nil, contentType: nil, timeout: 10, for: target)
    #expect(reply.statusCode == 200)
}

@Test func unknownPhoneCountsAsUnreachableForReadsAndConnection() {
    #expect(ReadOutcome.of(.unknownPhone) == .unreachable)
    var read = ReadState<String>()
    read.apply(.failed(.unknownPhone))
    #expect(read.phase == .unreachable)
    #expect(read.isUnreachable)

    var connection = LifeConnection()
    connection.note(ReadState<String>.Event.failed(.unknownPhone), asked: epoch)
    #expect(connection.lost == .unknownPhone)
    #expect(connection.whyNot(hasPath: true) == MCPError.unknownPhone.reason)

    connection.note(
        ReadState<String>.Event.succeeded("ok", epoch.addingTimeInterval(5)), asked: epoch.addingTimeInterval(5))
    #expect(connection.lost == nil)
    #expect(connection.whyNot(hasPath: true) == nil)
}

@Test func actionFailureForUnknownPhoneIsNotFinalAndKeepsSameTap() {
    let failure = ActionFailure(.unknownPhone)
    #expect(failure.retry == .allowed)
    #expect(failure.isSameTap)
    #expect(failure.reason == "Your computer doesn’t know this phone right now.")
    #expect(!failure.reason.contains("keeps trying"))
}

@Test func neverRemindForOutOfReachDoesNotHideUnknownPhoneAlert() {
    let now = epoch
    var reminders = SettingsReminders()
    reminders.putAway(SettingsAlert.outOfReach.id, .never, now: now)
    let alerts = SettingsAlert.inOrder(
        isOutOfReach: true, isOffline: false, isUnknownPhone: true, view: nil, integrations: nil, now: now)
    #expect(alerts == [.unknownPhone])
    #expect(SettingsAlert.unknownPhone.id != SettingsAlert.outOfReach.id)
    #expect(!reminders.isAway(SettingsAlert.unknownPhone.id, now: now))
    #expect(SettingsAlert.unknownPhone.fix.button == "Open Connection")
    #expect(SettingsAlert.unknownPhone.fix.landing == .page(.phone(.connection)))
}

@Test func siriAndAIAccountChangeRefusedWithUnknownPhoneNeverSayMayHaveGone() async throws {
    let host = newHost()
    let session = Stub.session(host: host) { _ in Reply(failure: .userAuthenticationRequired) }
    let store = MemoryStore(credentials(host: host))
    let api = MCPLifeAPI(
        client: MCPClient(
            session: LifeSession(store: store, oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch }),
            urlSession: session))
    await #expect(throws: MCPError.unknownPhone) {
        _ = try await api.changeAIAccount(.turnOnOpenRouter)
    }

    let siri = SiriLife(api: api)
    let line = try await siri.remember("Remember milk", confirm: { _ in })
    #expect(line == MCPError.unknownPhone.reason)
    #expect(!line.contains("may have"))
}

@Test func tokensUnreadableThenReadableDeletesNothing() async throws {
    final class FlakyStore: TokenStore {
        let state: Mutex<(creds: LifeCredentials, readable: Bool, cleared: Bool)>
        init(_ creds: LifeCredentials) { state = Mutex((creds, false, false)) }
        func load() -> LifeCredentials? { state.withLock { $0.readable ? $0.creds : nil } }
        func reload() -> LifeCredentials? { load() }
        func save(_ credentials: LifeCredentials) -> Bool {
            state.withLock { $0.creds = credentials }
            return true
        }
        func clear() { state.withLock { $0.cleared = true } }
    }
    let creds = credentials(host: newHost())
    let store = FlakyStore(creds)
    let session = LifeSession(store: store, now: { epoch })
    await #expect(throws: MCPError.notPaired) { try await session.bearer() }
    #expect(!store.state.withLock { $0.cleared })
    store.state.withLock { $0.readable = true }
    #expect(try await session.bearer() == creds.tokens.access)
}

@Test func revokePromptNamesWhatStaysOnPhone() {
    let own = AppUse.revokePrompt(isThisPhone: true, isPhone: true)
    #expect(own.message == "This phone loses Life right away. What’s on it stays until you tap Forget.")
    let otherPhone = AppUse.revokePrompt(isThisPhone: false, isPhone: true)
    #expect(
        otherPhone.message == "It loses access right away. What’s on it stays: tap Forget on that phone, or erase it.")
}
