package com.ericedouard.life.browserturn

import com.ericedouard.life.connector.LifeAPI
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CheckoutCookieHeaderTest {
    @Test fun hostOnlyCookieOmitsDomainAttributeAndTargetsHttpsOrigin() {
        val cookie = BrowserTurnCookie(
            name = "__Host-cart",
            value = "abc123",
            domain = "shop.example",
            path = "/",
            expires = 1_893_456_000.0,
            httpOnly = true,
            secure = true,
            sameSite = "Lax",
        )
        val seeded = CheckoutCookieHeader.format(cookie)
        assertNotNull(seeded)
        assertEquals("https://shop.example/", seeded!!.url)
        assertEquals(
            "__Host-cart=abc123; Path=/; Expires=Tue, 01 Jan 2030 00:00:00 GMT; Secure; HttpOnly; SameSite=Lax",
            seeded.header,
        )
        assertFalse("host-only cookies must omit Domain=", seeded.header.contains("Domain="))
        assertFalse("toString must redact cookie value", seeded.toString().contains("abc123"))
        assertFalse("BrowserTurnCookie.toString must redact value", cookie.toString().contains("abc123"))
    }

    @Test fun domainCookieEmitsLeadingDotDomainAndNormalizesTargetUrl() {
        val cookie = BrowserTurnCookie(
            name = "sid",
            value = "tok_99",
            domain = ".Shop.Example",
            path = "/checkout",
            expires = null,
            httpOnly = false,
            secure = true,
            sameSite = "None",
        )
        val seeded = CheckoutCookieHeader.format(cookie)
        assertNotNull(seeded)
        assertEquals("https://shop.example/", seeded!!.url)
        assertEquals(
            "sid=tok_99; Domain=.shop.example; Path=/checkout; Secure; SameSite=None",
            seeded.header,
        )
    }

    @Test fun sessionOrNonPositiveExpiresOmitsExpiresAttributeAndSupportsStrictSameSite() {
        for (expires in listOf(null, 0.0, -1.0, Double.NaN, Double.POSITIVE_INFINITY)) {
            val seeded = CheckoutCookieHeader.format(
                BrowserTurnCookie(
                    name = "session",
                    value = "v1",
                    domain = "shop.example",
                    path = "/",
                    expires = expires,
                    sameSite = "Strict",
                ),
            )
            assertNotNull("expires=$expires", seeded)
            assertEquals("session=v1; Path=/; SameSite=Strict", seeded!!.header)
        }
    }

    @Test fun rejectsHeaderInjectionControlCharsInvalidPathAndNonPublicDomains() {
        val valid = BrowserTurnCookie(name = "c", value = "v", domain = "shop.example", path = "/")
        assertNotNull(CheckoutCookieHeader.format(valid))

        val rejected = listOf(
            valid.copy(name = ""),
            valid.copy(name = "a=b"),
            valid.copy(name = "a b"),
            valid.copy(name = "a;b"),
            valid.copy(name = "a\r\nb"),
            valid.copy(value = "ok; Domain=.evil.example"),
            valid.copy(value = "line1\nSet-Cookie: x=1"),
            valid.copy(value = "line1\rSet-Cookie: x=1"),
            valid.copy(value = "ctrl\u0000byte"),
            valid.copy(value = "del\u007Fbyte"),
            valid.copy(value = "c1\u0085byte"),
            valid.copy(path = "checkout"),
            valid.copy(path = ""),
            valid.copy(path = "/ok; Secure"),
            valid.copy(path = "/ok\n"),
            valid.copy(domain = ""),
            valid.copy(domain = "."),
            valid.copy(domain = "..shop.example"),
            valid.copy(domain = "shop.example."),
            valid.copy(domain = "localhost"),
            valid.copy(domain = ".localhost"),
            valid.copy(domain = "box.local"),
            valid.copy(domain = "corp.internal"),
            valid.copy(domain = "1.1.168.192.in-addr.arpa"),
            valid.copy(domain = "127.0.0.1"),
            valid.copy(domain = ".127.0.0.1"),
            valid.copy(domain = "10.0.0.1"),
            valid.copy(domain = "[::1]"),
            valid.copy(domain = "shop.example:8443"),
            valid.copy(domain = "shop.example/path"),
            valid.copy(domain = "shop.example;foo"),
            valid.copy(domain = "intranet"),
        )
        for (bad in rejected) {
            assertNull("Expected rejection for $bad", CheckoutCookieHeader.format(bad))
        }
    }

    @Test fun decodesBrowserTurnHandoffWirePayloadAndRedactsToString() {
        val raw = """{
            "url": "https://shop.example/checkout",
            "host": "shop.example",
            "cookies": [
                {"name": "cart", "value": "secret-token", "domain": "shop.example", "path": "/", "secure": true, "httpOnly": true, "sameSite": "Lax", "expires": 1893456000},
                {"name": "pref", "value": "eur", "domain": ".shop.example", "path": "/"}
            ]
        }"""
        val handoff = LifeAPI.json.decodeFromString<BrowserTurnHandoff>(raw)
        assertEquals("https://shop.example/checkout", handoff.url)
        assertEquals("shop.example", handoff.host)
        assertEquals(2, handoff.cookies.size)
        assertEquals("cart", handoff.cookies[0].name)
        assertEquals("shop.example", handoff.cookies[0].domain)
        assertEquals(true, handoff.cookies[0].httpOnly)
        assertEquals("Lax", handoff.cookies[0].sameSite)
        assertEquals(".shop.example", handoff.cookies[1].domain)
        assertNull(handoff.cookies[1].expires)
        assertTrue(handoff.toString().contains("cookies=2"))
        assertFalse(handoff.toString().contains("secret-token"))
    }
}
