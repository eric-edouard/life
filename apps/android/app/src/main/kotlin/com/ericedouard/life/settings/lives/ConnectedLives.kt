package com.ericedouard.life.settings.lives

import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.WireInstant
import com.ericedouard.life.answers.WireWord
import com.ericedouard.life.answers.WireWordReader
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError
import com.ericedouard.life.messaging.dayLine
import java.time.Instant
import java.time.ZoneId
import java.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Whether his Life asks him before it answers someone else's Life (the iPhone's `LifeTrust`). */
@Serializable(with = LifeTrust.Reader::class)
enum class LifeTrust(override val wire: String) : WireWord {
    AskFirst("ask_first"), Direct("direct"), Unknown("unknown");

    /** Its name on every screen. */
    val title: String get() = if (this == Direct) "Answer directly" else "Ask me first"

    /** What it does, under its name. */
    fun words(name: String): String =
        if (this == Direct) "Life answers $name at once. You can read it afterwards." else "You check every answer before $name gets it."

    object Reader : WireWordReader<LifeTrust>("LifeTrust", entries, Unknown)
}

/** Someone else's Life that can ask his, and be asked by his. */
@Serializable data class ConnectedLife(
    val endpointId: String,
    val name: String,
    val trust: LifeTrust,
    /** His instructions for its questions, in his words. */
    val rule: String? = null,
    val personRef: String? = null,
    val paused: Boolean = false,
    val pairedAt: WireInstant,
    val lastSeenAt: WireInstant? = null,
) {
    val instructions: String? get() = rule?.ifEmpty { null }

    /** Under its name in the list; `clock` words a time of day. */
    fun standing(now: Instant, zone: ZoneId, clock: (Instant) -> String): String {
        if (paused) return "Paused"
        val how = if (trust == LifeTrust.Direct) "Answers directly" else "Asks you first"
        val seen = lastSeenAt ?: return how
        val (day, today) = seen.atZone(zone).toLocalDate() to now.atZone(zone).toLocalDate()
        val at = if (day == today) clock(seen) else dayLine(day, today).replace("Yesterday", "yesterday")
        return "$how. Last seen $at"
    }
}

/** `read_connected_lives`: the Lives connected to his, and what they asked each other, oldest first. */
@Serializable data class ConnectedLives(val peers: List<ConnectedLife> = emptyList(), val exchanges: List<Exchange> = emptyList()) {
    @Serializable data class Exchange(
        val kind: Kind, val peerId: String, val exchangeId: String, val at: WireInstant,
        val direction: Direction? = null, val text: String? = null, val reason: String? = null,
    ) {
        @Serializable(with = Kind.Reader::class)
        enum class Kind(override val wire: String) : WireWord {
            Ask("ask"), Reply("reply"), ApprovalCard("approval_card"), Declined("declined"), Unknown("unknown");

            object Reader : WireWordReader<Kind>("ConnectedLives.Kind", entries, Unknown)
        }

        @Serializable(with = Direction.Reader::class)
        enum class Direction(override val wire: String) : WireWord {
            Inbound("inbound"), Outbound("outbound"), Unknown("unknown");

            object Reader : WireWordReader<Direction>("ConnectedLives.Direction", entries, Unknown)
        }
    }

    operator fun get(id: String): ConnectedLife? = peers.firstOrNull { it.endpointId == id }
    fun lifeOf(person: String): ConnectedLife? = peers.firstOrNull { it.personRef == person }

    /** What `life` and his asked each other, newest first. */
    fun questions(life: String): List<LifeQuestion> {
        val mine = exchanges.filter { it.peerId == life }
        val events = mine.groupBy { it.exchangeId }
        return mine.asReversed().mapNotNull { ask ->
            val words = ask.text?.takeIf { ask.kind == Exchange.Kind.Ask } ?: return@mapNotNull null
            LifeQuestion(ask.exchangeId, words, ask.at, ask.direction == Exchange.Direction.Inbound, LifeQuestion.endOf(events.getValue(ask.exchangeId)))
        }
    }
}

/** One question between two Lives, and how it ended. `isTheirs`: the other Life asked his. */
data class LifeQuestion(val id: String, val words: String, val at: Instant, val isTheirs: Boolean, val end: End) {
    sealed interface End {
        data object Waiting : End
        /** Ready, on a card he has not answered. */
        data object WaitingForHim : End
        /** `byHim`: he sent it from its card. Meaningless on an answer the other Life gave. */
        data class Answered(val words: String, val byHim: Boolean) : End
        /** `byHim`: his choice, else its card ran out or was taken back. */
        data class NotShared(val byHim: Boolean) : End
        data object NotDelivered : End
    }

    companion object {
        internal fun endOf(events: List<ConnectedLives.Exchange>): End {
            val hadCard = events.any { it.kind == ConnectedLives.Exchange.Kind.ApprovalCard }
            events.lastOrNull { it.kind == ConnectedLives.Exchange.Kind.Reply }?.text?.let { return End.Answered(it, byHim = hadCard) }
            val declined = events.lastOrNull { it.kind == ConnectedLives.Exchange.Kind.Declined }
                ?: return if (hadCard) End.WaitingForHim else End.Waiting
            // Life writes why it could not send (`peer-inbox.ts`); any other reason is how the card ended.
            val hasFailed = declined.reason?.let { it.startsWith("send_failed") || it == "peer no longer active" } == true
            return if (hasFailed) End.NotDelivered else End.NotShared(byHim = declined.reason == "answered")
        }
    }
}

/** An invite Life made (`manage_connected_life`, `invite`): it works once, until `expiresAt`. */
@Serializable data class LifeInvite(val token: String, val expiresAt: WireInstant) {
    companion object {
        /** How long one works (`PEER_INVITE_TTL_MS`). */
        const val SECONDS = 5 * 60
        private const val PREFIX = "life-peer:"

        @Serializable private data class Payload(val name: String)

        /** The invite in what he scanned or pasted, whatever words were sent with it. */
        fun tokenIn(text: String): String? = Regex("$PREFIX[A-Za-z0-9_-]+").find(text)?.value

        /** Who made the invite in `token`, so he can check before joining; null when it is no invite. */
        fun inviterOf(token: String): String? {
            if (!token.startsWith(PREFIX)) return null
            return try {
                LifeAPI.json.decodeFromString<Payload>(Base64.getUrlDecoder().decode(token.removePrefix(PREFIX)).decodeToString()).name
            } catch (_: IllegalArgumentException) {
                null
            }
        }
    }
}

/** His change of a connected Life, or a new one: the arguments of `manage_connected_life`. */
object LifeChange {
    /** `name`: his own, as the other person will see it. */
    fun invite(name: String, person: String?) = change("invite", person = person, name = name)
    fun join(token: String, name: String, person: String?, trust: LifeTrust, rule: String) =
        change("join", person = person, name = name, token = token, trust = trust, rule = rule.ifEmpty { null })
    /** An empty `rule` clears his instructions; null leaves them. */
    fun trust(life: ConnectedLife, trust: LifeTrust, rule: String? = null) = change("trust", life, trust = trust, rule = rule)
    fun pause(life: ConnectedLife, pauses: Boolean) = change(if (pauses) "pause" else "resume", life)
    /** After his "Are you sure?". */
    fun disconnect(life: ConnectedLife) = JsonObject(change("disconnect", life) + buildJsonObject { put("confirmed", true) })

    private fun change(
        action: String, life: ConnectedLife? = null, person: String? = null, name: String? = null, token: String? = null,
        trust: LifeTrust? = null, rule: String? = null,
    ) = buildJsonObject {
        put("action", action)
        life?.let { put("peer", it.endpointId) }
        name?.let { put("name", it) }
        person?.let { put("personRef", it) }
        token?.let { put("token", it) }
        trust?.let { put("trust", it.wire) }
        rule?.let { put("rule", it) }
    }
}

/** The Lives connected to his; `peer`: one of them, with its whole history. */
suspend fun LifeAPI.readConnectedLives(peer: String? = null): ConnectedLives {
    val text = call("read_connected_lives", buildJsonObject { peer?.let { put("peer", it); put("limit", 100) } })
    return failingAsLifeError { LifeAPI.json.decodeFromString(text) }
}

/** Changes or adds one (`LifeChange`): Life's answer to it. */
suspend fun LifeAPI.manageConnectedLife(change: JsonObject): String = call("manage_connected_life", change, isChange = true)

/** Structured wire metadata for an answer Life gave a peer's Life directly (`peer-tools.ts`). */
@Serializable
data class PeerDirect(val peerId: String, val peerName: String, val asked: String? = null, val replied: String)

/** The line the thread keeps of an answer Life gave someone's Life by itself. */
data class DirectAnswer(val name: String, val asked: String?, val replied: String, val peerId: String? = null) {
    companion object {
        private val LINE = Regex("""Answered ([^\n]+?)'s Life directly\.(?:\n\nAsked: (.*?))?\n\nReplied: (.*)""", RegexOption.DOT_MATCHES_ALL)

        /** Prefers structured `peerDirect` wire metadata; falls back to prose parsing for legacy SQLite rows. */
        fun of(words: String, answer: String?, peerDirect: PeerDirect? = null): DirectAnswer? {
            if (peerDirect != null) return DirectAnswer(peerDirect.peerName, peerDirect.asked, peerDirect.replied, peerDirect.peerId)
            if (words.isNotEmpty() || answer == null) return null
            val (name, asked, replied) = LINE.matchEntire(answer)?.destructured ?: return null
            return DirectAnswer(name, asked.ifEmpty { null }, replied)
        }
    }
}

/** Who an invite's `name` most likely is: the same name, else the one person with that first name. */
fun List<Party>.named(name: String): Party? {
    val persons = filter { it.kind == Party.Kind.PERSON && !it.isOwner }
    return persons.firstOrNull { it.name.equals(name, ignoreCase = true) }
        ?: persons.filter { it.name.substringBefore(' ').equals(name, ignoreCase = true) }.singleOrNull()
}
