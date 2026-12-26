package com.ericedouard.life.voice

import com.ericedouard.life.answers.AnswerRequest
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
 * Pure JVM tests for direct-to-deck Voice Naming Flow (#12):
 * - Direct-to-deck ordering, `initialRef` placement, arrivals joining at end, Skip, and compact counter
 * - Mixed-speaker `TakenOutVoices`, `canTakeOut`, `takeOutVoiceMoment`, `putBackLastVoiceMoment`
 * - Dynamic kept-clips question and primary button copy (`"Are the other 2 Birch?"`, `"Yes, both Birch"`)
 * - Single-`voiceKey` fallback keeping `VoiceOptionID.DIFFERENT_PEOPLE`
 * - Latest clip ordering, clip trimming, context subtitle, and `NamedVoices` pairing isolation
 */
class VoicesToNameTest {
    private val now = Instant.parse("2026-12-25T10:00:00Z")
    private val clock = HisClock(ZoneId.of("Europe/Paris"), is24Hour = true)
    private val birch = Party(ref = "person:birch", name = "Birch", kind = Party.Kind.PERSON)
    private val cedar = Party(ref = "person:cedar", name = "Cedar", kind = Party.Kind.PERSON)
    private val me = Party(ref = "person:me", name = "Owner", kind = Party.Kind.PERSON)

    private fun voiceCard(
        ref: String = "voice_1",
        question: String = "Is this Birch?",
        subject: String? = null,
        options: List<Option> = listOf(
            Option(id = VoiceOptionID.IS_THEM, label = "Yes"),
            Option(id = VoiceOptionID.THIS_IS, label = "Someone else", takes = Option.Takes.PERSON_OR_NAME),
            Option(id = VoiceOptionID.STRANGER, label = "A stranger"),
            Option(id = VoiceOptionID.MEDIA, label = "TV or video"),
            Option(id = VoiceOptionID.DIFFERENT_PEOPLE, label = "Different people"),
            Option(id = VoiceOptionID.NOT_RELEVANT, label = "Don’t ask again"),
        ),
        clips: List<Clip> = listOf(
            Clip(
                at = now.minusSeconds(3600),
                timeZone = "Europe/Paris",
                text = "Earlier clip",
                conversation = "Morning walk",
                voiceKey = "job-1 SPEAKER_00",
            ),
            Clip(
                at = now.minusSeconds(600),
                timeZone = "Europe/Paris",
                text = "Latest clip",
                conversation = "Dinner at Oakridge",
                voiceKey = "job-2 SPEAKER_01",
            ),
        ),
        conversations: Int? = 3,
        likelyPeople: List<Party> = listOf(birch, cedar),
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

    // --- 1. Direct-to-deck ordering, reconciliation, Skip & counter ---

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

    @Test fun directToDeckOpensFirstVoiceHonorsInitialRefReconcilesAndSkips() {
        // Empty deck returns null (settled view).
        assertNull(makeInitialVoiceWalk(emptyList()))

        // Default opens straight into the first open voice.
        val defaultWalk = makeInitialVoiceWalk(listOf("v1", "v2"))!!
        assertEquals("v1", defaultWalk.ref)
        assertEquals("1 of 2", voiceDeckCounter(defaultWalk, listOf("v1", "v2")))
        assertNull(voiceDeckCounter(makeInitialVoiceWalk(listOf("v1")), listOf("v1")))

        // Deep-linked initialRef moves to the front of the deck.
        val seeded = makeInitialVoiceWalk(listOf("v1", "v2", "v3"), initialRef = "v2")!!
        assertEquals(listOf("v2", "v1", "v3"), seeded.refs)
        assertEquals("v2", seeded.ref)
        assertEquals("1 of 3", seeded.counter)

        // Newly arriving voice joins at the end without shifting the current place.
        val expanded = reconcileVoiceWalk(defaultWalk, openRefs = listOf("v1", "v2", "v3"))!!
        assertEquals("v1", expanded.ref)
        assertEquals("1 of 3", expanded.counter)
        assertEquals(listOf("v1", "v2", "v3"), expanded.refs)

        // Skipping v1 advances to v2; skipping past the end returns null (settled state).
        val skipped = skipVoiceWalk(expanded, currentRef = "v1", openRefs = listOf("v1", "v2", "v3"))!!
        assertEquals("v2", skipped.ref)
        assertEquals("2 of 3", skipped.counter)
        assertNull(skipVoiceWalk(skipped.copy(at = 2), currentRef = "v3", openRefs = listOf("v1", "v2", "v3")))

        // Settling current voice advances; empty openRefs settles to null.
        val afterSettled = reconcileVoiceWalk(expanded, openRefs = listOf("v2", "v3"))!!
        assertEquals("v2", afterSettled.ref)
        assertNull(reconcileVoiceWalk(afterSettled, openRefs = emptyList()))
    }

    // --- 2. Mixed-speaker TakenOutVoices, take out, put back, and fallback ---

    @Test fun mixedSpeakerTakeOutPutBackAndExcludeVoicesAnswer() {
        val clips = listOf(
            Clip(at = now.minusSeconds(1800), timeZone = "Europe/Paris", text = "Clip A", voiceKey = "job-1 SPEAKER_00"),
            Clip(at = now.minusSeconds(1200), timeZone = "Europe/Paris", text = "Clip B", voiceKey = "job-2 SPEAKER_01"),
            Clip(at = now.minusSeconds(600), timeZone = "Europe/Paris", text = "Clip C", voiceKey = "job-3 SPEAKER_02"),
        )
        val card = voiceCard(subject = birch.ref, clips = clips)

        // Moments are newest-first: index 2 ("Clip C"), then 0 ("Clip A"), then 1 ("Clip B").
        val moments = card.voiceMoments()
        assertEquals(listOf(2, 0, 1), moments.map { it.id })
        assertTrue(card.hasTakeOut())
        assertTrue(card.canTakeOut(clips[0], emptyList()))
        assertTrue(card.canTakeOut(clips[2], emptyList()))

        // Taking out 1 of 3 clips leaves 2 kept clips and updates question & primary button.
        val (taken1, nextIdx1) = takeOutVoiceMoment(card, moments[0], emptyList())!!
        assertEquals(listOf("job-3 SPEAKER_02"), taken1.voices)
        assertEquals(0, nextIdx1)
        assertEquals("Are the other 2 Birch?", card.voiceQuestion(keptCount = 2, totalCount = 3))
        assertEquals("Yes, both Birch", card.voiceDisplayLabel(card.options[0], isPrimary = true, keptCount = 2))

        // Taking out a second clip leaves 1 kept clip; cannot take out the last remaining voice.
        val remainingMoments = moments.filter { !it.clip.isOf(taken1.voices) }
        val (taken2, nextIdx2) = takeOutVoiceMoment(card, remainingMoments[1], taken1.voices)!!
        assertEquals(listOf("job-3 SPEAKER_02", "job-2 SPEAKER_01"), taken2.voices)
        assertEquals(0, nextIdx2)
        assertFalse(card.canTakeOut(clips[0], taken2.voices))
        assertNull(takeOutVoiceMoment(card, remainingMoments[0], taken2.voices))
        assertEquals("Is the other one Birch?", card.voiceQuestion(keptCount = 1, totalCount = 3))
        assertEquals("Yes, it’s Birch", card.voiceDisplayLabel(card.options[0], isPrimary = true, keptCount = 1))

        // Attempting to exclude every clip yields empty voicesLeftOut so an answer always has a voice.
        assertEquals(
            emptyList<String>(),
            card.voicesLeftOut(listOf("job-1 SPEAKER_00", "job-2 SPEAKER_01", "job-3 SPEAKER_02")),
        )

        // Put back restores the last taken-out voice and points pager to its index.
        val (afterPutBack, restoredIdx) = putBackLastVoiceMoment(card, taken2.voices)!!
        assertEquals(listOf("job-3 SPEAKER_02"), afterPutBack.voices)
        val keptAfterPutBack = moments.filter { !it.clip.isOf(afterPutBack.voices) }
        assertEquals("job-2 SPEAKER_01", keptAfterPutBack[restoredIdx].clip.voiceKey)

        // Confirming kept clips attaches excludeVoices to AnswerRequest.
        val req = card.answer(card.options[0])!!.leavingOut(afterPutBack.voices)
        assertEquals(listOf("job-3 SPEAKER_02"), req.excludeVoices)
    }

    @Test fun singleVoiceKeyFallsBackToDifferentPeopleOption() {
        val singleVoiceClips = listOf(
            Clip(at = now.minusSeconds(1200), timeZone = "Europe/Paris", text = "Clip 1", voiceKey = "job-1 SPEAKER_00"),
            Clip(at = now.minusSeconds(600), timeZone = "Europe/Paris", text = "Clip 2", voiceKey = "job-1 SPEAKER_00"),
        )
        val singleVoiceCard = voiceCard(subject = birch.ref, clips = singleVoiceClips)
        assertFalse(singleVoiceCard.hasTakeOut())
        assertFalse(singleVoiceCard.canTakeOut(singleVoiceClips[0], emptyList()))

        // When !hasTakeOut(), "different-people" remains in secondary options as the clean fallback.
        val secondarySingle = singleVoiceCard.voiceSecondaryOptions()
        assertTrue(secondarySingle.any { it.id == VoiceOptionID.DIFFERENT_PEOPLE })
        assertEquals(
            "Different people",
            singleVoiceCard.voiceDisplayLabel(
                Option(id = VoiceOptionID.DIFFERENT_PEOPLE, label = "Different people"),
                isPrimary = false,
            ),
        )

        // When hasTakeOut() is true, per-clip "Different voice" replaces "different-people" in secondary pills.
        val multiVoiceCard = voiceCard(subject = birch.ref)
        assertTrue(multiVoiceCard.hasTakeOut())
        assertFalse(multiVoiceCard.voiceSecondaryOptions().any { it.id == VoiceOptionID.DIFFERENT_PEOPLE })
    }

    // --- 3. Dynamic prompt & button copy across all voice guess types ---

    @Test fun dynamicQuestionAndDisplayLabelsCoverAllVoiceGuessTypes() {
        val ownerCard = voiceCard(subject = me.ref, likelyPeople = listOf(me))
        assertEquals("Yes, it’s me", ownerCard.voiceDisplayLabel(ownerCard.options[0], isPrimary = true))
        assertEquals("Yes, both me", ownerCard.voiceDisplayLabel(ownerCard.options[0], isPrimary = true, keptCount = 2))
        assertEquals("Yes, all me", ownerCard.voiceDisplayLabel(ownerCard.options[0], isPrimary = true, keptCount = 3))
        assertEquals("Are the other 2 you?", ownerCard.voiceQuestion(keptCount = 2, totalCount = 3))
        assertEquals("Is the other one you?", ownerCard.voiceQuestion(keptCount = 1, totalCount = 3))

        val mediaCard = voiceCard(
            options = listOf(
                Option(id = VoiceOptionID.MEDIA, label = "TV or video"),
                Option(id = VoiceOptionID.STRANGER, label = "A stranger"),
            ),
        )
        assertEquals("Yes, TV or video", mediaCard.voiceDisplayLabel(mediaCard.options[0], isPrimary = true))
        assertEquals("Are the other 2 TV or video?", mediaCard.voiceQuestion(keptCount = 2, totalCount = 3))
        assertEquals("Is the other one TV or video?", mediaCard.voiceQuestion(keptCount = 1, totalCount = 3))

        val strangerCard = voiceCard(
            options = listOf(
                Option(id = VoiceOptionID.STRANGER, label = "A stranger"),
                Option(id = VoiceOptionID.MEDIA, label = "TV or video"),
            ),
        )
        assertEquals("Yes, a stranger", strangerCard.voiceDisplayLabel(strangerCard.options[0], isPrimary = true))
        assertEquals("Is the other one a stranger?", strangerCard.voiceQuestion(keptCount = 1, totalCount = 3))
        assertEquals("Are the other 2 from a stranger?", strangerCard.voiceQuestion(keptCount = 2, totalCount = 3))

        val unguessedCard = voiceCard(
            question = "Who is this?",
            subject = null,
            options = listOf(
                Option(id = VoiceOptionID.THIS_IS, label = "This is…", takes = Option.Takes.PERSON_OR_NAME),
                Option(id = VoiceOptionID.STRANGER, label = "A stranger"),
                Option(id = VoiceOptionID.MEDIA, label = "TV or video"),
            ),
            voiceGuesses = listOf(VoiceGuess(person = birch, why = "Stale guess")),
        )
        assertNull(unguessedCard.voiceGuessedOption)
        assertNull(unguessedCard.voiceGuessReason)
        assertEquals("Who is the other one?", unguessedCard.voiceQuestion(keptCount = 1, totalCount = 3))
        assertEquals("Who are the other 2?", unguessedCard.voiceQuestion(keptCount = 2, totalCount = 3))
        // On unguessed cards, "+ Name someone" replaces duplicate "Someone else" (this-is) in secondary options.
        assertFalse(unguessedCard.voiceSecondaryOptions().any { it.id == VoiceOptionID.THIS_IS })
        assertEquals(listOf("person:me", "person:birch", "person:cedar"), unguessedCard.voiceQuickCandidates().map { it.ref })
    }

    @Test fun contextSubtitleAndClipTrimmingPreserveWordBoundariesAndVoiceKey() {
        val card = voiceCard(
            subject = birch.ref,
            voiceGuesses = listOf(VoiceGuess(person = birch, why = "Matched dinner recording")),
        )
        assertEquals("Matched dinner recording", card.voiceGuessReason)
        assertEquals("Dinner at Oakridge · 3 conversations · Today at 10:50", voiceContextSubtitle(card, clock, now))

        val longClip = Clip(
            text = "Hello world from the café",
            audio = Clip.Audio("job-1", 10.0, 14.0),
            words = listOf(
                listOf(0L, 400L, 5L),
                listOf(400L, 900L, 6L),
                listOf(900L, 1200L, 5L),
                listOf(1200L, 1500L, 4L),
                listOf(1500L, 2000L, 5L),
            ),
            voiceKey = "job-1 SPEAKER_00",
        )
        val trimmed = longClip.trimmed(limit = 14)
        assertEquals("Hello world", trimmed.text)
        assertEquals(10.9, trimmed.audio!!.end, 0.001)
        assertEquals(2, trimmed.words?.size)
        assertEquals("job-1 SPEAKER_00", trimmed.voiceKey)
    }

    // --- 4. Owner-tap-only naming & pairing isolation ---

    @Test fun namedVoicesRecordsOnlyAcceptedVoiceAnswersForbidsNonVoiceAndIsolatesPairings() {
        val store = NamedVoices()
        val voice = voiceCard("v1")
        val nonVoice = voice.copy(ref = "p1", group = RequestForOwnerGroup.NAME)

        assertFalse(store.record(voice, "Birch", expectedPairingId = null))
        assertFalse(store.record(nonVoice, "Birch", expectedPairingId = "pair-1"))
        assertFalse(store.record(voice, "   ", expectedPairingId = "pair-1"))
        assertTrue(store.all.isEmpty())

        assertTrue(store.record(voice, "Birch", expectedPairingId = "pair-1"))
        assertTrue(store.visible(openRefs = listOf("v1")).isEmpty())
        assertEquals(listOf("v1"), store.visible(openRefs = emptyList()).map { it.ref })

        store.forget("v1")
        assertTrue(store.all.isEmpty())
        val undoReq = AnswerRequest.undoing("v1")
        assertTrue(undoReq.isUndo)
        assertNull(undoReq.cardVersion)

        val closedWithUndo = RequestThreadItem(
            ref = "v1",
            state = RequestThreadItem.State.SETTLED,
            isOpen = false,
            closed = RequestThreadItem.Closed(undo = RequestThreadItem.Closed.Undo(line = "Undo naming")),
        )
        assertTrue(canShowUndo(closedWithUndo))

        assertTrue(store.record(voice, "Birch", expectedPairingId = "pair-1"))
        assertEquals(1, store.all.size)
        store.syncPairing("pair-2")
        assertTrue(store.all.isEmpty())

        val byPerson = voice.answer(Naming.Person(cedar.ref))!!
        assertEquals("person:cedar", byPerson.person)
        assertEquals("v1", byPerson.cardVersion)
        val byNewName = voice.answer(Naming.Name("Maple"))!!
        assertEquals("Maple", byNewName.name)
        assertEquals("v1", byNewName.cardVersion)
    }
}
