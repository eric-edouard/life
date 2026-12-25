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
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Wire option IDs sent for voice naming requests (`RequestForOwner.VoiceOptionID` in Swift). */
object VoiceOptionID {
    const val IS_THEM = "is-them"
    const val THIS_IS = "this-is"
    const val STRANGER = "not-anyone-i-know"
    const val MEDIA = "media"
    const val NOT_RELEVANT = "not-relevant"
}

/** A voice answered by the owner since the app started, shown under "Named just now" on the Voices list. */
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

    /** Removes a voice (e.g. after Undo or cancelling a queued offline answer). */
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

/** Open voice-naming cards eligible for `VoicesRow` and `VoicesPage` (row A147). */
fun openVoiceRefs(cards: List<RequestThreadItem>): List<String> =
    cards.filter { it.isAnswerable && it.card?.group == RequestForOwnerGroup.VOICE }.map { it.ref }

/** Index of the latest clip on a voice card by `at` instant (`0` when empty). */
val RequestForOwner.latestVoiceClipIndex: Int
    get() = clips.indices.maxByOrNull { clips[it].at?.toEpochMilli() ?: Long.MIN_VALUE } ?: 0

/** Latest clip on a voice card by `at` instant, matching the clip `VoicesList` plays. */
val RequestForOwner.latestVoiceClip: Clip?
    get() = clips.getOrNull(latestVoiceClipIndex)

/** Life's reason for its voice guess, shown only when a person is actually suggested (`suggestedParty != null`). */
val RequestForOwner.voiceGuessReason: String?
    get() {
        val guess = suggestedParty ?: return null
        return voiceGuesses.firstOrNull { it.person.ref == guess.ref }?.why?.trim()?.ifEmpty { null }
    }

/** The option Life fills as primary on a voice card: never filled on unguessed "Who is this?" cards (`takes != null`). */
val RequestForOwner.voiceGuessedOption: Option?
    get() = if (group == RequestForOwnerGroup.VOICE) filled?.takeIf { it.takes == null } else null

/** Button copy for a voice option keyed strictly on wire option ID. */
fun RequestForOwner.voiceDisplayLabel(option: Option, isPrimary: Boolean): String = when (option.id) {
    VoiceOptionID.IS_THEM -> suggestedParty?.let { if (it.isOwner) "Yes, it’s me" else "Yes, it’s ${it.name}" } ?: option.label
    VoiceOptionID.THIS_IS -> "Someone else"
    VoiceOptionID.STRANGER -> if (isPrimary) "Yes, a stranger" else "A stranger"
    VoiceOptionID.MEDIA -> if (isPrimary) "Yes, TV or video" else "TV or video"
    VoiceOptionID.NOT_RELEVANT -> "Don’t ask again"
    else -> option.label
}

/** Confirmation toast title for a voice answer keyed strictly on wire option ID. */
fun RequestForOwner.voiceToastTitle(optionId: String): String? = when (optionId) {
    VoiceOptionID.IS_THEM -> suggestedParty?.let { if (it.isOwner) "You" else it.name }
    VoiceOptionID.STRANGER -> "Marked as a stranger"
    VoiceOptionID.MEDIA -> "Marked as TV or video"
    VoiceOptionID.NOT_RELEVANT -> "Won’t ask again"
    else -> null
}

/** Reach line above voice answers, or removal warning when Life guesses "TV or video". */
val RequestForOwner.voiceReachLine: String?
    get() {
        if (group != RequestForOwnerGroup.VOICE) return null
        if (voiceGuessedOption?.id == VoiceOptionID.MEDIA) return "Removes this speech from your conversations"
        val count = conversations ?: return null
        if (count <= 0) return null
        val unit = if (count == 1) "1 conversation" else "$count conversations"
        val guess = suggestedParty
        return when {
            guess == null -> "Names them in $unit"
            guess.isOwner -> "Names you in $unit"
            else -> "Names ${guess.name} in $unit"
        }
    }

/** Visible note explaining what "TV or video" does when offered as a quiet secondary option. */
val RequestForOwner.voiceMediaNote: String?
    get() = if (
        group == RequestForOwnerGroup.VOICE &&
        voiceGuessedOption?.id != VoiceOptionID.MEDIA &&
        options.any { it.id == VoiceOptionID.MEDIA }
    ) {
        "“TV or video” removes this speech from your conversations"
    } else {
        null
    }

/** Concise row title for the Voices list (`Sam?`, `You?`, `TV or video?`, `A stranger?`, or conversation title). */
val RequestForOwner.voiceListRowTitle: String
    get() {
        suggestedParty?.let { return if (it.isOwner) "You?" else "${it.name}?" }
        if (voiceGuessedOption?.id == VoiceOptionID.MEDIA) return "TV or video?"
        if (voiceGuessedOption?.id == VoiceOptionID.STRANGER) return "A stranger?"
        latestVoiceClip?.conversation?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
        return if (question.isBlank()) "Who is this?" else question
    }

/** Whether the Voices list row title represents Life's guess (drawn in `Brand.ai`). */
val RequestForOwner.isVoiceListRowGuess: Boolean
    get() = suggestedParty != null ||
        voiceGuessedOption?.id == VoiceOptionID.MEDIA ||
        voiceGuessedOption?.id == VoiceOptionID.STRANGER

/** Marks a sure voice name attributed by Life rather than confirmed by the owner (`#5284`). */
fun sureVoiceLabel(name: String, isNamedByLife: Boolean): String =
    if (isNamedByLife) "$name (Life)" else name

/** Human time phrase for a voice clip ("today at 16:24" or "Wed at 16:24") in the clip's own time zone. */
fun voiceHeardWhen(clip: Clip, clock: HisClock, now: Instant): String? {
    val at = clip.at ?: return null
    val zoned = clock.at(clip.timeZone)
    val day = if (at.atZone(zoned.zone).toLocalDate() == now.atZone(zoned.zone).toLocalDate()) {
        "today"
    } else {
        DateTimeFormatter.ofPattern("EEE", Locale.ENGLISH).withZone(zoned.zone).format(at)
    }
    return "$day at ${zoned.time(at)}"
}

/** Header line under a voice question ("Dinner at Paul's · Heard Wed at 16:24"). */
fun voiceHeardLine(card: RequestForOwner, clock: HisClock, now: Instant): String {
    val latest = card.latestVoiceClip
    val whenPart = latest?.let { voiceHeardWhen(it, clock, now) }?.let { "Heard $it" } ?: "Heard"
    return listOfNotNull(latest?.conversation?.trim()?.ifEmpty { null }, whenPart).joinToString(" · ")
}

/** Conversation and time when the row title is a guess, else quote or time. */
fun voiceListRowDetail(card: RequestForOwner, clock: HisClock, now: Instant): String? {
    val latest = card.latestVoiceClip
    if (card.isVoiceListRowGuess) {
        return listOfNotNull(
            latest?.conversation?.trim()?.ifEmpty { null },
            latest?.let { voiceHeardWhen(it, clock, now) },
        ).joinToString(" · ").ifEmpty { null }
    }
    val text = latest?.text?.trim().orEmpty()
    if (text.isNotEmpty()) return "“$text”"
    return latest?.let { voiceHeardWhen(it, clock, now) }
}

/** Quick candidate chips shown on unguessed voice cards: owner first, then up to 5 likely non-owner people. */
fun RequestForOwner.voiceQuickCandidates(): List<Party> {
    if (voiceGuessedOption != null || namingOption == null) return emptyList()
    val owner = Party(ref = "person:me", name = "You", kind = Party.Kind.PERSON)
    return listOf(owner) + likelyPeople.filter { !it.isOwner }.distinctBy { it.ref }.take(5)
}

/** What `VoicesPage` shows now: the list, one chosen voice, or a sequential `CardWalk`. */
sealed interface VoicesShowing {
    data object List : VoicesShowing
    data class One(val ref: String) : VoicesShowing
    data class Walk(val walk: CardWalk) : VoicesShowing
}

/** Reconciles `VoicesShowing` when waiting voice refs change: newly arrived voices join the end of an active walk. */
fun reconcileVoicesShowing(
    current: VoicesShowing,
    openRefs: List<String>,
    isQueued: (String) -> Boolean,
): VoicesShowing = when (current) {
    VoicesShowing.List -> VoicesShowing.List
    is VoicesShowing.One -> if (current.ref in openRefs || isQueued(current.ref)) current else VoicesShowing.List
    is VoicesShowing.Walk -> {
        val updated = current.walk.adding(openRefs)
        when {
            updated.ref in openRefs -> VoicesShowing.Walk(updated)
            else -> updated.next { it in openRefs }?.let(VoicesShowing::Walk) ?: VoicesShowing.List
        }
    }
}

/** Skips `currentRef` without answering: advances to the next waiting voice in a walk, else returns to the list. */
fun skipVoiceShowing(
    current: VoicesShowing,
    currentRef: String,
    openRefs: List<String>,
): VoicesShowing = when (current) {
    is VoicesShowing.Walk -> current.walk.next { it != currentRef && it in openRefs }?.let(VoicesShowing::Walk) ?: VoicesShowing.List
    VoicesShowing.List, is VoicesShowing.One -> VoicesShowing.List
}

/** Restores the screen after Undo: resumes the walk or reopens the single voice. */
fun restoreVoiceAfterUndo(previous: VoicesShowing, ref: String): VoicesShowing = when (previous) {
    is VoicesShowing.Walk -> previous
    VoicesShowing.List, is VoicesShowing.One -> VoicesShowing.One(ref)
}
