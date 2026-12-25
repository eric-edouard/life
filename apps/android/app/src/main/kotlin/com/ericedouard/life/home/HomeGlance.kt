package com.ericedouard.life.home

import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.isAboutWho
import com.ericedouard.life.answers.isRecipientGuessed
import com.ericedouard.life.answers.isRedoing
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.settings.agents.AgentWork
import com.ericedouard.life.shell.ScreenLink
import java.io.File
import java.net.URLEncoder
import java.time.Instant
import java.time.ZoneId
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * What Life's Home Screen widget draws (the iPhone's `HomeGlance`): a copy the app writes after its reads and the widget
 * only shows, so the widget never asks Life anything. Each part keeps the time of its own last good read, and `shown(at)`
 * says what may still be shown at a given time, so nothing old ever reads as current.
 *
 * Cleared on unpairing (`HomeGlanceStore.clear`); another pairing's copy is never shown nor added to.
 */
@Serializable
data class HomeGlance(
    val pairingId: String,
    val origin: String? = null,
    val clientId: String? = null,
    val cards: Cards? = null,
    val nextEvent: NextEvent? = null,
    val work: Work? = null,
) {
    /** One card waiting on him. */
    @Serializable
    data class Card(
        val ref: String,
        val title: String,
        val link: String? = null,
        val hasDraft: Boolean = false,
        val draft: String? = null,
        val deadlineMillis: Long? = null,
        val face: Face = Face(),
    ) {
        /** Who or what a card is about: a person/organization face, else an app or icon (mirrors iOS `HomeGlance.Card.Face`). */
        @Serializable
        data class Face(
            val name: String? = null,
            val isOrganization: Boolean = false,
            val pictureId: String? = null,
            val network: String? = null,
            val icon: String? = null,
        )
    }

    /** The cards waiting on him, in Life's order. */
    @Serializable
    data class Cards(val readAt: Long, val count: Int, val first: List<Card>)

    @Serializable
    data class Event(val title: String, val startsAt: Long, val place: String? = null) {
        /** "19:30" today, "tomorrow 09:00" after. */
        fun whenWords(now: Long, clock: HisClock): String {
            val at = Instant.ofEpochMilli(startsAt)
            val nowAt = Instant.ofEpochMilli(now)
            return if (at.atZone(clock.zone).toLocalDate() == nowAt.atZone(clock.zone).toLocalDate()) {
                clock.time(at)
            } else {
                clock.nearMoment(at, nowAt)
            }
        }

        /** "Piano lesson at 19:30", "Piano lesson, tomorrow 09:00". */
        fun line(now: Long, clock: HisClock): String {
            val sameDay = Instant.ofEpochMilli(startsAt).atZone(clock.zone).toLocalDate() ==
                Instant.ofEpochMilli(now).atZone(clock.zone).toLocalDate()
            return title + (if (sameDay) " at " else ", ") + whenWords(now, clock)
        }
    }

    /** The calendar's answer: `event` is null when none is coming. */
    @Serializable
    data class NextEvent(val readAt: Long, val event: Event?)

    /** What Life's agents are doing, one line each. */
    @Serializable
    data class Work(val readAt: Long, val doing: List<String>)

    /** What the widget shows at one time, before each size takes what fits. */
    sealed interface Lead {
        data class OfCard(val card: Card) : Lead
        data class OfEvent(val event: Event) : Lead
        data object NothingWaiting : Lead
        /** Nothing here is recent enough to say anything. */
        data object CatchUp : Lead
    }

    data class Shown(
        val lead: Lead,
        val cards: List<Card> = emptyList(),
        val waiting: Int = 0,
        val event: Event? = null,
        val work: List<String> = emptyList(),
        /** When the lead was read, once that is too long ago to go unsaid. */
        val asOf: Long? = null,
    )

    /** Whether it was read from `currentPairingId`: another Life's copy is never shown nor added to. */
    fun isFrom(currentPairingId: String?): Boolean = currentPairingId != null && pairingId == currentPairingId

    fun shown(now: Long): Shown {
        val ev = nextEvent
        if (ev != null && ev.event != null && leads(ev.event, now) && !isDropped(ev.readAt, now)) {
            val asOf = staleSince(ev.readAt, now)
            val shownCards = cards?.takeIf { isSayable(it.readAt, asOf, now) }
            return Shown(
                lead = Lead.OfEvent(ev.event),
                cards = shownCards?.first.orEmpty(),
                waiting = shownCards?.count ?: 0,
                work = freshWork(now),
                asOf = asOf,
            )
        }
        val c = cards
        if (c == null || isDropped(c.readAt, now)) return Shown(lead = Lead.CatchUp)
        val asOf = staleSince(c.readAt, now)
        val lead = c.first.firstOrNull()?.let(Lead::OfCard) ?: Lead.NothingWaiting
        return Shown(
            lead = lead,
            cards = c.first.drop(1),
            waiting = (c.count - 1).coerceAtLeast(0),
            event = coming(asOf, now),
            work = freshWork(now),
            asOf = asOf,
        )
    }

    /** The times after `now` at which what shows changes by itself: a part ages, an event leads or starts, the day turns. */
    fun changesAfter(now: Long, zone: ZoneId = ZoneId.systemDefault()): List<Long> {
        val reads = listOfNotNull(cards?.readAt, nextEvent?.readAt, work?.readAt)
        val dates = mutableSetOf<Long>()
        for (readAt in reads) {
            dates += readAt + STALE_AFTER_MILLIS
            dates += readAt + DROPPED_AFTER_MILLIS
        }
        nextEvent?.event?.let {
            dates += it.startsAt - EVENT_LEADS_MILLIS
            dates += it.startsAt
        }
        dates += Instant.ofEpochMilli(now).atZone(zone).toLocalDate().plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
        return dates.filter { it > now }.sorted()
    }

    /** Whether it says more than `kept`: other content, or a part read at least five minutes later. */
    fun isWorthKeeping(over: HomeGlance?): Boolean {
        if (over == null) return true
        if (cards?.count != over.cards?.count || cards?.first != over.cards?.first ||
            nextEvent?.event != over.nextEvent?.event || work?.doing != over.work?.doing
        ) return true
        fun isLater(read: Long?, last: Long?) = read != null && (last == null || read - last >= SAME_READ_MILLIS)
        return isLater(cards?.readAt, over.cards?.readAt) ||
            isLater(nextEvent?.readAt, over.nextEvent?.readAt) ||
            isLater(work?.readAt, over.work?.readAt)
    }

    private fun leads(event: Event, now: Long): Boolean =
        event.place != null && event.startsAt > now && event.startsAt - now <= EVENT_LEADS_MILLIS

    private fun coming(asOf: Long?, now: Long): Event? {
        val ev = nextEvent ?: return null
        val event = ev.event ?: return null
        return event.takeIf { it.startsAt > now && isSayable(ev.readAt, asOf, now) }
    }

    /** Work under way changes by the minute: never shown from an old read. */
    private fun freshWork(now: Long): List<String> {
        val w = work ?: return emptyList()
        return if (staleSince(w.readAt, now) == null) w.doing else emptyList()
    }

    /** Whether a part beside the lead may show: fresh, or as recent as the time the lead says ("As of 14:10"). */
    private fun isSayable(readAt: Long, asOf: Long?, now: Long): Boolean {
        if (staleSince(readAt, now) == null) return true
        if (asOf == null) return false
        return readAt - asOf > -60_000L && !isDropped(readAt, now)
    }

    private fun staleSince(readAt: Long, now: Long): Long? = readAt.takeIf { now - readAt >= STALE_AFTER_MILLIS }
    private fun isDropped(readAt: Long, now: Long): Boolean = now - readAt >= DROPPED_AFTER_MILLIS

    companion object {
        /** An event with a place leads this long before it starts. */
        const val EVENT_LEADS_MILLIS = 60 * 60_000L
        /** From this age on, a part is shown with the time it was read. */
        const val STALE_AFTER_MILLIS = 60 * 60_000L
        /** From this age on, a part is not shown at all. */
        const val DROPPED_AFTER_MILLIS = 12 * 60 * 60_000L
        /** The calendar is asked at most this often: its read goes to Google. */
        const val EVENT_READS_EVERY_MILLIS = 10 * 60_000L
        /** A look less than five minutes later with the same content is not worth writing again. */
        const val SAME_READ_MILLIS = 5 * 60_000L
        /** The most cards kept: the one that leads and the rows under it. */
        const val CARDS_KEPT = 4
        /** The most characters of a draft kept. */
        const val DRAFT_KEPT = 200
        const val LOCATION_KEPT = 120

        private val onlineLabels = setOf(
            "google meet", "microsoft teams", "microsoft teams meeting", "zoom", "zoom meeting",
        )
        private val domainRegex = Regex("""\S+\.[a-z]{2,}(/\S*)?""")

        /** A meeting on the web: its address, with or without its scheme, or a calendar's own label for one. */
        fun isLink(location: String): Boolean =
            location.lowercase() in onlineLabels || "://" in location || domainRegex.matches(location)

        fun clipped(text: String, maxChars: Int): String {
            val trimmed = text.trim()
            if (trimmed.length <= maxChars) return trimmed
            return trimmed.take((maxChars - 1).coerceAtLeast(1)).trimEnd() + "…"
        }

        /** The event as the widget holds it: online meeting links have a null `place`. */
        fun eventOf(event: NextCalendarEvent.Event?): Event? {
            event ?: return null
            val rawPlace = event.location?.let { clipped(it, LOCATION_KEPT) }?.ifBlank { null }
            val place = rawPlace?.takeUnless(::isLink)
            return Event(title = event.title.trim(), startsAt = event.startsAt.toEpochMilli(), place = place)
        }

        /** The cards that wait on him in a thread read, soonest deadline first and else as the thread has them, less those
         * `isGone` says he has dealt with here. */
        fun cardsOf(
            read: ThreadPage,
            readAt: Long,
            origin: String?,
            clientId: String?,
            isGone: (RequestThreadItem) -> Boolean = { false },
        ): Cards {
            val waiting = read.waiting
                .filterNot(isGone)
                .mapNotNull { it.card }
                .sortedBy { it.deadline?.toEpochMilli() ?: Long.MAX_VALUE }
            return Cards(
                readAt = readAt,
                count = waiting.size,
                first = waiting.take(CARDS_KEPT).map { cardOf(it, origin, clientId) },
            )
        }

        fun cardOf(request: RequestForOwner, origin: String?, clientId: String?): Card {
            // Words Life is changing are no draft to open yet.
            val draft = request.draft.takeUnless { request.isRedoing || request.wroteSince != null }
            val words = draft?.bubbleWords?.joinToString(" ")?.trim()?.ifEmpty { null }?.let { clipped(it, DRAFT_KEPT) }
            return Card(
                ref = request.ref,
                title = request.title,
                link = cardLink(request.ref, origin, clientId),
                hasDraft = draft != null,
                draft = words,
                deadlineMillis = request.deadline?.toEpochMilli(),
                face = faceOf(request),
            )
        }

        /** Derives the widget face metadata from a card's party, draft recipient, head, or icon. */
        fun faceOf(request: RequestForOwner): Card.Face {
            val channel = request.draft?.channel
            val party = request.likelyPeople.firstOrNull { !it.isOwner }
            if (party != null) {
                return Card.Face(
                    name = party.name,
                    isOrganization = party.kind == Party.Kind.ORGANIZATION,
                    pictureId = party.picture?.id,
                    network = channel,
                )
            }
            val draft = request.draft
            if (draft != null) {
                val name = if (request.isRecipientGuessed) null else (request.head?.name ?: draft.to)
                return Card.Face(name = name, network = channel)
            }
            val head = request.head
            if (head != null) {
                return Card.Face(name = head.name, network = head.network)
            }
            if (request.isAboutWho) return Card.Face(icon = "person")
            return Card.Face(icon = request.icon ?: request.matter?.icon)
        }

        /** Deep link opening the card in this app, stamped with the pairing it was read from. Never acts. */
        fun cardLink(ref: String, origin: String?, clientId: String?): String {
            fun enc(v: String) = URLEncoder.encode(v, "UTF-8")
            val params = buildList {
                add("ref=${enc(ref)}")
                origin?.let { add("life=${enc(it)}") }
                clientId?.let { add("client=${enc(it)}") }
            }
            return "life://open?${params.joinToString("&")}"
        }

        /** True when a card has already been dealt with locally (queued, discarded, or succeeded locally without staying open). */
        fun isLocallyHandled(
            ask: RequestThreadItem,
            isDiscarded: Boolean,
            queuedRefs: Set<String>,
            states: Map<String, ActionState>,
        ): Boolean {
            if (isDiscarded || ask.ref in queuedRefs) return true
            val state = states[ask.ref]
            return state is ActionState.Succeeded && state.result?.leavesOpen != true
        }

        fun workOf(work: AgentWork, readAt: Long): Work =
            Work(readAt = readAt, doing = work.running.mapNotNull { it.doing?.trim()?.ifEmpty { null } ?: it.matter?.trim()?.ifEmpty { null } })
    }
}

/** Which layout size fits a widget cell allocation reported by the launcher (dp). */
enum class HomeWidgetSize {
    Small, Medium, Large;

    companion object {
        fun of(minWidthDp: Int, minHeightDp: Int): HomeWidgetSize = when {
            minHeightDp >= 180 -> Large
            minWidthDp >= 220 -> Medium
            else -> Small
        }
    }
}

/** Words drawn on the Home Screen widget (matches iPhone's `HomeWords` and `GlanceCopy`). */
object HomeWords {
    const val OPEN_LIFE = "Open Life"
    const val ASK_LIFE = "Ask Life"
    const val OPEN = "Open"
    const val OPEN_DRAFT = "Open draft"
    const val DIRECTIONS = "Directions"
    const val DRAFT_READY = "Draft ready"
    const val WORKING = "Working"
    const val CATCH_UP = "Open Life to catch up."
    const val NOTHING_WAITING_SHORT = "Nothing’s waiting."
    const val NOTHING_WAITING = "Nothing’s waiting on you."

    fun age(asOf: Long?, clock: HisClock): String? = asOf?.let { "As of ${clock.time(Instant.ofEpochMilli(it))}" }

    fun waiting(count: Int): String = "$count waiting"

    fun nothingWasWaiting(asOf: Long, clock: HisClock): String =
        "Nothing was waiting at ${clock.time(Instant.ofEpochMilli(asOf))}."

    fun at(event: HomeGlance.Event, clock: HisClock): String =
        listOfNotNull("At ${clock.time(Instant.ofEpochMilli(event.startsAt))}", event.place).joinToString(", ")

    /** Rounded down like iOS: 59 seconds added so "1 min" stays until it starts. */
    fun minutesUntil(startsAt: Long, now: Long): String {
        val diffSeconds = ((startsAt - now) + 59_000L).coerceAtLeast(0L) / 1_000L
        val minutes = diffSeconds / 60L
        return if (minutes <= 0L) "Now" else "$minutes min"
    }

    /** The day a card is due, else that its draft is there. */
    fun trailing(card: HomeGlance.Card, now: Long, clock: HisClock): String? =
        card.deadlineMillis?.let {
            val day = clock.nearDay(Instant.ofEpochMilli(it), Instant.ofEpochMilli(now))
            day.replaceFirstChar { c -> c.uppercase() }
        } ?: if (card.hasDraft) DRAFT_READY else null

    /** What TalkBack reads for a card or event lead. */
    fun sentence(vararg parts: String?): String = parts.filterNotNull().filter { it.isNotBlank() }.joinToString(". ")

    /** Safe link for any widget tap: falls back to opening the thread. */
    fun linkOrThread(link: String?): String = link ?: ScreenLink.THREAD_LINK

    /** Android Calendar URI opening the user's calendar at the event's start time. */
    fun calendarUri(startsAt: Long): String = "content://com.android.calendar/time/$startsAt"

    /** Android geo URI opening Maps directions/search for a physical event place. */
    fun directionsUri(place: String): String = "geo:0,0?q=${URLEncoder.encode(place, "UTF-8")}"

    /** Target URI for tapping an event or its Directions pill: directions when requested and available, else Calendar. */
    fun eventUri(event: HomeGlance.Event, forDirections: Boolean): String =
        if (forDirections && !event.place.isNullOrBlank()) directionsUri(event.place) else calendarUri(event.startsAt)
}

/** Pure avatar resolution for HomeWidget (mirrors `Face.kt` / iOS `HomeFace` without Compose dependencies). */
object HomeWidgetAvatar {
    /** Brand face hues (`--face-*`, kept in lockstep with `Brand.kt`). */
    val LIGHT_FACES = intArrayOf(
        0xFFA3345E.toInt(), 0xFF8F5510.toInt(), 0xFF7A5A24.toInt(), 0xFF3F6B35.toInt(),
        0xFF126E66.toInt(), 0xFF1F5F8B.toInt(), 0xFF6A3BA6.toInt(), 0xFF555963.toInt(),
    )
    val DARK_FACES = intArrayOf(
        0xFFEE8FB1.toInt(), 0xFFF2AD5B.toInt(), 0xFFE3C48F.toInt(), 0xFFA7CF96.toInt(),
        0xFF6CD0C4.toInt(), 0xFF86C5F0.toInt(), 0xFFC59BF0.toInt(), 0xFFC4C7CF.toInt(),
    )

    /** Max pixel side decoded for widget RemoteViews IPC safety. */
    const val MAX_PICTURE_PIXELS = 96

    sealed interface Spec {
        data class LocalPicture(val pictureId: String, val isOrganization: Boolean) : Spec
        data class Initial(val letter: String, val hueIndex: Int, val isOrganization: Boolean) : Spec
        data object None : Spec
    }

    /** First letter of a contact name; null for blank strings or bare phone numbers. */
    fun initialOf(name: String): String? =
        name.split(" ").mapNotNull(String::firstOrNull).firstOrNull(Char::isLetter)?.uppercase()

    /** Deterministic hue index matching `Face.kt` across phones. */
    fun hueIndex(name: String, paletteSize: Int = LIGHT_FACES.size): Int =
        if (paletteSize <= 0) 0 else name.codePoints().sum() % paletteSize

    /** Chooses local contact photo when present on disk, else contact initial, else none. */
    fun resolve(face: HomeGlance.Card.Face, hasLocalPicture: (String) -> Boolean): Spec {
        val picId = face.pictureId?.takeIf { it.isNotBlank() }
        if (picId != null && hasLocalPicture(picId)) {
            return Spec.LocalPicture(picId, face.isOrganization)
        }
        val name = face.name?.takeIf { it.isNotBlank() } ?: return Spec.None
        val initial = initialOf(name) ?: return Spec.None
        return Spec.Initial(initial, hueIndex(name), face.isOrganization)
    }
}

/**
 * Disk copy of the Home Screen widget's snapshot in the app's private files (excluded from backup by `no_backup.xml`).
 * Another pairing's copy is never loaded or merged, and `clear()` deletes it on unpairing. `currentPairingId` is checked
 * inside the same synchronized boundary as `clear()` so a delayed write can never recreate the cache after unpairing.
 */
class HomeGlanceStore(
    private val folder: File,
    private val currentPairingId: () -> String? = { null },
) {
    private val file = File(folder, "home-glance.json")
    private val picturesDir = File(folder, "pictures")
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    /** Local cached avatar file for `pictureId`, rejecting path-traversal characters. */
    fun pictureFile(pictureId: String): File? {
        val safe = pictureId.trim()
        if (safe.isEmpty() || safe.any { it == '/' || it == '\\' || it == '\u0000' } || safe == "." || safe == "..") {
            return null
        }
        return File(picturesDir, safe)
    }

    /** Saves a local contact avatar into the widget's private cache while `pairingId` is still active. */
    @Synchronized
    fun savePicture(pairingId: String, pictureId: String, bytes: ByteArray): Boolean {
        if (currentPairingId() != pairingId || bytes.isEmpty()) return false
        val target = pictureFile(pictureId) ?: return false
        return runCatching {
            picturesDir.mkdirs()
            target.writeBytes(bytes)
            true
        }.getOrDefault(false)
    }

    @Synchronized
    fun load(currentPairingId: String?): HomeGlance? {
        if (currentPairingId == null) return null
        val glance = runCatching { json.decodeFromString<HomeGlance>(file.readText()) }.getOrNull() ?: return null
        return glance.takeIf { it.isFrom(currentPairingId) }
    }

    /** Applies `change` to `pairingId`'s copy only while `pairingId` is still the active pairing; returns true when written. */
    @Synchronized
    fun update(pairingId: String, origin: String? = null, clientId: String? = null, change: (HomeGlance) -> HomeGlance): Boolean {
        if (currentPairingId() != pairingId) return false
        val kept = load(pairingId)
        val base = kept ?: HomeGlance(pairingId = pairingId, origin = origin, clientId = clientId)
        val next = change(base).copy(pairingId = pairingId, origin = origin ?: base.origin, clientId = clientId ?: base.clientId)
        if (!next.isWorthKeeping(kept)) return false
        val tmp = File(folder, "home-glance.json.next")
        return runCatching {
            folder.mkdirs()
            tmp.writeText(json.encodeToString(next))
            tmp.renameTo(file)
        }.onFailure { tmp.delete() }.getOrDefault(false)
    }

    @Synchronized
    fun clear() {
        runCatching { file.delete() }
        runCatching { File(folder, "home-glance.json.next").delete() }
        runCatching { picturesDir.deleteRecursively() }
    }
}
