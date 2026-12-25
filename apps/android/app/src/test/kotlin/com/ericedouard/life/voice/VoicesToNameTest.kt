package com.ericedouard.life.voice

import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CardWalk
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.Naming
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Clip
import com.ericedouard.life.answers.RequestForOwner.Option
import com.ericedouard.life.answers.RequestForOwner.VoiceGuess
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.answer
import com.ericedouard.life.cards.canShowUndo
import com.ericedouard.life.cards.openPeopleRefs
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure JVM tests for Order T6c — Voices to name (A147, A150-A152, #5252, #5284):
 * voice list & walk navigation (including newly arriving voices joining at the end and Skip),
 * owner-tap-only naming & Undo within window, connector/voice pairing isolation,
 * latest clip selection, option display labels, reach/media notes, and sure voice name display.
 */
class VoicesToNameTest {
    private val now = Instant.parse("2026-12-25T10:00:00Z")
    private val clock = HisClock(ZoneId.of("Europe/Paris"), is24Hour = true)
    private val nina = Party(ref = "person:birch", name = "Birch", kind = Party.Kind.PERSON)
    private val paul = Party(ref = "person:cedar", name = "Cedar", kind = Party.Kind.PERSON)
    private val me = Party(ref = "person:me", name = "Owner", kind = Party.Kind.PERSON)

    private fun voiceCard(
        ref: String = "voice_1",
        question: String = "Who is this?",
        subject: String? = null,
        options: List<Option> = listOf(
            Option(id = VoiceOptionID.IS_THEM, label = "Yes"),
            Option(id = VoiceOptionID.THIS_IS, label = "Someone else", takes = Option.Takes.PERSON_OR_NAME),
            Option(id = VoiceOptionID.STRANGER, label = "A stranger"),
            Option(id = VoiceOptionID.MEDIA, label = "TV or video"),
            Option(id = VoiceOptionID.NOT_RELEVANT, label = "Don't ask again"),
        ),
        clips: List<Clip> = listOf(
            Clip(
                at = now.minusSeconds(3600),
                timeZone = "Europe/Paris",
                text = "Earlier clip",
                conversation = "Morning walk",
            ),
            Clip(
                at = now.minusSeconds(600),
                timeZone = "Europe/Paris",
                text = "Latest clip",
                conversation = "Dinner at Oakridge",
            ),
        ),
        conversations: Int? = 3,
        likelyPeople: List<Party> = listOf(nina, paul),
        voiceGuesses: List<VoiceGuess> = emptyList(),
    ) = RequestForOwner(
        ref = ref,
        cardVersion = "v1",
        group = RequestForOwnerGroup.VOICE,
        title = "Voice",
        question = question,
        asker = "life",
        options = options,
        clips = clips,
        conversations = conversations,
        likelyPeople = likelyPeople,
        voiceGuesses = voiceGuesses,
        links = emptyList(),
        subject = subject,
    )

    // --- 1. Voice list & separation from PeopleRow ---

    @Test fun openVoiceRefsSeparatesVoicesFromPeopleWalk() {
        val voice = RequestThreadItem("v1", state = RequestThreadItem.State.NEEDS_YOU, isOpen = true, card = voiceCard("v1"))
        val person = RequestThreadItem(
            "p1",
            state = RequestThreadItem.State.NEEDS_YOU,
            isOpen = true,
            card = voiceCard("p1").copy(group = RequestForOwnerGroup.NAME),
        )
        val closedVoice = RequestThreadItem("v2", state = RequestThreadItem.State.SETTLED, isOpen = false, card = voiceCard("v2"))
        assertEquals(listOf("v1"), openVoiceRefs(listOf(voice, person, closedVoice)))
        assertEquals(emptyList<String>(), openVoiceRefs(listOf(voice, person, closedVoice), queuedRefs = setOf("v1")))
        assertEquals(listOf("p1"), openPeopleRefs(listOf(voice, person, closedVoice)))
    }

    @Test fun queuedVoiceStaysInspectableInOneModeAndLeavesActiveWalk() {
        val v1 = RequestThreadItem("v1", state = RequestThreadItem.State.NEEDS_YOU, isOpen = true, card = voiceCard("v1"))
        val v2 = RequestThreadItem("v2", state = RequestThreadItem.State.NEEDS_YOU, isOpen = true, card = voiceCard("v2"))
        val queuedRefs = setOf("v1")
        val openRefs = openVoiceRefs(listOf(v1, v2), queuedRefs)
        assertEquals(listOf("v2"), openRefs)

        // Single voice opened directly remains inspectable while queued so the user can Cancel.
        assertEquals(
            VoicesShowing.One("v1"),
            reconcileVoicesShowing(VoicesShowing.One("v1"), openRefs = openRefs, isQueued = { it in queuedRefs }),
        )
        // Walk advances past the queued voice to the next waiting voice.
        val walk = CardWalk.of(listOf("v1", "v2")) { true }!!
        val next = reconcileVoicesShowing(VoicesShowing.Walk(walk), openRefs = openRefs, isQueued = { it in queuedRefs }) as VoicesShowing.Walk
        assertEquals("v2", next.walk.ref)
    }

    // --- 2. Walk navigation, arrivals joining the end, Skip, and Undo restore ---

    @Test fun walkAddsNewArrivalsAtEndSkipsAndRestoresAfterUndo() {
        val initial = CardWalk.of(listOf("v1", "v2")) { true }!!
        assertEquals("1 of 2", initial.counter)

        // Newly arriving voice joins at the end without shifting the current place.
        val expanded = reconcileVoicesShowing(
            VoicesShowing.Walk(initial),
            openRefs = listOf("v1", "v2", "v3"),
            isQueued = { false },
        ) as VoicesShowing.Walk
        assertEquals("v1", expanded.walk.ref)
        assertEquals("1 of 3", expanded.walk.counter)
        assertEquals(listOf("v1", "v2", "v3"), expanded.walk.refs)

        // Skipping v1 advances to v2 without answering.
        val skipped = skipVoiceShowing(expanded, currentRef = "v1", openRefs = listOf("v1", "v2", "v3")) as VoicesShowing.Walk
        assertEquals("v2", skipped.walk.ref)
        assertEquals("2 of 3", skipped.walk.counter)

        // Skipping the last voice returns to the list.
        val pastEnd = skipVoiceShowing(
            VoicesShowing.Walk(skipped.walk.copy(at = 2)),
            currentRef = "v3",
            openRefs = listOf("v1", "v2", "v3"),
        )
        assertEquals(VoicesShowing.List, pastEnd)

        // When current voice settles, walk advances; when none remain, returns to List.
        val afterSettled = reconcileVoicesShowing(
            expanded,
            openRefs = listOf("v2", "v3"),
            isQueued = { false },
        ) as VoicesShowing.Walk
        assertEquals("v2", afterSettled.walk.ref)
        assertEquals(
            VoicesShowing.List,
            reconcileVoicesShowing(afterSettled, openRefs = emptyList(), isQueued = { false }),
        )

        // Undo restores the walk at its exact place, or reopens the single voice.
        assertEquals(expanded, restoreVoiceAfterUndo(expanded, "v1"))
        assertEquals(VoicesShowing.One("v1"), restoreVoiceAfterUndo(VoicesShowing.One("v1"), "v1"))
    }

    // --- 3. Latest clip selection, display labels, guess reason, reach & media note ---

    @Test fun guessedVoiceUsesPrimaryFillLatestClipAndSureNameMark() {
        val card = voiceCard(
            subject = nina.ref,
            voiceGuesses = listOf(VoiceGuess(person = nina, why = "Matched dinner recording")),
        )
        assertEquals(1, card.latestVoiceClipIndex)
        assertEquals("Latest clip", card.latestVoiceClip?.text)
        assertEquals("Birch?", card.voiceListRowTitle)
        assertTrue(card.isVoiceListRowGuess)
        assertEquals("Matched dinner recording", card.voiceGuessReason)
        assertEquals("Yes, it’s Birch", card.voiceDisplayLabel(card.options[0], isPrimary = true))
        assertEquals("Someone else", card.voiceDisplayLabel(card.options[1], isPrimary = false))
        assertEquals("A stranger", card.voiceDisplayLabel(card.options[2], isPrimary = false))
        assertEquals("TV or video", card.voiceDisplayLabel(card.options[3], isPrimary = false))
        assertEquals("Don’t ask again", card.voiceDisplayLabel(card.options[4], isPrimary = false))
        assertEquals("Birch", card.voiceToastTitle(VoiceOptionID.IS_THEM))
        assertEquals("Marked as TV or video", card.voiceToastTitle(VoiceOptionID.MEDIA))
        assertEquals("Marked as a stranger", card.voiceToastTitle(VoiceOptionID.STRANGER))
        assertEquals("Won’t ask again", card.voiceToastTitle(VoiceOptionID.NOT_RELEVANT))
        assertEquals("Names Birch in 3 conversations", card.voiceReachLine)
        assertEquals("“TV or video” removes this speech from your conversations", card.voiceMediaNote)
        assertNotNull(card.voiceGuessedOption)
    }

    @Test fun unguessedVoiceNeverFillsPrimaryOrLeaksStaleReason() {
        val card = voiceCard(
            subject = null,
            options = listOf(
                Option(id = VoiceOptionID.THIS_IS, label = "This is…", takes = Option.Takes.PERSON_OR_NAME),
                Option(id = VoiceOptionID.STRANGER, label = "A stranger"),
                Option(id = VoiceOptionID.MEDIA, label = "TV or video"),
            ),
            voiceGuesses = listOf(VoiceGuess(person = nina, why = "Stale guess")),
        )
        assertNull(card.voiceGuessedOption)
        assertNull(card.voiceGuessReason)
        assertFalse(card.isVoiceListRowGuess)
        assertEquals("Dinner at Oakridge", card.voiceListRowTitle)
        assertEquals(listOf("person:me", "person:birch", "person:cedar"), card.voiceQuickCandidates().map { it.ref })
        assertEquals("“Latest clip”", voiceListRowDetail(card, clock, now))
        assertEquals("today at 10:50", voiceHeardWhen(card.latestVoiceClip!!, clock, now))
    }

    @Test fun ownerGuessAndMediaPrimaryLabelsMatchSwiftRules() {
        val ownerGuess = voiceCard(subject = me.ref, likelyPeople = listOf(me))
        assertEquals("You?", ownerGuess.voiceListRowTitle)
        assertEquals("Yes, it’s me", ownerGuess.voiceDisplayLabel(ownerGuess.options[0], isPrimary = true))
        assertEquals("You", ownerGuess.voiceToastTitle(VoiceOptionID.IS_THEM))
        assertEquals("Names you in 3 conversations", ownerGuess.voiceReachLine)

        val mediaGuess = voiceCard(
            options = listOf(
                Option(id = VoiceOptionID.MEDIA, label = "TV or video"),
                Option(id = VoiceOptionID.STRANGER, label = "A stranger"),
            ),
        )
        assertEquals("TV or video?", mediaGuess.voiceListRowTitle)
        assertTrue(mediaGuess.isVoiceListRowGuess)
        assertEquals("Yes, TV or video", mediaGuess.voiceDisplayLabel(mediaGuess.options[0], isPrimary = true))
        assertEquals("Removes this speech from your conversations", mediaGuess.voiceReachLine)
        assertNull(mediaGuess.voiceMediaNote)
    }

    // --- 4. Owner-tap-only naming, Undo window, and pairing isolation ---

    @Test fun namedVoicesRecordsOnlyAcceptedVoiceAnswersForbidsNonVoiceAndIsolatesPairings() {
        val store = NamedVoices()
        val voice = voiceCard("v1")
        val nonVoice = voice.copy(ref = "p1", group = RequestForOwnerGroup.NAME)

        // Null pairing or non-voice card never records.
        assertFalse(store.record(voice, "Birch", expectedPairingId = null))
        assertFalse(store.record(nonVoice, "Birch", expectedPairingId = "pair-1"))
        assertFalse(store.record(voice, "   ", expectedPairingId = "pair-1"))
        assertTrue(store.all.isEmpty())

        // Explicit answer recorded under pair-1; hidden while still open.
        assertTrue(store.record(voice, "Birch", expectedPairingId = "pair-1"))
        assertTrue(store.visible(openRefs = listOf("v1")).isEmpty())
        assertEquals(listOf("v1"), store.visible(openRefs = emptyList()).map { it.ref })

        // Undo removes the named voice cleanly and server Undo request carries no cardVersion.
        store.forget("v1")
        assertTrue(store.all.isEmpty())
        val undoReq = AnswerRequest.undoing("v1")
        assertTrue(undoReq.isUndo)
        assertNull(undoReq.cardVersion)

        // Undo is offered when server sends undo window metadata.
        val closedWithUndo = RequestThreadItem(
            ref = "v1",
            state = RequestThreadItem.State.SETTLED,
            isOpen = false,
            closed = RequestThreadItem.Closed(undo = RequestThreadItem.Closed.Undo(line = "Undo naming")),
        )
        assertTrue(canShowUndo(closedWithUndo))

        // Re-pairing clears entries from the previous pairing immediately.
        assertTrue(store.record(voice, "Birch", expectedPairingId = "pair-1"))
        assertEquals(1, store.all.size)
        store.syncPairing("pair-2")
        assertTrue(store.all.isEmpty())

        // Person and new-name answer requests carry explicit cardVersion.
        val byPerson = voice.answer(Naming.Person(paul.ref))!!
        assertEquals("person:cedar", byPerson.person)
        assertEquals("v1", byPerson.cardVersion)
        val byNewName = voice.answer(Naming.Name("Maple"))!!
        assertEquals("Maple", byNewName.name)
        assertEquals("v1", byNewName.cardVersion)
    }
}
