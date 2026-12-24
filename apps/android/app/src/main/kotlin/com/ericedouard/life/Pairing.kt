package com.ericedouard.life

import kotlinx.serialization.Serializable
import java.net.URI
import java.net.URLDecoder

/**
 * The pairing link the Mac shows as a QR code, read as the iPhone reads it (`apps/ios/Kit/Sources/MacLink/PairLink.swift`):
 * `life://pair?life=<origin>&code=<code>&phoneProof=<secret>&url=<origin>/voice&token=<token>&mac=<key>&relay=<url>`. Each half (Life's
 * connector, the voice server) is read on its own and carries the Mac link its requests go over; a link with neither is no link. Over the Mac link any address is
 * valid; without it HTTPS only, but for Life on the loopback (a demo Life, reached through `adb reverse`).
 */
data class PairLink(val life: LifePairing?, val server: Pairing?) {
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
                else items["code"]?.takeIf(codeShape::matches)?.let { LifePairing(origin, it, proof, macLink) }
            }
            // The token is base64url, as `mint-token` makes it: nothing else reaches a header.
            val server = origin("url", allowsLoopback = false)?.let { url ->
                items["token"]?.takeIf(tokenShape::matches)?.let { Pairing(url, it, macLink) }
            }
            if (life == null && server == null) return null
            return PairLink(life, server)
        }
    }
}

/** Life's half: its connector's origin and the pairing code its Mac shows (5 minutes). */
data class LifePairing(val origin: String, val code: String, val phoneProof: String? = null, val macLink: MacLinkAddress? = null)

/** The voice server's half: its URL and this phone's token, which travels in every request. */
@Serializable
data class Pairing(val server: String, val token: String, val macLink: MacLinkAddress? = null) {
    val host: String get() = addressWords(server, macLink)

    /** Whether `other` leads to the same place: a new token there is no other computer. */
    fun isSameComputer(other: Pairing) = server == other.server && macLink?.mac == other.macLink?.mac
}

/** An address as he reads it: its host. Over `macLink` that is the loopback the computer pipes to, which means nothing to
 * him. One that names no host is an `IllegalArgumentException`. */
fun addressWords(address: String, macLink: MacLinkAddress?): String =
    requireNotNull(runCatching { URI(address).host }.getOrNull()) { "No host in the address" }
        .let { if (macLink != null && it in setOf("127.0.0.1", "localhost")) "Your computer (encrypted link)" else it }

/** The Mac's key and the relay that reaches it (iroh): the iPhone's Mac link (`MacLinkAddress.swift`). */
@Serializable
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
