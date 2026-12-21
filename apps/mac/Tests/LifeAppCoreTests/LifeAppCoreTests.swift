import Foundation
import JavaScriptCore
import LifeAppWire
import os
import Testing

@testable import LifeAppCore

/// A sign-in step as the gateway sends it.
private func step(_ json: String) throws -> SignInStep {
    guard case .step(let step) = try SignInReply.parsed(Data(#"{"status":"step","step":\#(json)}"#.utf8)) else {
        throw NetworkSignInError.unreachable
    }
    return step
}

private let qr =
    #"{"loginId":"L1","stepId":"qr","type":"display_and_wait","instructions":"Scan it.","display":{"type":"qr","data":"x"}}"#
private let form = #"{"loginId":"L1","stepId":"code","type":"user_input","fields":[{"id":"code","name":"Code"}]}"#

/// A cookies step: `session` from a cookie, a request header or a request body; `csrf` optional, from local storage.
private let cookies = #"""
    {"loginId":"C1","stepId":"c1","type":"cookies","cookies":{"url":"https://www.example.com/login","fields":[
      {"id":"session","required":true,"sources":[
        {"type":"cookie","name":"sid","cookieDomain":"example.com"},
        {"type":"request_header","name":"x-session","requestUrlRegex":"^https://api\\.example\\.com/"},
        {"type":"request_body","name":"token","requestUrlRegex":"^https://api\\.example\\.com/"}]},
      {"id":"csrf","required":false,"sources":[{"type":"local_storage","name":"csrf"}]}]}}
    """#

// MARK: - What a web sign-in catches

@Suite struct SignInCatchTests {
    let fields: SignInStep.Cookies

    init() throws {
        fields = try #require(try step(cookies).cookies)
    }

    @Test(arguments: [
        ("www.example.com", "www.example.com", true),
        (".example.com", "example.com", true),
        ("example.com", ".www.example.com", true),
        ("www.example.com", "example.com", true),
        ("badexample.com", "example.com", false),
        ("example.org", "example.com", false),
    ])
    func aCookieDomainMatchesWithOrWithoutItsDotAndAcrossSubdomains(have: String, want: String, matches: Bool) {
        #expect(SignInCatch.isDomain(have, in: want) == matches)
        #expect(SignInCatch.isDomain(have, in: nil))
    }

    @Test func aCookieOnItsDomainAnswersAndTheOptionalFieldMayBeMissing() {
        var found = SignInCatch()
        found.cookies = [
            .init(name: "sid", domain: "evil.com", value: "no"),
            .init(name: "sid", domain: ".example.com", value: "s1"),
        ]
        #expect(found.answers(for: fields) == ["session": "s1"])
        found.localStorage = ["csrf": "c1"]
        #expect(found.answers(for: fields) == ["session": "s1", "csrf": "c1"])
    }

    @Test func aRequiredFieldMissingAnswersNothing() {
        var found = SignInCatch()
        found.localStorage = ["csrf": "c1"]
        found.requests = [.init(url: "https://other.example.com/x", headers: ["x-session": "no"], body: nil)]
        #expect(found.answers(for: fields) == nil)
    }

    @Test func aRequestHeaderMatchesWhateverItsCase() {
        var found = SignInCatch()
        found.requests = [.init(url: "https://api.example.com/feed", headers: ["X-Session": "h1"], body: nil)]
        #expect(found.answers(for: fields) == ["session": "h1"])
    }

    @Test func aRequestBodyAnswersAsJSONOrAsAForm() {
        var found = SignInCatch()
        found.requests = [.init(url: "https://api.example.com/a", headers: [:], body: #"{"token":"j1"}"#)]
        #expect(found.answers(for: fields) == ["session": "j1"])
        found.requests = [.init(url: "https://api.example.com/a", headers: [:], body: "a=1&token=f1")]
        #expect(found.answers(for: fields) == ["session": "f1"])
        #expect(SignInCatch.field("token", inBody: "a=1") == nil)
    }

    @Test func whatThePageExtractsWins() {
        var found = SignInCatch()
        found.cookies = [.init(name: "sid", domain: "example.com", value: "s1")]
        found.extracted = ["session": "e1"]
        #expect(found.answers(for: fields) == ["session": "e1"])
    }

    @Test func aBadPatternMatchesNothingAndNoPatternMatchesAll() {
        #expect(!SignInCatch.matches("https://example.com", "(("))
        #expect(SignInCatch.matches("https://example.com", nil))
    }
}

// MARK: - Where a web sign-in may go

@Test(arguments: ["https://www.example.com/login", "about:blank", "HTTPS://Example.com"])
func aPublicHttpsPageIsAllowed(url: String) throws {
    #expect(WebNavigationPolicy.isAllowed(try #require(URL(string: url))))
}

@Test(arguments: [
    "http://example.com", "https://localhost/", "https://localhost./", "https://app.localhost/", "https://127.0.0.2/",
    "https://[::1]/", "https://0.0.0.0/", "file:///etc/hosts", "life://open", "javascript:alert(1)",
])
func aLocalPlainOrCustomPageIsRefused(url: String) throws {
    #expect(!WebNavigationPolicy.isAllowed(try #require(URL(string: url))))
}

/// Regression case: `instagram-passkey-infinite-loading` — deleting `PublicKeyCredential` makes
/// `'PublicKeyCredential' in window` false, and `publicKey` calls on `navigator.credentials` reject immediately with
/// `NotSupportedError` while non-passkey credential calls still pass through.
@Test func noPasskeysHidesPublicKeyCredentialAndRejectsWebAuthn() throws {
    let ctx = try #require(JSContext())
    ctx.evaluateScript(
        """
        var window = this;
        function DOMException(message, name) { this.message = message; this.name = name; }
        window.PublicKeyCredential = function PublicKeyCredential() {};
        function CredentialsContainer() {}
        CredentialsContainer.prototype.get = function (opts) { return Promise.resolve('orig-get:' + Boolean(opts && opts.password)); };
        CredentialsContainer.prototype.create = function (opts) { return Promise.resolve('orig-create:' + Boolean(opts && opts.password)); };
        var navigator = { credentials: new CredentialsContainer() };
        """)
    ctx.evaluateScript(WebNavigationPolicy.noPasskeys)
    #expect(ctx.evaluateScript("'PublicKeyCredential' in window").toBool() == false)
    #expect(ctx.evaluateScript("typeof window.PublicKeyCredential").toString() == "undefined")

    var results: [String: String] = [:]
    let record: @convention(block) (String, String) -> Void = { key, value in results[key] = value }
    ctx.setObject(record, forKeyedSubscript: "_record" as NSString)
    ctx.evaluateScript(
        """
        navigator.credentials.get({ publicKey: { challenge: [] } })
          .then(() => _record('getPK', 'resolved'), (e) => _record('getPK', e.name));
        navigator.credentials.create({ publicKey: { challenge: [] } })
          .then(() => _record('createPK', 'resolved'), (e) => _record('createPK', e.name));
        CredentialsContainer.prototype.get.call(navigator.credentials, { publicKey: { challenge: [] } })
          .then(() => _record('protoGetPK', 'resolved'), (e) => _record('protoGetPK', e.name));
        navigator.credentials.get({ password: true })
          .then((v) => _record('getPassword', v), (e) => _record('getPassword', 'err:' + e.name));
        navigator.credentials.create({ password: true })
          .then((v) => _record('createPassword', v), (e) => _record('createPassword', 'err:' + e.name));
        """)
    #expect(results["getPK"] == "NotSupportedError")
    #expect(results["createPK"] == "NotSupportedError")
    #expect(results["protoGetPK"] == "NotSupportedError")
    #expect(results["getPassword"] == "orig-get:true")
    #expect(results["createPassword"] == "orig-create:true")
}

// MARK: - The sign-in's steps

/// Answers a sign-in's requests in turn from a script, and keeps what it was asked.
private actor Gateway {
    var replies: [Result<SignInReply, NetworkSignInError>]
    var asked: [SignInRequest] = []

    init(_ replies: [Result<SignInReply, NetworkSignInError>]) { self.replies = replies }

    func answer(_ request: SignInRequest) throws -> SignInReply {
        asked.append(request)
        return try replies.removeFirst().get()
    }
}

@MainActor @Suite struct NetworkSignInTests {
    private func signIn(_ replies: [Result<SignInReply, NetworkSignInError>]) async -> (
        NetworkSignIn.Phase, [SignInRequest]
    ) {
        let gateway = Gateway(replies)
        let flow = NetworkSignIn(network: "telegram") { try await gateway.answer($0) }
        await flow.run(.start("telegram"))
        return (flow.phase, await gateway.asked)
    }

    @Test func aStepWaitsForHisAnswer() async throws {
        let (phase, asked) = await signIn([.success(.step(try step(form)))])
        #expect(phase == .step(try step(form)))
        #expect(asked == [.start("telegram")])
    }

    @Test func aCodeShownIsAskedAgainUntilItIsDone() async throws {
        let shown = try step(qr)
        let (phase, asked) = await signIn([.success(.step(shown)), .success(.waiting), .success(.done)])
        #expect(phase == .done)
        #expect(asked.dropFirst().allSatisfy { $0 == .answering(shown, of: "telegram", with: nil) } && asked.count == 3)
    }

    @Test func aStepThisBuildDoesNotKnowAsksForAnUpdate() async throws {
        let newer = #"{"loginId":"L1","stepId":"s","type":"a_step_to_come"}"#
        let (phase, _) = await signIn([.success(.step(try step(newer)))])
        #expect(phase == .failed("This sign-in step needs a newer Life app. Update Life, then try again."))
    }

    @Test func waitingWithNothingShownIsUnreadable() async {
        let (phase, _) = await signIn([.success(.waiting)])
        #expect(phase == .failed("Life's sign-in response couldn't be read."))
    }

    @Test(arguments: [
        (
            NetworkSignInError.refused("Not done: That code is wrong."),
            NetworkSignIn.Phase.failed("That code is wrong.")
        ),
        (.refused("That code is wrong."), .failed("That code is wrong.")),
        (.unreachable, .failed("Life isn't answering on this Mac right now.")),
    ])
    func aRefusalEndsInItsOwnWords(error: NetworkSignInError, ends: NetworkSignIn.Phase) async {
        let (phase, _) = await signIn([.failure(error)])
        #expect(phase == ends)
    }

    @Test func aFirstSignInSaysItDownloadsTheMessagingServerUntilLifeAnswers() async throws {
        let gateway = Gateway([.success(.step(try step(form)))])
        let flow = NetworkSignIn(network: "whatsapp", isDownloadingServer: true) { try await gateway.answer($0) }
        #expect(
            flow.startingNote
                == "First, Life installs Python and a private messaging server on this Mac. Then it requests sign-in. This can take several minutes."
        )
        await flow.run(.start("whatsapp"))
        #expect(flow.startingNote == nil)
        #expect(NetworkSignIn(network: "whatsapp") { _ in .done }.startingNote == nil)
    }

    @Test func aCodeToScanSaysWhereOnThePhoneAndAnythingElseSaysItsOwnWords() throws {
        let code =
            #"{"loginId":"L1","stepId":"pin","type":"display_and_wait","instructions":"Type it.","display":{"type":"code","data":"12"}}"#
        func said(_ network: String, _ json: String) throws -> String? {
            NetworkSignIn(network: network) { _ in .done }.waitingInstructions(for: try step(json))
        }
        #expect(try said("whatsapp", qr)?.hasPrefix("Open WhatsApp") == true)
        #expect(try said("telegram", qr)?.hasPrefix("Open Telegram") == true)
        #expect(try said("signal", qr) == "Scan it.")
        #expect(try said("whatsapp", code) == "Type it.")
    }

    @Test func liveStagesUpdateAndCancelStopsActiveWorkBeforeRetry() async throws {
        let firstCancelled = OSAllocatedUnfairLock(initialState: false)
        let attemptCount = OSAllocatedUnfairLock(initialState: 0)
        let (firstStarted, markStarted) = AsyncStream<Void>.makeStream()
        let flow = NetworkSignIn(
            network: "whatsapp",
            isDownloadingServer: true,
            streamingCall: { _, onStage in
                let attempt = attemptCount.withLock { count -> Int in
                    count += 1
                    return count
                }
                if attempt == 1 {
                    onStage("installing_server")
                    markStarted.yield()
                    markStarted.finish()
                    do {
                        try await Task.sleep(for: .seconds(30))
                    } catch {
                        firstCancelled.withLock { $0 = true }
                        throw CancellationError()
                    }
                    return .done
                }
                onStage("starting_login")
                return .done
            }
        )
        flow.start()
        for await _ in firstStarted { break }
        for _ in 0..<20 where flow.stageProgress == nil {
            try? await Task.sleep(for: .milliseconds(5))
        }
        #expect(flow.stageProgress?.label == "Downloading private messaging server…")
        #expect(flow.stageProgress?.completed == 2)

        flow.cancel()
        #expect(flow.phase == .cancelled)
        #expect(flow.stageProgress == nil)
        for _ in 0..<50 where !firstCancelled.withLock({ $0 }) {
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(firstCancelled.withLock { $0 })

        flow.start()
        for _ in 0..<50 where flow.phase != .done {
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(flow.phase == .done)
        #expect(attemptCount.withLock { $0 } == 2)
    }
}

// MARK: - Setup's rules

@Test func theStepShownIsTheOneReachedOrTheNextStillUnanswered() throws {
    let firstRun = SetupStep.firstRun(try setupCatalog())
    let afterFDA = firstRun.filter { $0 != .fullDiskAccess }
    // Required Full Disk Access cannot be bypassed while still unanswered in `live`.
    #expect(SetupStep.shown(reached: .ai, firstRun: firstRun, explicit: .ai, live: firstRun) == .fullDiskAccess)
    #expect(SetupStep.shown(reached: .address, firstRun: firstRun, live: firstRun) == .fullDiskAccess)
    #expect(SetupStep.shown(reached: .computer, firstRun: firstRun, live: firstRun) == .computer)
    // Once Full Disk Access is granted, navigation follows reached or next unanswered step.
    #expect(SetupStep.shown(reached: .ai, firstRun: firstRun, live: afterFDA) == .ai)
    #expect(SetupStep.shown(reached: .ai, firstRun: firstRun, live: afterFDA.filter { $0 != .ai }) == .pair)
    #expect(SetupStep.shown(reached: .backup, firstRun: firstRun, live: [.computer, .sources]) == .computer)
    #expect(SetupStep.shown(reached: .you, firstRun: firstRun, live: []) == .pair)
    // An obsolete saved step outside `firstRun` (such as `.address` or `.power`) falls back cleanly.
    #expect(SetupStep.shown(reached: .address, firstRun: firstRun, live: afterFDA) == .computer)
    #expect(SetupStep.shown(reached: .power, firstRun: firstRun, live: [.pair, .backup]) == .pair)
    // The catalog decides which steps a link opens: setup's first two never do.
    #expect(SetupStep.opened("pair", try setupCatalog()) == .pair)
    #expect(SetupStep.opened("address", try setupCatalog()) == .address)
    #expect(SetupStep.opened("computer", try setupCatalog()) == nil)
    #expect(SetupStep.opened(nil, try setupCatalog()) == nil)
}

@Test func movingStaysWithinTheLiveSteps() {
    let live: [SetupStep] = [.computer, .langs, .far]
    #expect(SetupStep.moved(from: .langs, by: 1, live: live) == .far)
    #expect(SetupStep.moved(from: .langs, by: -5, live: live) == .computer)
    #expect(SetupStep.moved(from: .far, by: 1, live: live) == .far)
    #expect(SetupStep.moved(from: .ai, by: 1, live: live) == nil)
}

@Test func theLanguageModeIsTheWordVoiceTakes() throws {
    // Setup decodes these server mode names.
    #expect([LanguageMode.local, .hybrid, .mai].map(\.rawValue) == ["local", "hybrid", "mai"])
    // setup-language-mode-server-authority: setup decodes the server's answer instead of computing it.
    for mode in [LanguageMode.local, .hybrid, .mai] {
        #expect(try JSONDecoder().decode(LanguageMode.self, from: Data("\"\(mode.rawValue)\"".utf8)) == mode)
    }
    for legacy in ["speech", "scribe"] {
        #expect(throws: (any Error).self) {
            try JSONDecoder().decode(LanguageMode.self, from: Data("\"\(legacy)\"".utf8))
        }
    }
}

// MARK: - The pills' wrapping

@Test func pillsFillARowThenWrap() {
    let spacing: CGFloat = 8
    func laid(_ widths: [CGFloat], _ width: CGFloat) -> ([CGPoint], CGSize) {
        let laid = WrapLayout.origins(of: widths.map { CGSize(width: $0, height: 10) }, width: width, spacing: spacing)
        return (laid.origins, laid.size)
    }
    #expect(laid([], 100) == ([], CGSize(width: 0, height: 0)))
    #expect(laid([30, 40], 100) == ([CGPoint(x: 0, y: 0), CGPoint(x: 38, y: 0)], CGSize(width: 78, height: 10)))
    #expect(laid([60, 50], 100) == ([CGPoint(x: 0, y: 0), CGPoint(x: 0, y: 18)], CGSize(width: 60, height: 28)))
    // An item wider than the row keeps a row of its own; the size never claims more than the width.
    #expect(laid([150, 20], 100) == ([CGPoint(x: 0, y: 0), CGPoint(x: 0, y: 18)], CGSize(width: 100, height: 28)))
    #expect(laid([60, 50, 70], .infinity).0.map(\.x) == [0, 68, 126])
}

@Test("setup-explicit-known-step: configured and outside-only steps reopen exactly where requested")
func setupExplicitKnownStep() throws {
    // setup-explicit-known-step: done, broken, and outside-only steps can be reopened explicitly.
    let firstRun = SetupStep.firstRun(try setupCatalog())
    for target in [SetupStep.ai, .backup, .address, .power, .agents, .unlock] {
        let live = SetupStep.live(firstRun: firstRun, explicit: target, isKnown: { _ in true })
        #expect(live == [target])
        #expect(SetupStep.shown(reached: target, firstRun: firstRun, explicit: target, live: live) == target)
    }
    #expect(SetupStep.live(firstRun: firstRun, explicit: nil, isKnown: { _ in true }).isEmpty)
    #expect(SetupStep.live(firstRun: firstRun, explicit: .ai, isKnown: { _ in false }) == firstRun)
}

@Test("imessage-automation-check-wire") func messagesAutomationDecodesStatusAndCheck() throws {
    func data(_ text: String) -> Data { Data(text.utf8) }
    #expect(
        try AutomationCheck.read(
            data(#"{"acts":["reply"],"isStale":false,"accessibility":"done","automation":"done"}"#))
            == .proven(["reply"], isStale: false))
    #expect(
        try AutomationCheck.read(data(#"{"acts":[],"isStale":false,"accessibility":"done","automation":"refused"}"#))
            == .permissions(accessibility: "done", automation: "refused"))
    #expect(try AutomationCheck.outcome(data(#"{"accessibility":"asked"}"#)) == .askedAccessibility)
    #expect(try AutomationCheck.outcome(data(#"{"automation":"asked"}"#)) == .askedAutomation)
    guard
        case .checked(let acts) = try AutomationCheck.outcome(
            data(#"{"proof":[{"act":"reply"},{"act":"edit","why":"not ready"}]}"#))
    else { Issue.record("No proof"); return }
    #expect(acts.count == 2 && acts[1].why == "not ready")
}

@Test("imessage-automation-status-words") func permissionStatusWordsMatchTheSetupCopy() {
    #expect(AutomationCheck.statusName("done") == "On")
    #expect(AutomationCheck.statusName("missing") == "Not set")
    #expect(AutomationCheck.statusName("refused") == "Off")
}

/// The Mac's copies of two server rules, read from the server's source: a drift fails here, not in his setup.
@MainActor @Test("mac-mirrors-server-rules: the pairing code's lifetime and the phone pattern are the server's")
internal func macMirrorsTheServersPairingAndPhoneRules() throws {
    let server: URL = .init(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../server/src/host")
        .standardized
    let oauth: String = try .init(contentsOf: server.appending(path: "http/oauth.ts"), encoding: .utf8)
    let match: Regex<(Substring, Substring)>.Match = try #require(
        oauth.firstMatch(of: /const PAIRING_MS = (\d+) \* MIN;/))
    let minutes: Int = try #require(Int(match.1))
    #expect(Setup.pairingCodeLifetime == .seconds(minutes * 60))
    let initFile: String = try .init(contentsOf: server.appending(path: "setup/init.ts"), encoding: .utf8)
    #expect(initFile.contains("const E164_PHONE = /\(PhoneNumber.e164)/;"))
    #expect(!PhoneNumber.isInvalid("+33 6 12 34 56 78") && PhoneNumber.isInvalid("0612"))
}
