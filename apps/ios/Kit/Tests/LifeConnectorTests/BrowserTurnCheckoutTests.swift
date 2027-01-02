import Foundation
@testable import LifeTransport
import LifeWire
import Testing
import Wire

@Suite struct BrowserTurnCheckoutTests {
    private func decodeCard(mode: String = "page", extraNeedFields: String = "") throws -> RequestForOwner {
        let json =
            #"{"ref":"dec_00000000c0ec","at":"2026-11-18T10:00:00.000Z","asker":"planner","kind":"agent question","group":"agent question","title":"Pay €42 at shop.example","question":"Finish checkout?","cardVersion":"v1","isWaitingOnOwner":true,"clips":[],"likelyPeople":[],"links":[],"options":[{"id":"paid","label":"I paid"}],"needs":[{"kind":"browser","mode":"\#(mode)","browser":"web_0123456789abcdef","site":"shop.example"\#(extraNeedFields),"line":"Checkout on shop.example"}]}"#
        return try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
    }

    @Test func inAppCheckoutDecodesAndDefersToTier1CheckoutURL() throws {
        let plain = try decodeCard()
        #expect(plain.needs?.first?.inAppCheckout == nil)
        #expect(!plain.hasInAppCheckout)

        let tier2 = try decodeCard(extraNeedFields: #","inAppCheckout":true"#)
        #expect(tier2.needs?.first?.inAppCheckout == true)
        #expect(tier2.browserCheckoutURL == nil)
        #expect(tier2.hasInAppCheckout)

        let explicitFalse = try decodeCard(extraNeedFields: #","inAppCheckout":false"#)
        #expect(explicitFalse.needs?.first?.inAppCheckout == false)
        #expect(!explicitFalse.hasInAppCheckout)

        let tier1BeatsTier2 = try decodeCard(
            extraNeedFields: #","checkoutUrl":"https://shop.example/cart/1","inAppCheckout":true"#)
        #expect(tier1BeatsTier2.browserCheckoutURL?.absoluteString == "https://shop.example/cart/1")
        #expect(!tier1BeatsTier2.hasInAppCheckout)

        let captchaRejected = try decodeCard(mode: "captcha", extraNeedFields: #","inAppCheckout":true"#)
        #expect(!captchaRejected.hasInAppCheckout)

        let malformedFlag = try decodeCard(extraNeedFields: #","inAppCheckout":"yes""#)
        #expect(malformedFlag.needs?.first?.inAppCheckout == nil)
        #expect(!malformedFlag.hasInAppCheckout)

        let defaultPresentation = BrowserTurnPresentation(card: tier2, site: "shop.example")
        #expect(!defaultPresentation.startsInApp)
        let inAppPresentation = BrowserTurnPresentation(card: tier2, site: "shop.example", startsInApp: true)
        #expect(inAppPresentation.startsInApp)
    }

    @Test func handoffAndCookieDecodeAndRedactValue() throws {
        let payload = #"""
            {
              "url": "https://shop.example/checkout",
              "host": "shop.example",
              "cookies": [
                {
                  "name": "__Host-cart",
                  "value": "secret-token-123",
                  "domain": "shop.example",
                  "path": "/",
                  "expires": 1900000000,
                  "httpOnly": true,
                  "secure": true,
                  "sameSite": "Lax"
                },
                {
                  "name": "session",
                  "value": "abc",
                  "domain": ".shop.example",
                  "path": "/checkout"
                }
              ]
            }
            """#
        let handoff = try JSONDecoder().decode(BrowserTurn.Handoff.self, from: Data(payload.utf8))
        #expect(handoff.url == "https://shop.example/checkout")
        #expect(handoff.host == "shop.example")
        #expect(handoff.cookies.count == 2)
        #expect(handoff.cookies[0].name == "__Host-cart")
        #expect(handoff.cookies[0].domain == "shop.example")
        #expect(handoff.cookies[0].expires == 1_900_000_000)
        #expect(handoff.cookies[0].httpOnly == true)
        #expect(handoff.cookies[0].secure == true)
        #expect(handoff.cookies[0].sameSite == "Lax")
        #expect(!handoff.cookies[0].description.contains("secret-token-123"))
        #expect(handoff.cookies[1].domain == ".shop.example")
        #expect(handoff.cookies[1].expires == nil)
        #expect(handoff.cookies[1].httpOnly == nil)
        #expect(handoff.cookies[1].secure == nil)
        #expect(handoff.cookies[1].sameSite == nil)
    }

    @Test func checkoutPolicyAcceptsOnlyPublicHTTPSURLs() throws {
        for allowed in [
            "https://shop.example/checkout",
            "https://checkout.stripe.com/c/pay/cs_test?locale=en",
            "https://pay.3ds-bank.co.uk:8443/challenge",
            "https://sub.xn--p1ai/pay",
            "https://xn--bcher-kva.example/pay%20now?q=a%20b",
            "HTTPS://SHOP.EXAMPLE/cart",
        ] {
            #expect(BrowserTurn.CheckoutPolicy.publicHTTPSURL(allowed) != nil, "\(allowed)")
            let url = try #require(URL(string: allowed))
            #expect(BrowserTurn.CheckoutPolicy.publicHTTPSURL(url) == url)
        }

        let oversized =
            "https://shop.example/" + String(repeating: "a", count: BrowserTurn.CheckoutPolicy.maxURLCharacters)
        for refused in [
            "",
            "http://shop.example/checkout",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<script>alert(1)</script>",
            "about:blank",
            "tel:+1234567890",
            "https://localhost/checkout",
            "https://sub.localhost/checkout",
            "https://printer.local/checkout",
            "https://metadata.google.internal/checkout",
            "https://1.0.0.127.in-addr.arpa/checkout",
            "https://box.localdomain/checkout",
            "https://intranet/checkout",
            "https://127.0.0.1/checkout",
            "https://10.0.0.1/checkout",
            "https://172.16.0.1/checkout",
            "https://192.168.1.1/checkout",
            "https://169.254.169.254/latest",
            "https://100.64.0.1/checkout",
            "https://8.8.8.8/checkout",
            "https://[::1]/checkout",
            "https://[2001:db8::1]/checkout",
            "https://0x7f.0.0.1/checkout",
            "https://user:pass@shop.example/checkout",
            "https://user@shop.example/checkout",
            "https://@shop.example/checkout",
            " https://shop.example/checkout",
            "https://shop.example/checkout\r\n",
            oversized,
        ] {
            #expect(BrowserTurn.CheckoutPolicy.publicHTTPSURL(refused) == nil, "\(refused)")
        }
    }

    @Test func checkoutRejectsInvalidHostsOnHandoffAndNavigation() {
        for raw in [
            "https://shop.xn--a/pay",
            "https://xn--a.example/pay",
            "https://%73hop.example/pay",
            "https://shop%2eexample/pay",
            "https://sub.%D1%80%D1%84/pay",
            "https://xn--bcher-kva.local/pay",
            "https://sub.xn--p1ai.localhost/pay",
        ] {
            #expect(BrowserTurn.CheckoutPolicy.publicHTTPSURL(raw) == nil, "\(raw)")
            if let url = URL(string: raw) {
                #expect(BrowserTurn.CheckoutPolicy.publicHTTPSURL(url) == nil, "\(raw)")
            }
        }
    }

    @Test func checkoutPolicyMapsHostOnlyAndDomainCookiesCorrectly() throws {
        let hostOnly = BrowserTurn.Cookie(
            name: "__Host-cart", value: "v1", domain: "shop.example", path: "/",
            expires: 1_900_000_000, httpOnly: true, secure: true, sameSite: "Strict")
        let hostProps = try #require(BrowserTurn.CheckoutPolicy.cookieProperties(for: hostOnly))
        #expect(hostProps[.domain] == nil)
        #expect((hostProps[.originURL] as? URL)?.absoluteString == "https://shop.example")
        #expect(hostProps[.secure] as? String == "TRUE")
        #expect(hostProps[.sameSitePolicy] as? HTTPCookieStringPolicy == .sameSiteStrict)
        #expect((hostProps[.expires] as? Date)?.timeIntervalSince1970 == 1_900_000_000)

        let hostCookie = try #require(BrowserTurn.CheckoutPolicy.httpCookie(for: hostOnly))
        #expect(hostCookie.domain == "shop.example")
        #expect(hostCookie.isSecure)
        #expect(hostCookie.isHTTPOnly)
        #expect(!hostCookie.isSessionOnly)
        #expect(hostCookie.sameSitePolicy == .sameSiteStrict)

        let domainScoped = BrowserTurn.Cookie(
            name: "cart", value: "v2", domain: ".shop.example", path: "/checkout",
            expires: 0, httpOnly: false, secure: false, sameSite: "Lax")
        let domainProps = try #require(BrowserTurn.CheckoutPolicy.cookieProperties(for: domainScoped))
        #expect(domainProps[.domain] as? String == ".shop.example")
        #expect(domainProps[.originURL] == nil)
        #expect(domainProps[.secure] == nil)
        #expect(domainProps[.expires] == nil)
        #expect(domainProps[.sameSitePolicy] as? HTTPCookieStringPolicy == .sameSiteLax)

        let domainCookie = try #require(BrowserTurn.CheckoutPolicy.httpCookie(for: domainScoped))
        #expect(domainCookie.domain == ".shop.example")
        #expect(!domainCookie.isSecure)
        #expect(!domainCookie.isHTTPOnly)
        #expect(domainCookie.isSessionOnly)
        #expect(domainCookie.expiresDate == nil)
        #expect(domainCookie.sameSitePolicy == .sameSiteLax)

        let sessionNegativeExpires = BrowserTurn.Cookie(
            name: "s", value: "v3", domain: "shop.example", path: "/",
            expires: -1, httpOnly: nil, secure: nil, sameSite: "None")
        let sessionProps = try #require(BrowserTurn.CheckoutPolicy.cookieProperties(for: sessionNegativeExpires))
        #expect(sessionProps[.expires] == nil)
        #expect(sessionProps[.sameSitePolicy] == nil)
        let sessionCookie = try #require(BrowserTurn.CheckoutPolicy.httpCookie(for: sessionNegativeExpires))
        #expect(sessionCookie.isSessionOnly)
        #expect(sessionCookie.sameSitePolicy == nil)
    }

    @Test func checkoutPolicyRejectsUnsafeCookies() {
        let badCookies: [BrowserTurn.Cookie] = [
            .init(name: "", value: "1", domain: "shop.example", path: "/"),
            .init(name: "a;b", value: "1", domain: "shop.example", path: "/"),
            .init(name: "a", value: "1; HttpOnly", domain: "shop.example", path: "/"),
            .init(name: "a", value: "1\r\nSet-Cookie: x=1", domain: "shop.example", path: "/"),
            .init(name: "a", value: "1", domain: "shop.example", path: "checkout"),
            .init(name: "a", value: "1", domain: "localhost", path: "/"),
            .init(name: "a", value: "1", domain: ".local", path: "/"),
            .init(name: "a", value: "1", domain: "127.0.0.1", path: "/"),
            .init(name: "a", value: "1", domain: "..shop.example", path: "/"),
        ]
        for bad in badCookies {
            #expect(BrowserTurn.CheckoutPolicy.cookieProperties(for: bad) == nil, "\(bad)")
            #expect(BrowserTurn.CheckoutPolicy.httpCookie(for: bad) == nil, "\(bad)")
        }
        #expect(BrowserTurn.CheckoutPolicy.httpCookies(for: badCookies).isEmpty)
    }
}
