package com.ericedouard.life.maclink

import kotlinx.serialization.Serializable
import java.net.URI
import java.net.URLDecoder

/** The voice endpoint belongs to the Life origin proved by the phone QR. */
data class PairLink(val life: LifePairing?, val server: Pairing?) {
    companion object {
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
            if (life == null) return null
            val server = life.phoneProof?.let { Pairing(life.origin.trimEnd('/') + "/voice", "phone", macLink) }
            return PairLink(life, server)
        }
    }
}

/** Life's half: its connector's origin and the pairing code its Mac shows (5 minutes). */
data class LifePairing(val origin: String, val code: String, val phoneProof: String? = null, val macLink: MacLinkAddress? = null)

/** A local queue identity only. The client obtains authorization from Life for each request. */
@Serializable
data class Pairing(val server: String, val localId: String, val macLink: MacLinkAddress? = null) {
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
