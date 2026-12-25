package com.ericedouard.life.onboarding

import java.io.ByteArrayOutputStream
import java.net.URI

/**
 * A sign-in page this phone can finish (`SignInPage.swift`): HTTPS only, redirecting back to a single loopback
 * address (`127.0.0.1` or `localhost`) with a single non-empty `state`. Pure validation; never logs URLs or codes.
 */
data class SignInPage(
    val url: String,
    val host: String,
    val port: Int,
    val path: String,
    val state: String,
) {
    /** The full callback URL from one HTTP request line when it matches this sign-in exactly, else null. */
    fun callback(requestLine: String): String? {
        val parts = requestLine.split(" ")
        if (parts.size != 3 || parts[0] != "GET" || !parts[1].startsWith("/")) return null
        val full = "http://$host:$port${parts[1]}"
        val asked = runCatching { URI(full) }.getOrNull() ?: return null
        if (asked.rawPath.orEmpty() != path || asked.rawFragment != null) return null
        val items = parseQuery(asked.rawQuery)
        val states = items.filter { it.first == "state" }.map { it.second }
        val answers = items.filter { it.first == "code" || it.first == "error" }
        return if (states == listOf(state) && answers.size == 1) full else null
    }

    companion object {
        private val LOOPBACK_HOSTS = setOf("127.0.0.1", "localhost")

        /** Parses and validates an authorization URL. Returns null if not HTTPS or not returning to this device. */
        fun parse(raw: String): SignInPage? {
            val uri = runCatching { URI(raw) }.getOrNull() ?: return null
            if (uri.scheme != "https") return null
            val items = parseQuery(uri.rawQuery)
            val redirects = items.filter { it.first == "redirect_uri" }.map { it.second }
            val states = items.filter { it.first == "state" }.map { it.second }
            val state = states.singleOrNull()?.takeIf { it.isNotEmpty() } ?: return null
            val redirectRaw = redirects.singleOrNull() ?: return null
            val redirect = runCatching { URI(redirectRaw) }.getOrNull() ?: return null
            val host = redirect.host ?: return null
            if (redirect.scheme != "http" || host !in LOOPBACK_HOSTS) return null
            val port = redirect.port
            if (port !in 1..65_535) return null
            if (redirect.rawUserInfo != null || redirect.rawQuery != null || redirect.rawFragment != null) return null
            return SignInPage(url = raw, host = host, port = port, path = redirect.rawPath.orEmpty(), state = state)
        }

        private fun parseQuery(rawQuery: String?): List<Pair<String, String>> {
            if (rawQuery.isNullOrEmpty()) return emptyList()
            return rawQuery.split("&").mapNotNull { pair ->
                if (pair.isEmpty()) return@mapNotNull null
                val eq = pair.indexOf('=')
                val name = decode(if (eq >= 0) pair.substring(0, eq) else pair)
                val value = decode(if (eq >= 0) pair.substring(eq + 1) else "")
                name to value
            }
        }

        /** RFC 3986 percent-decoding: preserves literal `+` instead of turning it into a space. */
        private fun decode(part: String): String {
            if ('%' !in part) return part
            val out = ByteArrayOutputStream(part.length)
            var i = 0
            while (i < part.length) {
                val ch = part[i]
                if (ch == '%' && i + 2 < part.length) {
                    val hi = part[i + 1].digitToIntOrNull(16)
                    val lo = part[i + 2].digitToIntOrNull(16)
                    if (hi != null && lo != null) {
                        out.write((hi shl 4) or lo)
                        i += 3
                        continue
                    }
                }
                out.write(ch.toString().toByteArray(Charsets.UTF_8))
                i++
            }
            return out.toString(Charsets.UTF_8.name())
        }
    }
}
