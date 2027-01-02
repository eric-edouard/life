import Foundation
import JavaScriptCore
import LifeWire
import Testing

/// The one bridge sign-in the Mac and the phone share: what a web sign-in catches, where it may go, what it runs.
@Suite("BridgeSignIn")
internal struct BridgeSignInTests {
    @Test internal func capturesCookiesStorageRequestsAndExtractedValues() throws {
        let step: BridgeSignInStep.Cookies = .init(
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

        var found: BridgeSignInCatch = .init()
        #expect(found.answers(for: step) == .waiting)

        // Mixed cookie + requestHeader step only captures URLs matching request sources, never unrelated login POSTs.
        #expect(BridgeSignInCatch.shouldCaptureRequest("https://api.example.com/feed", for: step))
        #expect(!BridgeSignInCatch.shouldCaptureRequest("https://www.example.com/accounts/login/ajax/", for: step))

        found.cookies = [.init(name: "sid", domain: "www.example.com", value: "s1")]
        found.localStorage = ["csrf": "c1"]
        #expect(found.answers(for: step) == .ready(["session": "s1", "csrf": "c1"]))

        found.extracted = ["session": "e1"]
        #expect(found.answers(for: step) == .ready(["session": "e1", "csrf": "c1"]))

        var fromHeader: BridgeSignInCatch = .init()
        fromHeader.requests = [.init(url: "https://api.example.com/feed", headers: ["X-Session": "h1"], body: nil)]
        #expect(fromHeader.answers(for: step) == .ready(["session": "h1"]))

        var fromBody: BridgeSignInCatch = .init()
        fromBody.requests = [.init(url: "https://api.example.com/auth", headers: [:], body: #"{"token":"j1"}"#)]
        #expect(fromBody.answers(for: step) == .ready(["session": "j1"]))

        #expect(BridgeSignInCatch.field("token", inBody: "a=1&token=f1") == "f1")
        #expect(BridgeSignInCatch.field("token", inBody: "a=1") == nil)
        #expect(BridgeSignInCatch.matches("https://example.com", "((") == false)
        #expect(BridgeSignInCatch.matches("https://example.com", nil) == true)
    }

    @Test internal func navigationPolicyAllowsOnlyPublicHttpsAndAboutBlank() throws {
        for allowed in ["https://www.instagram.com/accounts/login/", "about:blank", "HTTPS://Example.com"] {
            #expect(BridgeSignInPage.isAllowed(try #require(URL(string: allowed))))
        }
        for blocked in [
            "http://example.com", "https://localhost/", "https://localhost./", "https://app.localhost/",
            "https://127.0.0.1/", "https://127.0.0.2/", "https://[::1]/", "https://0.0.0.0/",
            "file:///etc/hosts", "life://open", "javascript:alert(1)",
        ] {
            #expect(!BridgeSignInPage.isAllowed(try #require(URL(string: blocked))))
        }
        #expect(BridgeSignInPage.prefersDesktopContent(for: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"))
        #expect(!BridgeSignInPage.prefersDesktopContent(for: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)"))
        #expect(!BridgeSignInPage.prefersDesktopContent(for: nil))
    }

    /// Regression case (#4688): caught `signIn` messages are accepted only from the main frame on an allowed `https:`
    /// page matching the web view's current host, never from subframes or mismatched origins.
    @Test internal func caughtMessageRequiresMainFrameAndMatchingHttpsHost() throws {
        let main = try #require(URL(string: "https://www.instagram.com/accounts/login/"))
        let sameHost = try #require(URL(string: "https://WWW.INSTAGRAM.COM/direct/inbox/"))
        let otherHost = try #require(URL(string: "https://evil.example/frame"))
        let blank = try #require(URL(string: "about:blank"))
        let localhost = try #require(URL(string: "https://localhost/login"))

        #expect(BridgeSignInPage.acceptsCaughtMessage(isMainFrame: true, frameURL: main, pageURL: sameHost))
        #expect(BridgeSignInPage.acceptsCaughtMessage(isMainFrame: true, frameURL: main, pageURL: nil))
        #expect(!BridgeSignInPage.acceptsCaughtMessage(isMainFrame: false, frameURL: main, pageURL: sameHost))
        #expect(!BridgeSignInPage.acceptsCaughtMessage(isMainFrame: true, frameURL: otherHost, pageURL: main))
        #expect(!BridgeSignInPage.acceptsCaughtMessage(isMainFrame: true, frameURL: blank, pageURL: main))
        #expect(!BridgeSignInPage.acceptsCaughtMessage(isMainFrame: true, frameURL: localhost, pageURL: localhost))
        #expect(!BridgeSignInPage.acceptsCaughtMessage(isMainFrame: true, frameURL: nil, pageURL: main))
    }

    @Test(arguments: [
        ("www.example.com", "www.example.com", true),
        (".example.com", "example.com", true),
        ("example.com", ".www.example.com", true),
        ("www.example.com", "example.com", true),
        ("badexample.com", "example.com", false),
        ("example.org", "example.com", false),
    ])
    internal func aCookieDomainMatchesWithOrWithoutItsDotAndAcrossSubdomains(
        have: String, want: String, matches: Bool
    ) {
        #expect(BridgeSignInCatch.isDomain(have, in: want) == matches)
        #expect(BridgeSignInCatch.isDomain(have, in: nil))
    }

    @Test internal func anotherSitesCookieOrRequestIsNeverTheAnswer() throws {
        let step: BridgeSignInStep.Cookies = .init(
            url: try #require(URL(string: "https://www.example.com/login")),
            fields: [
                .init(
                    id: "session",
                    required: true,
                    sources: [
                        .init(type: .cookie, name: "sid", cookieDomain: "example.com"),
                        .init(
                            type: .requestHeader, name: "x-session", requestUrlRegex: "^https://api\\.example\\.com/"),
                    ]
                )
            ]
        )
        var found: BridgeSignInCatch = .init()
        found.cookies = [.init(name: "sid", domain: "evil.com", value: "no")]
        found.requests = [.init(url: "https://other.example.com/x", headers: ["x-session": "no"], body: nil)]
        #expect(found.answers(for: step) == .waiting)
        found.cookies.append(.init(name: "sid", domain: ".example.com", value: "s1"))
        #expect(found.answers(for: step) == .ready(["session": "s1"]))
    }

    /// Regression case: `mac-sign-in-drift` — the Mac's own copy sent an empty cookie as the session.
    @Test internal func emptyCapturedValuesStayWaitingAndFallThrough() throws {
        let step: BridgeSignInStep.Cookies = .init(
            url: try #require(URL(string: "https://www.example.com/login")),
            fields: [
                .init(
                    id: "session",
                    required: true,
                    sources: [
                        .init(type: .cookie, name: "sid", cookieDomain: ".example.com"),
                        .init(type: .localStorage, name: "sid"),
                        .init(type: .requestHeader, name: "x-session", requestUrlRegex: "api\\.example\\.com"),
                        .init(type: .requestBody, name: "token", requestUrlRegex: "api\\.example\\.com"),
                        .init(type: .special, name: "special_sid"),
                    ]
                ),
                .init(
                    id: "csrf",
                    required: false,
                    sources: [.init(type: .localStorage, name: "csrf")]
                ),
            ]
        )

        #expect(BridgeSignInCatch.field("token", inBody: "a=1&token=") == nil)
        #expect(BridgeSignInCatch.field("token", inBody: #"{"token":""}"#) == nil)
        #expect(BridgeSignInCatch.field("token", inBody: #"{"token":null}"#) == nil)

        var blanks: BridgeSignInCatch = .init()
        blanks.cookies = [.init(name: "sid", domain: "www.example.com", value: "")]
        blanks.localStorage = ["sid": "", "csrf": ""]
        blanks.requests = [
            .init(url: "https://api.example.com/feed", headers: ["X-Session": ""], body: "token="),
            .init(url: "https://api.example.com/auth", headers: [:], body: #"{"token":""}"#),
        ]
        blanks.extracted = ["session": "", "special_sid": ""]
        #expect(blanks.answers(for: step) == .waiting)

        // A real value in a fallback source still resolves, and blank optional fields are omitted.
        blanks.requests.append(.init(url: "https://api.example.com/auth", headers: [:], body: "token=real"))
        #expect(blanks.answers(for: step) == .ready(["session": "real"]))
    }

    /// Regression case: `mac-sign-in-drift` — the Mac's own copy dropped a `URLSearchParams` body.
    @Test internal func requestHookStringifiesURLSearchParamsBodies() throws {
        let context: JSContext = try #require(JSContext())
        var jsError: String?
        context.exceptionHandler = { _, exception in jsError = exception?.toString() }
        let setup: String = """
            const posted = [];
            class URLSearchParams {
              constructor(entries) { this._entries = entries; }
              toString() { return this._entries.map(([k, v]) => `${k}=${v}`).join('&'); }
            }
            class URL { constructor(u) { this.href = String(u); } }
            class Headers {}
            class Request {}
            const location = { href: 'https://www.example.com/login' };
            const window = {
              webkit: { messageHandlers: { signIn: { postMessage: (m) => posted.push(m) } } },
              fetch: () => Promise.resolve(),
            };
            function XMLHttpRequest() {}
            XMLHttpRequest.prototype.open = function () {};
            XMLHttpRequest.prototype.setRequestHeader = function () {};
            XMLHttpRequest.prototype.send = function () {};
            """
        _ = context.evaluateScript(setup)
        _ = context.evaluateScript(BridgeSignInPage.requestHook)
        _ = context.evaluateScript(
            """
            window.fetch('https://api.example.com/auth', {
              method: 'POST',
              body: new URLSearchParams([['token', 'u1'], ['a', '1']]),
            });
            const xhr = new XMLHttpRequest();
            xhr.open('POST', 'https://api.example.com/xhr');
            xhr.send(new URLSearchParams([['token', 'u2']]));
            window.fetch('https://api.example.com/raw', { method: 'POST', body: 'token=s1' });
            window.fetch('https://api.example.com/bin', { method: 'POST', body: { raw: 1 } });
            """
        )
        #expect(jsError == nil)
        let bodies: [Any] = try #require(context.evaluateScript("posted.map(m => m.body)")?.toArray())
        #expect(bodies.count == 4)
        #expect(bodies[0] as? String == "token=u1&a=1")
        #expect(bodies[1] as? String == "token=u2")
        #expect(bodies[2] as? String == "token=s1")
        #expect(bodies[3] is NSNull)
    }

    /// Regression case: `instagram-passkey-infinite-loading` — deleting `PublicKeyCredential` makes
    /// `'PublicKeyCredential' in window` false, and `publicKey` calls on `navigator.credentials` reject immediately with
    /// `NotSupportedError` while non-passkey credential calls still pass through.
    @Test internal func noPasskeysHidesPublicKeyCredentialAndRejectsWebAuthn() throws {
        let ctx: JSContext = try #require(JSContext())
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
        ctx.evaluateScript(BridgeSignInPage.noPasskeys)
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
            navigator.credentials.get({ publicKey: { challenge: [] }, mediation: 'conditional' })
              .then((v) => _record('getConditional', v === null ? 'null' : String(v)), (e) => _record('getConditional', 'err:' + e.name));
            navigator.credentials.get({ publicKey: { challenge: [] }, mediation: 'silent' })
              .then((v) => _record('getSilent', v === null ? 'null' : String(v)), (e) => _record('getSilent', 'err:' + e.name));
            navigator.credentials.get({ password: true })
              .then((v) => _record('getPassword', v), (e) => _record('getPassword', 'err:' + e.name));
            navigator.credentials.create({ password: true })
              .then((v) => _record('createPassword', v), (e) => _record('createPassword', 'err:' + e.name));
            """)
        #expect(results["getPK"] == "NotSupportedError")
        #expect(results["createPK"] == "NotSupportedError")
        #expect(results["protoGetPK"] == "NotSupportedError")
        #expect(results["getConditional"] == "null")
        #expect(results["getSilent"] == "null")
        #expect(results["getPassword"] == "orig-get:true")
        #expect(results["createPassword"] == "orig-create:true")
    }
}

@Suite("BridgeSignInMachine")
internal struct BridgeSignInMachineTests {
    @Test internal func machineTransitionsAndCleanRefusal() throws {
        #expect(BridgeSignInMachine.cleanRefusal("Not done: Wrong code.") == "Wrong code.")
        #expect(BridgeSignInMachine.cleanRefusal("Wrong code.") == "Wrong code.")

        let displayStep: BridgeSignInStep = try JSONDecoder().decode(
            BridgeSignInStep.self,
            from: Data(#"{"loginId":"L1","stepId":"qr","type":"display_and_wait"}"#.utf8)
        )
        let appKeysStep: BridgeSignInStep = try JSONDecoder().decode(
            BridgeSignInStep.self,
            from: Data(#"{"loginId":"L1","stepId":"k","type":"app_keys"}"#.utf8)
        )
        let macConfig: BridgeSignInMachine.Config = .init(
            network: "whatsapp", unsupportedSteps: [.unknown], needsUpdate: "update", unreadable: "unreadable"
        )
        let phoneConfig: BridgeSignInMachine.Config = .init(
            network: "whatsapp", unsupportedSteps: [.appKeys, .unknown], needsUpdate: "update",
            unreadable: "unreadable"
        )
        #expect(
            BridgeSignInMachine.advance(reply: .step(displayStep), currentPhase: .starting, config: macConfig)
                == .startWaiting(displayStep)
        )
        #expect(
            BridgeSignInMachine.advance(reply: .waiting, currentPhase: .waiting(displayStep), config: macConfig)
                == .continueWaiting(displayStep)
        )
        #expect(
            BridgeSignInMachine.advance(reply: .waiting, currentPhase: .starting, config: macConfig)
                == .rest(.failed("unreadable"))
        )
        #expect(
            BridgeSignInMachine.advance(reply: .step(appKeysStep), currentPhase: .starting, config: phoneConfig)
                == .rest(.needsUpdate("update"))
        )

        let emptyAnswers: Data = try JSONEncoder().encode(
            BridgeSignInRequest.answering(displayStep, of: "whatsapp", with: [:])
        )
        let json = try #require(String(bytes: emptyAnswers, encoding: .utf8))
        #expect(!json.contains("\"answers\""))

        let phoneReconnect: Data = try JSONEncoder().encode(
            NetworkReconnectRequest.answering(displayStep, of: "whatsapp", with: [:])
        )
        let phoneJson: String = try #require(String(bytes: phoneReconnect, encoding: .utf8))
        #expect(!phoneJson.contains("\"answers\""))
        #expect(!phoneJson.contains("\"useExternalBrowser\""))
    }
}
