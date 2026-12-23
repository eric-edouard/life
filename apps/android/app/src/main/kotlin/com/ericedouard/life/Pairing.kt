package com.ericedouard.life

import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest

/**
 * The pairing link the Mac shows as a QR code, read as the iPhone reads it (`apps/ios/Kit/Sources/MacLink/PairLink.swift`):
 * `life://pair?life=<origin>&code=<code>&phoneProof=<secret>&url=<origin>/voice&token=<token>&mac=<key>&relay=<url>`. Each half (Life's
 * connector, the voice server) is read on its own; a link with neither is no link. Over the Mac link any address is
 * valid; without it HTTPS only, but for Life on the loopback (a demo Life, reached through `adb reverse`).
 */
data class PairLink(val life: LifePairing?, val server: Pairing?, val macLink: MacLinkAddress?) {
    companion object {
        private val tokenShape = Regex("[A-Za-z0-9_-]{16,256}")
        private val phoneProofShape = Regex("[A-Za-z0-9_-]{43}")
        private val codeShape = Regex("[A-Za-z0-9]{6}")
        private val loopback = setOf("127.0.0.1", "localhost")

        fun parse(link: String): PairLink? {
            val uri = runCatching { URI(link) }.getOrNull() ?: return null
            if (uri.scheme != "life" || uri.host != "pair") return null
            val items = uri.rawQuery.orEmpty().split("&").associate {
                val (name, value) = (it.split("=", limit = 2) + "").take(2)
                name to runCatching { URLDecoder.decode(value, "UTF-8") }.getOrDefault("")
            }
            val macLink = MacLinkAddress.of(items["mac"], items["relay"])
            fun origin(name: String, allowsLoopback: Boolean): String? {
                val url = items[name]?.let { runCatching { URI(it) }.getOrNull() } ?: return null
                if (url.host == null) return null
                val ok = url.scheme == "https" ||
                    (url.scheme == "http" && (macLink != null || (allowsLoopback && url.host in loopback)))
                return if (ok) url.toString() else null
            }
            val life = origin("life", allowsLoopback = true)?.let { origin ->
                val proof = items["phoneProof"]
                if (proof != null && !phoneProofShape.matches(proof)) null
                else items["code"]?.takeIf(codeShape::matches)?.let { LifePairing(origin, it, proof) }
            }
            // The token is base64url, as `mint-token` makes it: nothing else reaches a header.
            val server = origin("url", allowsLoopback = false)?.let { url ->
                items["token"]?.takeIf(tokenShape::matches)?.let { Pairing(url, it) }
            }
            if (life == null && server == null) return null
            return PairLink(life, server, macLink)
        }
    }
}

/** Life's half: its connector's origin and the pairing code its Mac shows (5 minutes). */
data class LifePairing(val origin: String, val code: String, val phoneProof: String? = null)

/** The voice server's half: its URL and this phone's token, which travels in every request. */
data class Pairing(val server: String, val token: String) {
    val host: String get() = URI(server).host

    /** Which computer this is, whatever address reaches it: a digest of its token, which a computer keeps and gives on
     * every pairing (`mintVoiceSecrets`), so pairing with it again is the same computer. One that lost its token and made
     * another reads as another computer: what waits for the old token stays until he sends it on, in Recorder. */
    val computer: String
        get() = MessageDigest.getInstance("SHA-256").digest(token.toByteArray()).take(8).joinToString("") { "%02x".format(it) }
}

/** The Mac's key and the relay that reaches it (iroh): the iPhone's Mac link (`MacLinkAddress.swift`). */
data class MacLinkAddress(val mac: String, val relay: String) {
    companion object {
        private val keyShape = Regex("[A-Za-z0-9]{32,128}")

        fun of(mac: String?, relay: String?): MacLinkAddress? {
            if (mac == null || !keyShape.matches(mac) || relay == null) return null
            if (runCatching { URI(relay).scheme }.getOrNull() != "https") return null
            return MacLinkAddress(mac, relay)
        }
    }
}

/**
 * How this phone reaches an address of a pairing link. Android speaks HTTP directly only (no iroh yet): HTTPS (a
 * Tailscale or public name), or plain HTTP on the loopback with no Mac link (`adb reverse` to a Life on the Mac). An
 * address only the Mac link reaches is refused with why, never tried and left to fail.
 */
object LifeTransport {
    const val NEEDS_MAC_LINK =
        "This code reaches your Mac over its Mac link, which Android can't use yet. " +
            "Turn on an HTTPS address for Life (Tailscale), then show the code again."

    /** Null when this phone can reach `address` directly; else why not, in words. */
    fun refusal(address: String, macLink: MacLinkAddress?): String? {
        val uri = URI(address)
        return if (uri.scheme == "https" || (macLink == null && uri.host in setOf("127.0.0.1", "localhost"))) {
            null
        } else {
            NEEDS_MAC_LINK
        }
    }
}
