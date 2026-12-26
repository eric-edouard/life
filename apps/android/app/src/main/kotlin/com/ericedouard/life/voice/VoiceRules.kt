package com.ericedouard.life.voice

import androidx.compose.runtime.mutableStateListOf
import com.ericedouard.life.answers.CardWalk
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Clip
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.filled
import com.ericedouard.life.answers.namingOption
import com.ericedouard.life.answers.suggestedParty
import com.ericedouard.life.messaging.TimedWords
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Wire option IDs sent for voice naming requests (`RequestForOwner.VoiceOptionID` in Swift). */
object VoiceOptionID {
    const val IS_THEM = "is-them"
    const val THIS_IS = "this-is"
    const val STRANGER = "not-anyone-i-know"
    const val MEDIA = "media"
    const val DIFFERENT_PEOPLE = "different-people"
    const val NOT_RELEVANT = "not-relevant"
}

/** Max characters kept per clip on a voice naming card (matches iOS `VoicesFullScreenContent.clipTrimLimit`). */
const val VOICE_CLIP_TRIM_LIMIT = 220

/** One clip of a voice card, keyed by its original index on the card so taking one out never makes another look new. */
data class VoiceMoment(
    val id: Int,
    val clip: Clip,
)

/** The voice keys the owner took out of one card, in the order they were taken out; scoped strictly to `ref`. */
data class TakenOutVoices(
    val ref: String? = null,
    val voices: List<String> = emptyList(),
)

/** A voice answered by the owner since the app started, scoped to one connector `pairingId`. */
data class NamedVoice(
    val ref: String,
    val who: String,
    val heard: Clip?,
)

/**
 * In-memory list of voices the owner answered during this session, scoped to one connector `pairingId`.
 * Never records an entry before Life accepts (or queues) the owner's tap, and clears immediately on re-pairing.
 */
class NamedVoices {
    private var pairingId: String? = null
    private val entries = mutableStateListOf<NamedVoice>()

    /** All entries currently held for the active pairing, oldest first. */
    val all: List<NamedVoice> get() = entries.toList()

    /** Ensures held entries belong to `activePairingId`; clears immediately when re-paired or unpaired. */
    fun syncPairing(activePairingId: String?) {
        if (activePairingId != pairingId) {
            pairingId = activePairingId
            entries.clear()
        }
    }

    /** Records an accepted or queued voice answer strictly for `expectedPairingId` and `RequestForOwnerGroup.VOICE`. */
    fun record(card: RequestForOwner, who: String?, expectedPairingId: String?): Boolean {
        if (expectedPairingId == null || card.group != RequestForOwnerGroup.VOICE) return false
        val label = who?.trim()?.ifEmpty { null } ?: return false
        syncPairing(expectedPairingId)
        entries.removeAll { it.ref == card.ref }
        entries.add(NamedVoice(ref = card.ref, who = label, heard = card.latestVoiceClip))
        return true
    }

    /** Removes a voice (e.g. after cancelling a queued offline answer). */
    fun forget(ref: String) {
        entries.removeAll { it.ref == ref }
    }

    /** Drops every remembered voice (unpair / sign-out). */
    fun clear() {
        pairingId = null
        entries.clear()
    }

    /** Remembered voices that are no longer open in `openRefs`. */
    fun visible(openRefs: Collection<String>): List<NamedVoice> {
        val open = openRefs.toSet()
        return entries.filter { it.ref !in open }
    }
}

/** Open voice-naming cards eligible for `VoicesRow` and `VoicesPage` (row A147), excluding offline-queued refs. */
fun openVoiceRefs(cards: List<RequestThreadItem>, queuedRefs: Set<String> = emptySet()): List<String> =
    cards.filter { it.isAnswerable && it.card?.group == RequestForOwnerGroup.VOICE && it.ref !in queuedRefs }.map { it.ref }

/** Builds the initial direct-to-deck `CardWalk` from `openRefs`, placing `initialRef` first when present. */
fun makeInitialVoiceWalk(openRefs: List<String>, initialRef: String? = null): CardWalk? {
    if (openRefs.isEmpty()) return null
    val ordered = if (initialRef != null && initialRef in openRefs) {
        listOf(initialRef) + openRefs.filter { it != initialRef }
    } else {
        openRefs
    }
    return CardWalk.of(ordered) { true }
}

/**
 * Reconciles the direct-to-deck walk when `openRefs` change:
 * newly arrived voices join at the end, answered voices advance to the next open voice,
 * and an empty deck becomes `null` (showing the settled state).
 */
fun reconcileVoiceWalk(
    walk: CardWalk?,
    openRefs: List<String>,
    initialRef: String? = null,
): CardWalk? = when {
    walk != null -> {
        val updated = walk.adding(openRefs)
        if (updated.ref in openRefs) updated else updated.next { it in openRefs }
    }
    openRefs.isNotEmpty() -> makeInitialVoiceWalk(openRefs, initialRef)
    else -> null
}

/** Skips `currentRef` without answering: advances to the next waiting voice, or `null` past the end of the deck. */
fun skipVoiceWalk(walk: CardWalk?, currentRef: String, openRefs: List<String>): CardWalk? =
    walk?.next { it != currentRef && it in openRefs }

/** Compact header counter (`1 of N`) shown only when more than one voice is waiting. */
fun voiceDeckCounter(walk: CardWalk?, openRefs: List<String>): String? =
    if (walk != null && openRefs.size > 1) walk.counter else null

/** Index of the latest clip on a voice card by `at` instant (`0` when empty). */
val RequestForOwner.latestVoiceClipIndex: Int
    get() = clips.indices.maxByOrNull { clips[it].at?.toEpochMilli() ?: Long.MIN_VALUE } ?: 0

/** Latest clip on a voice card by `at` instant. */
val RequestForOwner.latestVoiceClip: Clip?
    get() = clips.getOrNull(latestVoiceClipIndex)

/**
 * Cuts a clip to about `limit` UTF-16 characters of whole words, playing only to the last kept word's end;
 * stays whole when it already fits. Matches iOS `RequestForOwner.Clip.trimmed(to:)`.
 */
fun Clip.trimmed(limit: Int = VOICE_CLIP_TRIM_LIMIT): Clip {
    if (text.length <= limit) return this
    val wordList = words
    val ranges = wordList?.let { TimedWords.ranges(it, text) }
    if (wordList == null || ranges.isNullOrEmpty()) {
        val prefix = text.take(limit)
        val cut = prefix.lastIndexOf(' ').takeIf { it > 0 }?.let { prefix.substring(0, it) } ?: prefix
        return copy(text = cut, words = null)
    }
    val kept = maxOf(1, ranges.takeWhile { it.last + 1 <= limit }.size)
    val end = ranges[kept - 1].last + 1
    val shorter = audio?.let { clip ->
        val endMs = wordList[kept - 1].getOrNull(1) ?: return@let clip
        clip.copy(end = clip.start + endMs / 1000.0)
    }
    return copy(text = text.substring(0, end), audio = shorter, words = wordList.take(kept))
}

/**
 * Moments of a voice card ordered newest clip first so `1 / N` is always the most recent moment.
 * Each keeps its original index on the card as its `id`.
 */
fun RequestForOwner.voiceMoments(trimLimit: Int = VOICE_CLIP_TRIM_LIMIT): List<VoiceMoment> {
    if (clips.isEmpty()) return emptyList()
    val latest = latestVoiceClipIndex
    val all = clips.mapIndexed { index, clip -> VoiceMoment(id = index, clip = clip.trimmed(trimLimit)) }
    return all.filter { it.id == latest } + all.filter { it.id != latest }
}

/** Life's reason for its voice guess, shown only when a person is actually suggested (`suggestedParty != null`). */
val RequestForOwner.voiceGuessReason: String?
    get() {
        val guess = suggestedParty ?: return null
        return voiceGuesses.firstOrNull { it.person.ref == guess.ref }?.why?.trim()?.ifEmpty { null }
    }

/** The option Life fills as primary on a voice card: never filled on unguessed "Who is this?" cards (`takes != null`). */
val RequestForOwner.voiceGuessedOption: Option?
    get() = if (group == RequestForOwnerGroup.VOICE) filled?.takeIf { it.takes == null } else null

/**
 * The voices of `taken` that are out: empty once no clip would be left, so an answer always has a voice to go to.
 * Matches iOS `RequestForOwner.voicesLeftOut(_:)`.
 */
fun RequestForOwner.voicesLeftOut(taken: List<String>): List<String> =
    if (clips.any { !it.isOf(taken) }) taken else emptyList()

/**
 * Whether the owner can take `clip`'s voice out as someone else's: Life can tell it from a voice that stays.
 * Clips of one recording's speaker share a `voiceKey`, named or left out together.
 * Matches iOS `RequestForOwner.canTakeOut(_:leftOut:)`.
 */
fun RequestForOwner.canTakeOut(clip: Clip, leftOut: List<String>): Boolean {
    val key = clip.voiceKey ?: return false
    if (key in leftOut) return false
    return voicesLeftOut(leftOut + key).isNotEmpty()
}

/** Whether any clip on the card can be taken out as a distinct voice (more than one distinct `voiceKey`). */
fun RequestForOwner.hasTakeOut(): Boolean = clips.any { canTakeOut(it, emptyList()) }

/**
 * Takes `moment`'s voice out of the kept clips on `card`, returning the updated `TakenOutVoices`
 * and the clamped pager index for the remaining kept moments (or `null` if it cannot be taken out).
 */
fun takeOutVoiceMoment(
    card: RequestForOwner,
    moment: VoiceMoment,
    currentOut: List<String>,
): Pair<TakenOutVoices, Int>? {
    val voice = moment.clip.voiceKey ?: return null
    if (!card.canTakeOut(moment.clip, currentOut)) return null
    val before = card.voiceMoments().filter { !it.clip.isOf(currentOut) }
    val staying = before.filter { !it.clip.isOf(listOf(voice)) }
    if (staying.isEmpty()) return null
    val place = before.takeWhile { it.id != moment.id }.count { !it.clip.isOf(listOf(voice)) }
    val nextOut = currentOut + voice
    return TakenOutVoices(ref = card.ref, voices = nextOut) to minOf(place, staying.lastIndex)
}

/**
 * Puts back the voice taken out last on `card`, returning the updated `TakenOutVoices`
 * and the pager index of the restored moment (or `null` if nothing is left out).
 */
fun putBackLastVoiceMoment(
    card: RequestForOwner,
    currentOut: List<String>,
): Pair<TakenOutVoices, Int>? {
    if (currentOut.isEmpty()) return null
    val restoredVoice = currentOut.last()
    val remainingOut = currentOut.dropLast(1)
    val kept = card.voiceMoments().filter { !it.clip.isOf(remainingOut) }
    val index = kept.indexOfFirst { it.clip.isOf(listOf(restoredVoice)) }.takeIf { it >= 0 } ?: 0
    return TakenOutVoices(ref = card.ref, voices = remainingOut) to index
}

/**
 * The card's question, updated for the remaining kept clips once some are left out
 * (e.g. `"Are the other 2 Leo?"`, `"Is the other one Leo?"`, `"Who are the other 2?"`).
 * Matches iOS `RequestForOwner.voiceQuestion(keptCount:totalCount:)`.
 */
fun RequestForOwner.voiceQuestion(keptCount: Int, totalCount: Int): String {
    if (keptCount <= 0 || keptCount >= totalCount) return question.ifBlank { "Who is this?" }
    val isOne = keptCount == 1
    val others = if (isOne) "Is the other one" else "Are the other $keptCount"
    when (voiceGuessedOption?.id) {
        VoiceOptionID.IS_THEM -> suggestedParty?.let { guess ->
            return "$others ${if (guess.isOwner) "you" else guess.name}?"
        }
        VoiceOptionID.MEDIA -> return "$others TV or video?"
        VoiceOptionID.STRANGER -> return if (isOne) "$others a stranger?" else "$others from a stranger?"
    }
    return if (isOne) "Who is the other one?" else "Who are the other $keptCount?"
}

/**
 * Button copy for a voice option keyed strictly on wire option ID.
 * `keptCount`: how many clips its Yes is for once some are left out; `null` for the whole card.
 * Matches iOS `RequestForOwner.voiceDisplayLabel(for:isPrimary:keptCount:)`.
 */
fun RequestForOwner.voiceDisplayLabel(option: Option, isPrimary: Boolean, keptCount: Int? = null): String = when (option.id) {
    VoiceOptionID.IS_THEM -> suggestedParty?.let { guess ->
        if (keptCount != null && keptCount > 1) {
            val quantifier = if (keptCount == 2) "both" else "all"
            "Yes, $quantifier ${if (guess.isOwner) "me" else guess.name}"
        } else {
            if (guess.isOwner) "Yes, it’s me" else "Yes, it’s ${guess.name}"
        }
    } ?: option.label
    VoiceOptionID.THIS_IS -> "Someone else"
    VoiceOptionID.STRANGER -> if (isPrimary) "Yes, a stranger" else "A stranger"
    VoiceOptionID.MEDIA -> if (isPrimary) "Yes, TV or video" else "TV or video"
    VoiceOptionID.DIFFERENT_PEOPLE -> "Different people"
    VoiceOptionID.NOT_RELEVANT -> "Don’t ask again"
    else -> option.label
}

/**
 * Quiet secondary options shown under the primary pill (or under likely people chips).
 * Hides `different-people` when per-clip `"Different voice"` take-out is available, keeping it as the fallback
 * when all clips share one `voiceKey` (or lack `voiceKey`). Also hides duplicate `"Someone else"` (`this-is`)
 * on unguessed cards where the `"+ Name someone"` chip sits right beside likely people.
 */
fun RequestForOwner.voiceSecondaryOptions(): List<Option> {
    val guessed = voiceGuessedOption
    val supportsTakeOut = hasTakeOut()
    return options.filter { option ->
        when {
            option == guessed -> false
            supportsTakeOut && option.id == VoiceOptionID.DIFFERENT_PEOPLE -> false
            guessed == null && option.id == VoiceOptionID.THIS_IS -> false
            else -> true
        }
    }
}

/** Compact conversation count for the voice card's single subtitle line ("3 conversations"), or null when absent. */
val RequestForOwner.voiceConversationCountLine: String?
    get() {
        if (group != RequestForOwnerGroup.VOICE) return null
        val count = conversations ?: return null
        if (count <= 0) return null
        return if (count == 1) "1 conversation" else "$count conversations"
    }

/** Human time phrase for a voice clip ("Today at 16:24" or "Wed at 16:24") in the clip's own time zone. */
fun voiceHeardWhen(clip: Clip, clock: HisClock, now: Instant): String? {
    val at = clip.at ?: return null
    val zoned = clock.at(clip.timeZone)
    val day = if (at.atZone(zoned.zone).toLocalDate() == now.atZone(zoned.zone).toLocalDate()) {
        "Today"
    } else {
        DateTimeFormatter.ofPattern("EEE", Locale.ENGLISH).withZone(zoned.zone).format(at)
    }
    return "$day at ${zoned.time(at)}"
}

/** Single quiet context line: "Cedar Roasters · 3 conversations · Today at 16:24". */
fun voiceContextSubtitle(card: RequestForOwner, clock: HisClock, now: Instant): String {
    val latest = card.latestVoiceClip
    val whenPart = latest?.let { voiceHeardWhen(it, clock, now) }
    return listOfNotNull(
        latest?.conversation?.trim()?.ifEmpty { null },
        card.voiceConversationCountLine,
        whenPart,
    ).joinToString(" · ")
}

/** Quick candidate chips shown on unguessed voice cards: owner first, then up to 5 likely non-owner people. */
fun RequestForOwner.voiceQuickCandidates(): List<Party> {
    if (voiceGuessedOption != null || namingOption == null) return emptyList()
    val owner = Party(ref = "person:me", name = "You", kind = Party.Kind.PERSON)
    return listOf(owner) + likelyPeople.filter { !it.isOwner }.distinctBy { it.ref }.take(5)
}
