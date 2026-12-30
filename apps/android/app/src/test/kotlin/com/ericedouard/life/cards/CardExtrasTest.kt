package com.ericedouard.life.cards

import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.CardWalk
import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.Naming
import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.RatingMark
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwnerGroup
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.answer
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.people.decodePeopleList
import com.ericedouard.life.people.People
import com.ericedouard.life.thread.threadBottomIndex
import com.ericedouard.life.thread.threadHeaderOffset
import com.ericedouard.life.thread.threadListIndex
import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests covering all 15 K2 rules (A106, A121, A124, A127, A128). */
class CardExtrasTest {
    private val now = Instant.parse("2026-12-24T12:00:00Z")
    private val clock = HisClock(ZoneOffset.UTC, is24Hour = true)

    private fun person(ref: String, name: String, line: String? = null, kind: Party.Kind = Party.Kind.PERSON) =
        Party(ref = ref, name = name, kind = kind, line = line)

    private fun baseCard(
        ref: String,
        group: RequestForOwnerGroup = RequestForOwnerGroup.NAME,
        title: String = "Who is this?",
        question: String = "Who wrote this?",
        suggested: List<Party> = emptyList(),
        likely: List<Party> = emptyList(),
        options: List<RequestForOwner.Option> = listOf(
            RequestForOwner.Option(id = "else", label = "Someone else", takes = RequestForOwner.Option.Takes.PERSON_OR_NAME),
            RequestForOwner.Option(id = "skip", label = "Skip"),
        ),
        askAgainAt: Instant? = null,
    ) = RequestForOwner(
        ref = ref,
        cardVersion = "v1",
        group = group,
        title = title,
        question = question,
        asker = "life",
        options = options,
        clips = emptyList(),
        likelyPeople = likely,
        suggestedPeople = suggested,
        links = emptyList(),
        askAgainAt = askAgainAt,
    )

    private fun whoCard(
        ref: String = "who_1",
        group: RequestForOwnerGroup = RequestForOwnerGroup.NAME,
        suggested: List<Party> = emptyList(),
        likely: List<Party> = emptyList(),
    ) = baseCard(ref = ref, group = group, suggested = suggested, likely = likely)

    /** A121 — `read_people_and_organizations` fixture decodes into `List<Party>`, and `People.loadDirectory` guards pairings. */
    @Test fun readPeopleDecodesFixtureAndDirectoryDropsOnForget() = runBlocking {
        val raw = File("../../../fixtures/wire/life/read_people_and_organizations.json").readText()
        val parsed = decodePeopleList(raw)
        assertEquals(2, parsed.size)
        assertEquals("person:test-ana", parsed[0].ref)
        assertEquals(Party.Kind.ORGANIZATION, parsed[1].kind)

        FakeLife().use { life ->
            life.answer = { raw }
            val creds = FakeLife.Memory(life.pair())
            val client = MCPClient(creds)
            val people = People(api = { creds.held?.let { LifeAPI(client, it.pairingId) } })
            assertNull(people.loadDirectory())
            assertEquals(2, people.directory?.size)

            people.forget()
            assertNull(people.directory)
        }
    }

    /** A121 — `namingPeople` splits Suggested/Everyone, deduplicates, drops owner & voice orgs, and offers newName only when unmatched. */
    @Test fun namingPeopleFiltersDeduplicatesAndOffersNewName() {
        val me = person("person:me", "Owner Self")
        val pat1 = person("person:pat-1", "Pat Sample", "Bakery")
        val pat2 = person("person:pat-2", "Pat Sample", "Tennis club")
        val org = person("person:bakery", "Sample Bakery", "Shop", Party.Kind.ORGANIZATION)
        val sam = person("person:sam", "Sam Reader", "Neighbor")

        val voiceCard = whoCard(group = RequestForOwnerGroup.VOICE, likely = listOf(pat1))
        val all = namingPeople(voiceCard, listOf(me, pat1, pat2, org, sam, pat2), query = "")
        assertEquals(listOf(pat1), all.suggested)
        assertEquals(listOf(pat2, sam), all.others)
        assertNull(all.newName)

        // Exact case-insensitive match suppresses newName.
        val exact = namingPeople(voiceCard, listOf(pat1, pat2, sam), query = "pat sample")
        assertNull(exact.newName)
        assertEquals(listOf(pat1), exact.suggested)
        assertEquals(listOf(pat2), exact.others)

        // Unmatched typed name offers creating a new person.
        val fresh = namingPeople(voiceCard, listOf(pat1, pat2, sam), query = "Jo Newcomer")
        assertEquals("Jo Newcomer", fresh.newName)
        assertTrue(fresh.suggested.isEmpty())
        assertTrue(fresh.others.isEmpty())
    }

    /** A121 — Two people sharing one name are ALWAYS told apart on screen (by line, or ref suffix if line matches/blank). */
    @Test fun partyDisambiguationLineTellsSameNamePeopleApart() {
        val patBakery = person("person:pat-1", "Pat Sample", "Bakery")
        val patClub = person("person:pat-2", "Pat Sample", "Tennis club")
        val unique = person("person:sam", "Sam Reader", "Neighbor")

        val withLines = listOf(patBakery, patClub, unique)
        assertEquals("Bakery", partyDisambiguationLine(patBakery, withLines))
        assertEquals("Tennis club", partyDisambiguationLine(patClub, withLines))
        assertEquals("Neighbor", partyDisambiguationLine(unique, withLines))

        // Identical or blank lines fall back to appending the ref suffix.
        val blankA = person("person:pat-alpha", "Pat Sample", line = null)
        val blankB = person("person:pat-beta", "Pat Sample", line = null)
        assertEquals("pat-alpha", partyDisambiguationLine(blankA, listOf(blankA, blankB)))
        assertEquals("pat-beta", partyDisambiguationLine(blankB, listOf(blankA, blankB)))

        val sameA = person("person:pat-alpha", "Pat Sample", line = "Friend")
        val sameB = person("person:pat-beta", "Pat Sample", line = "Friend")
        assertEquals("Friend · pat-alpha", partyDisambiguationLine(sameA, listOf(sameA, sameB)))
        assertEquals("Friend · pat-beta", partyDisambiguationLine(sameB, listOf(sameA, sameB)))
    }

    /** A121 — Naming stores the owner's word (`person` for existing ref, `name` for new person on PERSON_OR_NAME). */
    @Test fun namingSubmitsPersonRefOrNewNameAndOptionIsOneTapHere() {
        val card = whoCard()
        assertTrue(card.oneTapOptions.any { it.id == "else" })

        val picked = card.answer(Naming.Person("person:pat-1"))
        assertEquals(AnswerRequest("who_1", listOf("else"), "v1", person = "person:pat-1"), picked)

        val created = card.answer(Naming.Name("Jo Newcomer"))
        assertEquals(AnswerRequest("who_1", listOf("else"), "v1", name = "Jo Newcomer"), created)
    }

    /** A124 — Undo eligibility tracks server `undoLine` or `LATER` state (never hiding locally). */
    @Test fun canShowUndoMatchesServerUndoLineOrLaterState() {
        val withLine = RequestThreadItem(
            ref = "c1",
            state = RequestThreadItem.State.SETTLED,
            isOpen = false,
            closed = RequestThreadItem.Closed(undo = RequestThreadItem.Closed.Undo(line = "Removes the event")),
        )
        val emptyLine = withLine.copy(closed = RequestThreadItem.Closed(undo = RequestThreadItem.Closed.Undo(line = null)))
        val later = RequestThreadItem(ref = "c2", state = RequestThreadItem.State.LATER, isOpen = false)
        val plainClosed = RequestThreadItem(ref = "c3", state = RequestThreadItem.State.SETTLED, isOpen = false)

        assertTrue(canShowUndo(withLine))
        assertEquals("Removes the event", withLine.undoLine)
        assertTrue(canShowUndo(emptyLine))
        assertEquals("", emptyLine.undoLine)
        assertTrue(canShowUndo(later))
        assertFalse(canShowUndo(plainClosed))
        assertEquals(AnswerRequest("c1", emptyList(), undo = true), AnswerRequest.undoing("c1"))
    }

    /** A127 — Rating labels and eligibility match Swift `RatingRow.swift`. */
    @Test fun ratingWordsAndEligibility() {
        assertEquals("Not good", ratingWord(RatingMark.BAD))
        assertEquals("Good", ratingWord(RatingMark.OKAY))
        assertEquals("Great", ratingWord(RatingMark.GOOD))
        assertEquals("Rate", ratingWord(RatingMark.UNKNOWN))

        val unrated = RequestThreadItem(
            ref = "r1",
            state = RequestThreadItem.State.SETTLED,
            isOpen = false,
            closed = RequestThreadItem.Closed(rate = RequestThreadItem.Closed.Rate(mark = null)),
        )
        val alreadyRated = unrated.copy(closed = RequestThreadItem.Closed(rate = RequestThreadItem.Closed.Rate(mark = RatingMark.GOOD)))
        val open = RequestThreadItem(ref = "r2", state = RequestThreadItem.State.NEEDS_YOU, isOpen = true)

        assertTrue(canShowRating(unrated, picked = null, isDismissed = false))
        assertTrue(canShowRating(unrated, picked = RatingMark.GOOD, isDismissed = false))
        assertFalse(canShowRating(unrated, picked = null, isDismissed = true))
        assertFalse(canShowRating(alreadyRated, picked = null, isDismissed = false))
        assertFalse(canShowRating(open, picked = null, isDismissed = false))
    }

    /** A128 — `openPeopleRefs` and `CardWalk` advance cleanly with counter & Skip. */
    @Test fun peopleWalkCountersSkipAndOpenFiltering() {
        val openA = RequestThreadItem("w1", state = RequestThreadItem.State.NEEDS_YOU, isOpen = true, card = whoCard("w1"))
        val openB = RequestThreadItem("w2", state = RequestThreadItem.State.NEEDS_YOU, isOpen = true, card = whoCard("w2"))
        val closed = RequestThreadItem("w3", state = RequestThreadItem.State.SETTLED, isOpen = false)
        val ordinary = RequestThreadItem(
            "o1",
            state = RequestThreadItem.State.NEEDS_YOU,
            isOpen = true,
            card = baseCard(ref = "o1", group = RequestForOwnerGroup.AGENT_QUESTION, title = "Q", options = emptyList()),
        )
        val refs = openPeopleRefs(listOf(openA, closed, ordinary, openB))
        assertEquals(listOf("w1", "w2"), refs)

        val openSet = refs.toSet()
        val start = CardWalk.of(refs) { it in openSet }!!
        assertEquals("w1", start.ref)
        assertEquals("1 of 2", start.counter)

        val second = start.next { it in openSet }!!
        assertEquals("w2", second.ref)
        assertEquals("2 of 2", second.counter)
        assertNull(second.next { it in openSet })
    }

    /** A106 — Long-press `Later` shows only when answerable, unqueued, not about who, and carries `askAgainAt`. */
    @Test fun rowLongPressLaterEffectGuardsAndCopy() {
        val askAgain = now.plusSeconds(3600)
        val regular = baseCard(
            ref = "a1",
            group = RequestForOwnerGroup.AGENT_QUESTION,
            title = "Approve reply",
            options = emptyList(),
            askAgainAt = askAgain,
        )
        val item = RequestThreadItem("a1", state = RequestThreadItem.State.NEEDS_YOU, isOpen = true, card = regular)

        val effect = rowLongPressLaterEffect(item, isQueued = false, now = now, clock = clock)
        assertNotNull(effect)
        assertNull(rowLongPressLaterEffect(item, isQueued = true, now = now, clock = clock))
        assertNull(rowLongPressLaterEffect(item.copy(state = RequestThreadItem.State.SETTLED, isOpen = false), isQueued = false, now = now, clock = clock))
        assertNull(rowLongPressLaterEffect(item.copy(card = regular.copy(askAgainAt = null)), isQueued = false, now = now, clock = clock))
        assertNull(rowLongPressLaterEffect(item.copy(card = whoCard("w1").copy(askAgainAt = askAgain)), isQueued = false, now = now, clock = clock))
    }

    /** Astra finding 1: Later cards render Undo even under the open `Ask` phase. */
    @Test fun undoSectionRendersForLaterCards() {
        val laterAsk = RequestThreadItem(
            ref = "l1",
            state = RequestThreadItem.State.LATER,
            isOpen = true,
            card = whoCard("l1"),
        )
        assertTrue(shouldRenderUndoSection(laterAsk))
        assertFalse(shouldRenderUndoSection(null))
        assertFalse(shouldRenderUndoSection(laterAsk.copy(state = RequestThreadItem.State.NEEDS_YOU)))
    }

    /** Astra finding 2: when current card settles during a walk with open cards remaining, advance cleanly instead of stopping. */
    @Test fun resolveWalkStepAdvancesWhenCurrentCardSettles() {
        val walk = CardWalk.of(listOf("w1", "w2", "w3")) { true }!!
        val openAfterAnswer = setOf("w2", "w3")
        val next = resolveWalkStep(walk) { it in openAfterAnswer }!!
        assertEquals("w2", next.ref)
        assertEquals("2 of 3", next.counter)

        // When no open cards remain, returns null (triggers dismiss / done).
        assertNull(resolveWalkStep(next) { false })
        // When current card is still open, stays on it.
        assertEquals(next, resolveWalkStep(next) { it == "w2" })
    }

    /** Astra finding 3: rating state transitions to the chosen mark only when `Answers.tell` accepts it. */
    @Test fun applyRatingPickTransitionsOnlyWhenSubmissionAccepted() {
        val afterOfflineRefusal = applyRatingPick(current = null, mark = RatingMark.GOOD) { false }
        assertNull("Refused offline rating must leave pickedRating null", afterOfflineRefusal)

        val afterAccepted = applyRatingPick(current = afterOfflineRefusal, mark = RatingMark.GOOD) { true }
        assertEquals(RatingMark.GOOD, afterAccepted)

        val afterSecondRefusal = applyRatingPick(current = afterAccepted, mark = RatingMark.BAD) { false }
        assertEquals("Subsequent refusal must preserve previous accepted mark", RatingMark.GOOD, afterSecondRefusal)
    }

    /** Astra finding 4: scroll/jump indices account for the optional `PeopleRow` header item. */
    @Test fun threadIndexHelpersAccountForOptionalPeopleRow() {
        assertEquals(1, threadHeaderOffset(hasPeopleRow = false))
        assertEquals(2, threadHeaderOffset(hasPeopleRow = true))

        assertEquals(1, threadListIndex(0, hasPeopleRow = false))
        assertEquals(2, threadListIndex(0, hasPeopleRow = true))
        assertEquals(5, threadListIndex(4, hasPeopleRow = false))
        assertEquals(6, threadListIndex(4, hasPeopleRow = true))

        assertEquals(5, threadBottomIndex(lineCount = 5, hasPeopleRow = false))
        assertEquals(6, threadBottomIndex(lineCount = 5, hasPeopleRow = true))
    }

    @Test fun typedNameUsesNamingPeopleAndNeverMatchesOwnerOrOrganization() {
        val owner = Party(ref = "person:owner", name = "Alex", isOwner = true)
        val friend = Party(ref = "person:friend", name = "Sam")
        val org = Party(ref = "org:acme", name = "Acme", kind = Party.Kind.ORGANIZATION)
        val card = RequestForOwner(
            ref = "r1",
            cardVersion = "1",
            group = RequestForOwnerGroup.VOICE,
            title = "Who spoke?",
            question = "Who was that?",
            options = listOf(RequestForOwner.Option(id = "name", label = "Name", role = RequestForOwner.Option.Role.PRIMARY, takes = RequestForOwner.Option.Takes.PERSON_OR_NAME)),
        )
        // Owner's name is never matched as an existing person; it resolves as a new name.
        val ownerMatch = typedName(card, listOf(owner, friend, org), "  alex  ")
        assertEquals(TypedName.New("alex"), ownerMatch)
        // Organization is excluded on voice cards.
        val orgMatch = typedName(card, listOf(owner, friend, org), "Acme")
        assertEquals(TypedName.New("Acme"), orgMatch)
        // Eligible person matches case-insensitively.
        val personMatch = typedName(card, listOf(owner, friend, org), "sam")
        assertEquals(TypedName.Person(friend), personMatch)
        // Blank input returns null.
        assertNull(typedName(card, listOf(owner, friend, org), "   "))
    }
}
