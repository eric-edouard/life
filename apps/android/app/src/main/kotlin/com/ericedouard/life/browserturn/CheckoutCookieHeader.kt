package com.ericedouard.life.browserturn

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Pure Kotlin validation and RFC-compliant `Set-Cookie` header formatting for Tier 2 in-app checkout cookie seeding
 * (`POST /browser-turn/handoff`). Zero Android imports so JVM unit tests cover every boundary.
 */
object CheckoutCookieHeader {
    /** Validated cookie seeding pair ready for `CookieManager.setCookie(url, header)`. [toString] redacts [header]. */
    data class Seeded(val url: String, val header: String) {
        override fun toString(): String = "Seeded($url, redacted)"
    }

    private val BLOCKED_SUFFIXES = listOf(".localhost", ".local", ".internal", ".arpa")
    private val RFC_1123_GMT: DateTimeFormatter =
        DateTimeFormatter.ofPattern("EEE, dd MMM yyyy HH:mm:ss 'GMT'", Locale.US).withZone(ZoneOffset.UTC)

    // Year 9999-12-31T23:59:59Z; avoids DateTimeException on absurdly huge double expirations.
    private const val MAX_EXPIRES_EPOCH_SECONDS = 253_402_300_799L

    /**
     * Extracts a normalized public `https:` host from [rawUrl]; null for non-https, local/private/IP hosts, or
     * credentials. Matches `SiteSignInPolicy.publicHttpsHost` without adding a cross-package edge into `settings`.
     */
    fun publicHttpsHost(rawUrl: String?): String? {
        val trimmed = rawUrl?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val url = trimmed.toHttpUrlOrNull() ?: return null
        if (!url.isHttps) return null
        if (url.username.isNotEmpty() || url.password.isNotEmpty()) return null
        val host = url.host.lowercase(Locale.ROOT).trimEnd('.')
        if (host.isEmpty() || '.' !in host || ':' in host) return null
        if (host == "localhost" || BLOCKED_SUFFIXES.any { host.endsWith(it) }) return null
        if (host.substringAfterLast('.').all { it.isDigit() }) return null
        return host
    }

    /**
     * Validates [cookie] and formats its target `https://` URL and `Set-Cookie` header, or returns null when invalid.
     * - Rejects `;`, `\r`, `\n`, and C0/C1 control characters in name, value, domain, and path.
     * - Rejects empty/whitespace/`=` cookie names, paths not starting with `/`, and non-public domains.
     * - Preserves host-only vs domain cookie semantics: omits `Domain=` when [BrowserTurnCookie.domain] has no leading
     *   `.`, and emits `; Domain=.<host>` only when it starts with `.`.
     */
    fun format(cookie: BrowserTurnCookie): Seeded? {
        if (cookie.name.isEmpty() || '=' in cookie.name || cookie.name.any { it.isWhitespace() }) return null
        if (hasForbiddenChars(cookie.name) || hasForbiddenChars(cookie.value)) return null
        if (hasForbiddenChars(cookie.domain) || hasForbiddenChars(cookie.path)) return null
        if (!cookie.path.startsWith("/")) return null

        val isDomainCookie = cookie.domain.startsWith(".")
        val bareDomain = if (isDomainCookie) cookie.domain.substring(1) else cookie.domain
        if (bareDomain.isEmpty() || bareDomain.startsWith(".") || bareDomain.endsWith(".")) return null
        if (bareDomain.any { it.isWhitespace() || it == '/' || it == '\\' || it == '?' || it == '#' || it == ':' || it == '@' }) return null

        val normalizedHost = publicHttpsHost("https://$bareDomain/") ?: return null
        val targetUrl = "https://$normalizedHost/"

        val header = buildString {
            append(cookie.name)
            append('=')
            append(cookie.value)
            if (isDomainCookie) {
                append("; Domain=.")
                append(normalizedHost)
            }
            append("; Path=")
            append(cookie.path)
            val expires = cookie.expires
            if (expires != null && expires.isFinite() && expires > 0.0) {
                val epochSec = expires.toLong().coerceAtMost(MAX_EXPIRES_EPOCH_SECONDS)
                append("; Expires=")
                append(RFC_1123_GMT.format(Instant.ofEpochSecond(epochSec)))
            }
            if (cookie.secure == true) append("; Secure")
            if (cookie.httpOnly == true) append("; HttpOnly")
            when (cookie.sameSite?.lowercase(Locale.ROOT)) {
                "lax" -> append("; SameSite=Lax")
                "none" -> append("; SameSite=None")
                "strict" -> append("; SameSite=Strict")
            }
        }
        return Seeded(url = targetUrl, header = header)
    }

    private fun hasForbiddenChars(text: String): Boolean = text.any { ch ->
        ch == ';' || ch == '\r' || ch == '\n' || ch.code in 0x00..0x1F || ch.code in 0x7F..0x9F
    }
}
