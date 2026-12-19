import Foundation
import JavaScriptCore
import LifeMessaging
import LifeWire
import Testing

@Suite("PhoneSignInCatch")
internal struct PhoneSignInCatchTests {
    @Test internal func emptyCapturedValuesStayWaitingAndFallThrough() throws {
        let step: NetworkReconnectStep.Cookies = .init(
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

        #expect(PhoneSignInCatch.field("token", inBody: "a=1&token=") == nil)
        #expect(PhoneSignInCatch.field("token", inBody: #"{"token":""}"#) == nil)
        #expect(PhoneSignInCatch.field("token", inBody: #"{"token":null}"#) == nil)

        var blanks: PhoneSignInCatch = .init()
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
        _ = context.evaluateScript(PhoneWebNavigationPolicy.requestHook)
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
}
