package com.ericedouard.life.shell

import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.ui.decodeLinkComponent

/** A screen a `life://open?screen=` link opens. An unknown name is no link, so it never closes what he has open. */
sealed interface ScreenLink {
    data object Thread : ScreenLink
    data object Talk : ScreenLink
    data object Share : ScreenLink
    data object Pendant : ScreenLink
    data object PendantPair : ScreenLink
    data object PendantLight : ScreenLink
    data object AgentWork : ScreenLink
    data object ComputerScreen : ScreenLink
    data object PairNewComputer : ScreenLink
    data object Voices : ScreenLink
    data object Messaging : ScreenLink

    /** Settings, at its root (null) or a place in it, by its key. */
    data class Settings(val place: String?) : ScreenLink

    /** The thread at one of its entries. */
    data class Entry(val id: Int) : ScreenLink

    companion object {
        /** The link to the thread, what a notification of it opens. */
        const val THREAD_LINK = "life://open?screen=thread"
        const val PENDANT_LINK = "life://open?screen=pendant"

        fun of(raw: String): ScreenLink? = when (raw) {
            "thread" -> Thread
            "talk" -> Talk
            "share" -> Share
            "pendant" -> Pendant
            "pendant/pair" -> PendantPair
            "pendant/light" -> PendantLight
            "agent-work" -> AgentWork
            "computer-screen" -> ComputerScreen
            "pair-new-computer" -> PairNewComputer
            "voices" -> Voices
            "messaging" -> Messaging
            "settings" -> Settings(null)
            else -> {
                val rest = raw.substringAfter('/', "")
                when {
                    rest.isEmpty() -> null
                    raw.startsWith("entry/") -> rest.toIntOrNull()?.takeIf { it > 0 }?.let(::Entry)
                    raw.startsWith("settings/") -> Settings(rest)
                    else -> null
                }
            }
        }
    }
}

/** What a link opened in the app does (the iPhone's `LinkAction`). It only ever navigates: any app or page may send one. */
sealed interface LinkAction {
    /** A pairing link, asked on screen first; ignored, and said so, while another is under way. */
    data object Pair : LinkAction

    /** `life://open?ref=`: a `life:` ref, stamped with the pairing it was made for when it names one. */
    data class Open(val ref: String, val life: String? = null, val client: String? = null) : LinkAction {
        /** Whether it was made for another pairing than `endpoint`: it opens nothing of this one. */
        fun isForAnotherPairing(endpoint: LifeEndpoint?): Boolean =
            (life != null || client != null) && (endpoint == null || life != endpoint.origin || client != endpoint.clientId)
    }

    data class Screen(
        val screen: ScreenLink,
        val pushId: String? = null,
        val life: String? = null,
        val client: String? = null,
    ) : LinkAction {
        /** Whether it was made for another pairing than `endpoint`: it opens nothing of this one. */
        fun isForAnotherPairing(endpoint: LifeEndpoint?): Boolean =
            (life != null || client != null) && (endpoint == null || life != endpoint.origin || client != endpoint.clientId)
    }
    data object Ignore : LinkAction

    companion object {
        /** A plus is a plus here (a phone number in a ref), never a space. */
        fun decoded(value: String): String = decodeLinkComponent(value)

        /** Whether `ref` is only a name. Life repeats a ref it does not know, so one holding words or an address of its own
         * would speak as Life. */
        fun isPlain(ref: String): Boolean = !notInARef.containsMatchIn(ref)

        private val notInARef = Regex("[\\s\\p{Z}\\p{C}\\[\\]<>]|://")

        /** Read by hand: a ref holds characters (`|`) `java.net.URI` refuses. */
        fun of(link: String): LinkAction {
            val (address, query) = (link.trim().split("?", limit = 2) + "").take(2)
            if (address == "life://pair") return Pair
            if (address != "life://open") return Ignore
            val items = query.substringBefore('#').split("&").associate {
                val (name, value) = (it.split("=", limit = 2) + "").take(2)
                name to decoded(value)
            }.filterValues { it.isNotEmpty() }
            items["ref"]?.let { return if (isPlain(it)) Open(it, items["life"], items["client"]) else Ignore }
            return items["screen"]?.let(ScreenLink::of)?.let {
                Screen(it, pushId = items["pushId"], life = items["life"], client = items["client"])
            } ?: Ignore
        }
    }
}

/** The newest link opened (a notification's too) while the phone cannot read its pairing: followed once it can. Dropped
 * when there is no pairing after all, when he pairs again meanwhile, and once it is too old to be what he is waiting for. */
class WaitingLink(private val now: () -> Long = System::currentTimeMillis) {
    private var link: String? = null
    private var keptAt = 0L

    fun keep(link: String, status: PairingStatus) {
        if (Half.Life !in status.unread) return
        this.link = link
        keptAt = now()
    }

    /** The link to follow now, once; `isPairing`: `status` comes from a pairing under way. */
    fun due(status: PairingStatus, isPairing: Boolean): String? {
        if (isPairing) link = null
        if (Half.Life in status.unread) return null
        return link.takeIf { status.life != null && now() - keptAt in 0..KEPT_MILLIS }.also { link = null }
    }

    private companion object {
        const val KEPT_MILLIS = 5 * 60_000L
    }
}
