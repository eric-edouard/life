import Foundation
import LifeMessaging
import LifeTransport
import LifeWire
import Synchronization
import Testing

@Suite("NetworkReconnect")
internal struct NetworkReconnectTests {
    @Test internal func decodesServerWireFixtures() throws {
        let stepReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            wireText("life/reconnect_messaging_network_step.json")
        )
        guard case .step(let inputStep) = stepReply else {
            Issue.record("Expected step reply")
            return
        }
        #expect(inputStep.type == .userInput)
        #expect(inputStep.loginId == "WA1")
        #expect(inputStep.stepId == "phone-input")
        #expect(inputStep.fallbackFlow == "qr")
        #expect(inputStep.fields.first?.id == "phone")
        #expect(inputStep.fields.first?.isSecret == false)

        let secretReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            """
            {"status":"step","step":{"loginId":"LINE1","stepId":"enter_creds","type":"user_input","fields":[{"id":"email","name":"Email","type":"email"},{"id":"password","name":"Password","type":"password"}]}}
            """
        )
        guard case .step(let secretStep) = secretReply else {
            Issue.record("Expected secret step reply")
            return
        }
        #expect(secretStep.fields.map(\.isSecret) == [false, true])

        let displayReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            wireText("life/reconnect_messaging_network_display.json")
        )
        guard case .step(let displayStep) = displayReply else {
            Issue.record("Expected display step reply")
            return
        }
        #expect(displayStep.type == .displayAndWait)
        #expect(displayStep.display?.type == .code)
        #expect(displayStep.display?.data == "ABCD-EFGH")

        let waitingReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            wireText("life/reconnect_messaging_network_waiting.json")
        )
        #expect(waitingReply == .waiting(loginId: "WA1", stepId: "pair-code"))

        let doneReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            wireText("life/reconnect_messaging_network_done.json")
        )
        #expect(doneReply == .done(network: "whatsapp"))
    }

    @Test internal func decodesCookiesWireFixture() throws {
        let cookiesReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            wireText("life/reconnect_messaging_network_cookies.json")
        )
        guard case .step(let cookiesStep) = cookiesReply else {
            Issue.record("Expected cookies step reply")
            return
        }
        #expect(cookiesStep.type == .cookies)
        #expect(cookiesStep.loginId == "IG1")
        #expect(cookiesStep.cookies?.url.absoluteString == "https://www.instagram.com/accounts/login/")
        #expect(cookiesStep.cookies?.fields.map(\.id) == ["sessionid", "csrftoken"])
        #expect(cookiesStep.cookies?.fields.first?.sources.first?.type == .cookie)
    }

    @Test internal func capturesCookiesStorageRequestsAndExtractedValues() throws {
        let step: NetworkReconnectStep.Cookies = .init(
            url: try #require(URL(string: "https://www.example.com/login")),
            fields: [
                .init(
                    id: "session",
                    required: true,
                    sources: [
                        .init(type: .cookie, name: "sid", cookieDomain: ".example.com"),
                        .init(type: .requestHeader, name: "x-session", requestUrlRegex: "api\\.example\\.com"),
                        .init(type: .requestBody, name: "token", requestUrlRegex: "api\\.example\\.com"),
                    ]
                ),
                .init(
                    id: "csrf",
                    required: false,
                    sources: [.init(type: .localStorage, name: "csrf")]
                ),
            ]
        )

        var found: PhoneSignInCatch = .init()
        #expect(found.answers(for: step) == .waiting)

        // Mixed cookie + requestHeader step only captures URLs matching request sources, never unrelated login POSTs.
        #expect(PhoneSignInCatch.shouldCaptureRequest("https://api.example.com/feed", for: step))
        #expect(!PhoneSignInCatch.shouldCaptureRequest("https://www.example.com/accounts/login/ajax/", for: step))

        found.cookies = [.init(name: "sid", domain: "www.example.com", value: "s1")]
        found.localStorage = ["csrf": "c1"]
        #expect(found.answers(for: step) == .ready(["session": "s1", "csrf": "c1"]))

        found.extracted = ["session": "e1"]
        #expect(found.answers(for: step) == .ready(["session": "e1", "csrf": "c1"]))

        var fromHeader: PhoneSignInCatch = .init()
        fromHeader.requests = [.init(url: "https://api.example.com/feed", headers: ["X-Session": "h1"], body: nil)]
        #expect(fromHeader.answers(for: step) == .ready(["session": "h1"]))

        var fromBody: PhoneSignInCatch = .init()
        fromBody.requests = [.init(url: "https://api.example.com/auth", headers: [:], body: #"{"token":"j1"}"#)]
        #expect(fromBody.answers(for: step) == .ready(["session": "j1"]))

        #expect(PhoneSignInCatch.field("token", inBody: "a=1&token=f1") == "f1")
        #expect(PhoneSignInCatch.matches("https://example.com", "((") == false)
        #expect(PhoneSignInCatch.matches("https://example.com", nil) == true)
    }

    @Test internal func navigationPolicyAllowsOnlyPublicHttpsAndAboutBlank() throws {
        for allowed in ["https://www.instagram.com/accounts/login/", "about:blank", "HTTPS://Example.com"] {
            #expect(PhoneWebNavigationPolicy.isAllowed(try #require(URL(string: allowed))))
        }
        for blocked in [
            "http://example.com", "https://localhost/", "https://app.localhost/", "https://127.0.0.1/",
            "https://[::1]/", "https://0.0.0.0/", "file:///etc/hosts", "life://open", "javascript:alert(1)",
        ] {
            #expect(!PhoneWebNavigationPolicy.isAllowed(try #require(URL(string: blocked))))
        }
        #expect(PhoneWebNavigationPolicy.prefersDesktopContent(for: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"))
        #expect(!PhoneWebNavigationPolicy.prefersDesktopContent(for: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)"))
        #expect(!PhoneWebNavigationPolicy.prefersDesktopContent(for: nil))
    }

    @Test @MainActor internal func drivesCookieFlowToDone() async throws {
        let cookiesReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            wireText("life/reconnect_messaging_network_cookies.json")
        )
        let seen: Mutex<[NetworkReconnectRequest]> = .init([])
        let queue: Mutex<[NetworkReconnectReply]> = .init([
            cookiesReply, .done(network: "instagram"),
        ])
        let store: NetworkReconnectStore = .init(network: "instagram") { request in
            seen.withLock { $0.append(request) }
            return queue.withLock { $0.removeFirst() }
        }
        await store.run(.start("instagram"))
        guard case .step(let step) = store.phase else {
            Issue.record("Expected .step phase for cookies")
            return
        }
        await store.run(.answering(step, of: "instagram", with: ["sessionid": "s1", "csrftoken": "c1"]))
        #expect(store.phase == .done)
        let requests: [NetworkReconnectRequest] = seen.withLock { $0 }
        #expect(requests.count == 2)
        #expect(requests[1].type == "cookies")
        #expect(requests[1].answers == ["sessionid": "s1", "csrftoken": "c1"])
    }

    @Test @MainActor internal func drivesPhoneCodeFlowThroughWaitingToDone() async throws {
        let stepReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            wireText("life/reconnect_messaging_network_step.json")
        )
        let displayReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            wireText("life/reconnect_messaging_network_display.json")
        )
        let waitingReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            wireText("life/reconnect_messaging_network_waiting.json")
        )
        let doneReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            wireText("life/reconnect_messaging_network_done.json")
        )

        let seen: Mutex<[NetworkReconnectRequest]> = .init([])
        let queue: Mutex<[NetworkReconnectReply]> = .init([
            stepReply, displayReply, waitingReply, doneReply,
        ])
        let doneCalls: Mutex<Int> = .init(0)
        let store: NetworkReconnectStore = .init(
            network: "whatsapp",
            onDone: { doneCalls.withLock { $0 += 1 } },
            call: { request in
                seen.withLock { $0.append(request) }
                return queue.withLock { $0.removeFirst() }
            }
        )

        await store.run(.start("whatsapp"))
        guard case .step(let step) = store.phase else {
            Issue.record("Expected .step phase, got \(store.phase)")
            return
        }
        #expect(step.loginId == "WA1")
        #expect(NetworkReconnectWords.alternateFlowLabel(for: "qr") == "Use QR code instead")
        #expect(NetworkReconnectWords.appURL(of: "whatsapp")?.absoluteString == "whatsapp://")

        await store.run(.answering(step, of: "whatsapp", with: ["phone": "+33600000001"]))
        #expect(store.phase == .done)
        #expect(doneCalls.withLock { $0 } == 1)

        let requests: [NetworkReconnectRequest] = seen.withLock { $0 }
        #expect(requests.count == 4)
        #expect(requests[0] == .start("whatsapp"))
        #expect(requests[1].type == "user_input")
        #expect(requests[1].answers == ["phone": "+33600000001"])
        #expect(requests[2].type == "display_and_wait")
        #expect(requests[3].type == "display_and_wait")
    }

    /// An already signed-in network is Life's `done` answer, never a refusal's words (ios-state audit #3).
    @Test @MainActor internal func alreadySignedInIsLifesDoneAnswer() async {
        let doneCalls: Mutex<Int> = .init(0)
        let store: NetworkReconnectStore = .init(
            network: "whatsapp",
            onDone: { doneCalls.withLock { $0 += 1 } },
            call: { _ in .done(network: "whatsapp") }
        )
        await store.run(.start("whatsapp"))
        #expect(store.phase == .done)
        #expect(doneCalls.withLock { $0 } == 1)
    }

    @Test @MainActor internal func surfacesRefusalWordsWithoutNotDonePrefix() async {
        let store: NetworkReconnectStore = .init(network: "instagram") { _ in
            throw MCPError.refused("Not done: Instagram signs in through a browser on your computer.")
        }
        await store.run(.start("instagram"))
        #expect(store.phase == .failed("Instagram signs in through a browser on your computer."))
    }

    @Test @MainActor internal func retriesOnceOnStreamDropWhileWaiting() async throws {
        let displayReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            wireText("life/reconnect_messaging_network_display.json")
        )
        let doneReply: NetworkReconnectReply = try NetworkReconnectReply.parsed(
            wireText("life/reconnect_messaging_network_done.json")
        )
        let attempt: Mutex<Int> = .init(0)
        let store: NetworkReconnectStore = .init(network: "whatsapp") { _ in
            let count: Int = attempt.withLock { value -> Int in
                value += 1
                return value
            }
            switch count {
            case 1: return displayReply
            case 2: throw MCPError.streamDropped
            default: return doneReply
            }
        }
        await store.run(.start("whatsapp", flow: "qr"))
        #expect(store.phase == .done)
        #expect(attempt.withLock { $0 } == 3)
    }
}
