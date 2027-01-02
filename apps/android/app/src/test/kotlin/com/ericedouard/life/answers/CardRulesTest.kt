package com.ericedouard.life.answers

import com.ericedouard.life.answers.RequestForOwner.ComputerHandoff
import com.ericedouard.life.answers.RequestForOwner.DesktopSurface
import com.ericedouard.life.answers.RequestForOwner.DoneSeenBy
import com.ericedouard.life.answers.RequestForOwner.Option.Role
import com.ericedouard.life.answers.RequestForOwnerGroup.AGENT_QUESTION
import com.ericedouard.life.answers.RequestForOwnerGroup.CONTACTS_CARD
import com.ericedouard.life.answers.RequestForOwnerGroup.ENDING
import com.ericedouard.life.answers.RequestForOwnerGroup.FIX
import com.ericedouard.life.answers.RequestForOwnerGroup.GUESSED_PERSON
import com.ericedouard.life.answers.RequestForOwnerGroup.NAME
import com.ericedouard.life.answers.RequestForOwnerGroup.SAME_PERSON
import com.ericedouard.life.answers.RequestForOwnerGroup.UNKNOWN
import com.ericedouard.life.answers.RequestForOwnerGroup.VOICE
import com.ericedouard.life.answers.RequestForOwnerGroup.YOUR_MOVE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

/** The card cases of the iPhone's `ModelsTests`, and its `FixCardRulesTests`. */
class CardRulesTest {
    private fun RequestForOwner.asks(vararg options: String, note: String? = null, person: String? = null, name: String? = null) =
        AnswerRequest(ref, options.toList(), cardVersion, note = note, person = person, name = name)

    @Test fun aPlanStartsFirstAndDrawsItsStepsWhateverItsMarker() {
        fun plan(isPlan: Boolean, options: String) =
            card(options, """"isPlan":$isPlan,"plan":[{"text":"Ask","by":"agent"},{"text":"Pay","by":"someone"}]""")
        val reversed = plan(false, """[{"id":"no","label":"Not this plan","role":"decline"},{"id":"go","label":"Start the plan","role":"start"}]""")
        assertEquals(listOf("go", "no"), reversed.optionsInOrder.map { it.id })
        assertEquals("go", reversed.filled?.id)
        assertEquals(listOf(RequestForOwner.PlanStep.By.AGENT, RequestForOwner.PlanStep.By.UNKNOWN), reversed.plan.map { it.by })
        assertEquals(listOf("The agent: Ask", "Pay"), reversed.plan.map { it.spoken })
        assertEquals(listOf("b", "a"), plan(true, """[{"id":"b","label":"B"},{"id":"a","label":"A"}]""").optionsInOrder.map { it.id })
    }

    @Test fun somethingElseOnlyShowsOnAgentQuestionsWithoutDraft() {
        assertTrue(
            everyKind.first { card ->
                card.group == AGENT_QUESTION && card.agent != null && card.draft == null && !card.isLifesOwn &&
                    !card.isSignIn && !card.isAdmin && card.options.none { it.verifiesOwner || it.unlocksHost }
            }.takesSomethingElse,
        )
        assertFalse(everyKind.first { it.isLifesOwn }.takesSomethingElse)
        assertFalse(everyKind.first { it.draft != null }.takesSomethingElse)
        assertFalse(everyKind[0].copy(agent = null, asker = "owner").takesSomethingElse)
    }

    @Test fun hisWordsGoWithThePickedOptionOrNone() {
        val card = everyKind.first { card -> card.options.any { it.takes == RequestForOwner.Option.Takes.NOTE } }
        val note = card.options.first { it.takes == RequestForOwner.Option.Takes.NOTE }
        assertEquals(card.asks(note = "Not yet"), card.answer(words = "Not yet"))
        assertEquals(card.asks(note.id, note = "By bank"), card.answer(words = "By bank", option = note.id))
        assertEquals(card.asks(note = "x"), card.answer(words = "x", option = "no such"))
        val two = card(
            """[{"id":"cash","label":"Paid in cash","takes":"note"},{"id":"bank","label":"Paid by bank","takes":"note"},
            {"id":"step","label":"It’s done","ends":"step"},{"id":"all","label":"Drop it","ends":"matter"}]""",
        )
        assertEquals(listOf("bank"), two.answer(words = "On Tuesday", option = "bank")?.options)
        assertEquals(listOf(RequestForOwner.Option.Ends.STEP, RequestForOwner.Option.Ends.MATTER), two.options.mapNotNull { it.ends })
    }

    @Test fun theActionsResultsDecode() {
        fun answer(name: String) = decoded<AnswerResult>(fixture("answer_request_for_owner_$name.json"))
        assertTrue(answer("sent").isSent)
        assertEquals("Kit Moreau", answer("sent").send?.to)
        assertEquals("on_its_next_poll", answer("sent").asker?.told)
        assertEquals(AnswerResult.SendState.NOT_SENT to true, answer("not_sent").send?.let { it.state to it.canRetry })
        assertEquals(AgentChangeResult.State.STARTED, answer("handed_over").start?.state)
        assertEquals(3, answer("handed_over").start?.stages?.size)
        // "I've paid": a look that saw nothing sure leaves the ask open, so his tap on it is not confirmed.
        for ((name, state) in listOf("done_seen" to RequestForOwner.DoneSeen.State.SEEN, "not_found" to RequestForOwner.DoneSeen.State.NOT_FOUND)) {
            val look = answer(name)
            val isSeen = state == RequestForOwner.DoneSeen.State.SEEN
            assertNull(look.send)
            assertEquals(state, look.doneSeen?.state)
            assertEquals(!isSeen, look.leavesOpen)
            assertEquals(isSeen, succeeded(look).isConfirmed(isSend = false))
        }
        val started = decoded<AgentChangeResult>(fixture("change_registered_agent_started.json"))
        assertEquals(AgentChangeResult.State.STARTED, started.state)
        assertEquals(listOf("agent_service_accepted", "session_open", "turn_begun"), started.stages?.map { it.stage })
        val refused = decoded<AgentChangeResult>(fixture("change_registered_agent_not_started.json"))
        assertEquals(AgentChangeResult.State.NOT_STARTED, refused.state)
        assertEquals(listOf("agent_service_accepted", "claude"), listOf(refused.failed?.stage, refused.runtime))
        assertEquals(true, refused.nothingRunning)
        val named = decoded<AnswerResult>("""{"ref":"voice:v1","kind":"voice","changed":{"voices":3,"conversations":2}}""")
        assertEquals(3 to 2, named.changed?.let { it.voices to it.conversations })
        val future = decoded<AgentChangeResult>("""{"action":"x","state":"a_new_state","stages":[{"stage":"s","extra":1}]}""")
        assertEquals(AgentChangeResult.State.UNKNOWN, future.state)
    }

    @Test fun aCardsContextLinkIsWordedByWhatItAsks() {
        val draft = everyKind.first { it.draft != null }
        assertEquals("Why this reply?", draft.contextLinkTitle)
        assertEquals(
            listOf(RequestForOwner.LifeLink("msg:whatsapp|whatsapp:155@s.whatsapp.net/M1", RequestForOwner.LifeLink.Kind.MESSAGE)), draft.lifeLinks,
        )
        assertTrue(everyKind.filter { it.context.isNullOrEmpty() }.all { it.contextLinkTitle == null })
        val guess = card(more = """"context":"Seen in the chat."""", group = "guessed person")
        assertEquals("Why Kit?", guess.copy(likelyPeople = listOf(Party("person:kit", "Kit", Party.Kind.PERSON))).contextLinkTitle)
        for (card in everyKind.filter { it.contextLinkTitle != null && it.draft == null }) when (card.group) {
            ENDING -> assertEquals("Why done?", card.contextLinkTitle)
            YOUR_MOVE -> assertEquals("What Life saw", card.contextLinkTitle)
            AGENT_QUESTION -> assertEquals("Why it asks", card.contextLinkTitle)
            else -> assertTrue(card.ref, card.contextLinkTitle!!.endsWith("?"))
        }
    }

    /** Every kind Life sends answers with its own options, as `answer_request_for_owner` takes them. */
    @Test fun everyKindOfCardAnswersAsLifeTakesIt() {
        assertEquals(RequestForOwnerGroup.entries.toSet() - setOf(UNKNOWN, FIX), everyKind.map { it.group }.toSet())

        val request = kind(AGENT_QUESTION)
        assertEquals(request.asks("yes"), request.answer(request.options[0]))
        assertEquals(request.asks(note = "Later"), request.answer(words = "Later"))
        assertTrue(request.takesOwnWords && request.namingOption == null)

        val ending = kind(ENDING)
        assertEquals(listOf(listOf("outdated"), listOf("false")), ending.options.mapNotNull { ending.answer(it) }.map { it.options })
        assertTrue(ending.answer(words = "x") == null && !ending.takesOwnWords)

        val same = kind(SAME_PERSON)
        assertEquals(listOf(same.asks("same-person"), same.asks("not-this-person")), same.options.mapNotNull { same.answer(it) })

        // Mark step done ends his step; Hand over hands over the goal shown.
        val move = kind(YOUR_MOVE)
        assertEquals(listOf("done", "start", "not-yet", "drop"), move.options.map { it.id })
        assertEquals("done", move.filled?.id)
        assertTrue(move.isEnding(move.answer(move.options[0])!!))
        assertEquals(move.asks("start", note = move.goal), move.answer(move.options[1]))
        assertTrue(move.isHandOver(move.options[1]) && !move.isHandOver(move.options[2]))
        assertEquals(move.asks("not-yet"), move.answer(move.options[2]))
        assertFalse(move.takesOwnWords)
        assertEquals(move.asks("drop"), move.answer(move.options[3]))
        // A hand-over hands the goal only the card shows: never a notification's button.
        assertFalse(CardNotification.actions(move).any { it.id == "option:start" })

        for (card in listOf(kind(NAME), kind(CONTACTS_CARD))) {
            val only = card.namingOption!!
            assertNull("its one option needs who it is", card.answer(only))
            assertEquals(card.asks(only.id, person = "person:gran"), card.answer(Naming.Person("person:gran")))
            assertEquals(card.asks(only.id, name = "Gran"), card.answer(Naming.Name("Gran")))
            assertFalse(card.takesOwnWords)
        }
        val name = kind(NAME)
        assertEquals(name.asks("this-is", name = "Sam Vale"), name.answer(creating = "Sam Vale", note = null, asOrganization = false))
        assertEquals(
            name.asks("organization", note = "A shop", name = "Sam Vale"), name.answer(creating = "Sam Vale", note = "A shop", asOrganization = true),
        )
        assertNull(request.answer(creating = "Lou", note = null, asOrganization = false))
        assertNull(kind(VOICE).organizationOption)
        val contacts = kind(CONTACTS_CARD)
        assertEquals(listOf("person:gran", "person:partner"), contacts.likelyPeople.map { it.ref })
        assertNull(contacts.networkIdentity)
        assertEquals(RequestForOwner.ContactsCard("Lou", listOf("+33600000009")), contacts.contactsCard)

        val guess = kind(GUESSED_PERSON)
        assertEquals(guess.asks("this-is"), guess.answer(guess.options[0]))
        assertEquals("same-person", guess.namingOption?.id)

        val voice = kind(VOICE)
        assertEquals("this-is", voice.namingOption?.id)
        assertNull(voice.answer(voice.options[0]))
        assertEquals(voice.asks("this-is", person = "person:gran"), voice.answer(Naming.Person("person:gran")))
        assertEquals(voice.asks("this-is", name = "Sam"), voice.answer(Naming.Name("Sam")))
        // "A stranger", "TV or video" and "Don't ask again" answer on their own.
        assertEquals(3, voice.options.drop(1).mapNotNull { voice.answer(it) }.size)

        // No button reads like the words a model is given.
        assertTrue(everyKind.flatMap { it.options }.all { "`" !in it.label && it.label.length < 30 })
    }

    @Test fun onlyANameCardCreatesBySheet() {
        val name = kind(NAME)
        assertTrue(name.createsBySheet && name.askedName != null)
        assertEquals(listOf("organization"), name.options.filter(name::createsOrganizationBySheet).map { it.id })
        for (card in listOf(kind(VOICE), kind(CONTACTS_CARD))) {
            assertTrue(!card.createsBySheet && card.askedName == null)
            assertNull(card.answer(creating = "Lou", note = "Gran's friend", asOrganization = false))
        }
        val guess = "Mentioned by Nora Keller, about “Quote”"
        fun create(note: String) = name.answer(creating = " Sam Vale ", note = note, guess = guess, asOrganization = false)!!
        // A whitespace edit of Life's guess is not his words, nor is a space doubled between them.
        for (note in listOf("$guess ", guess.replace(" by ", "  by "), "  ")) assertNull(create(note).note)
        assertEquals("Nora's architect", create(" Nora's architect ").note)
        assertEquals("Sam Vale", create("x").name)
    }

    @Test fun theFilledOptionIsTheFirst() = assertEquals(everyKind[0].options.first(), everyKind[0].filled)

    @Test fun aNameWithNoOneToSuggestIsCreatedByItsWholeName() {
        val name = kind(NAME).copy(likelyPeople = emptyList(), about = listOf("Sam", "Sam Vale"))
        assertTrue(name.createsBySheet && name.namingSuggestions.isEmpty())
        assertEquals("Sam Vale", name.askedName)
    }

    @Test fun someoneElseOffersEveryoneHeKnows() {
        val ana = Party("person:test-ana", "Test Ana", Party.Kind.PERSON)
        val voice = card(
            """[{"id":"is-them","label":"Yes"},{"id":"this-is","label":"Someone else…","takes":"person or name"}]""", group = "voice", ref = "voice:v1",
        ).copy(likelyPeople = listOf(ana))
        val everyone = listOf(
            Party("person:me", "Me", Party.Kind.PERSON), ana, Party("person:test-bo", "Test Bo", Party.Kind.PERSON),
            Party("person:test-co", "Test Co", Party.Kind.ORGANIZATION),
        )
        assertEquals(listOf("person:test-ana", "person:test-bo"), voice.peopleToPick(everyone).map { it.ref })
        assertEquals(voice.asks("this-is", name = "Zed/Zeda"), voice.answer(Naming.Name("Zed/Zeda")))
    }

    @Test fun everyQueuedAnswerKindSurvivesARestart() {
        for (asked in listOf(
            AnswerRequest.rating("a", RatingMark.GOOD), AnswerRequest.later("b"), AnswerRequest.undoing("c"),
            AnswerRequest.editing("d", listOf(AnswerRequest.Edit.Bubble(0, "Hi Kit")), "0123456789abcdef"),
            AnswerRequest("e", listOf("yes"), "fedcba9876543210", note = "go", person = "person:p1", name = "Kit"),
        )) assertEquals(asked, decoded<AnswerRequest>(wireJson.encodeToString(asked)))
    }

    @Test fun answerStaleRevisionCardVersionWireContract() {
        val move = card(
            """[{"id":"done","label":"Mark step done","ends":"step"},{"id":"not-yet","label":"Not yet","role":"not-yet",
            "askAgainAt":"2026-11-19T14:00:00.000Z"},{"id":"wait","label":"Wait","role":"put-off"}]""",
            group = "your move", version = "abcdef0123456789",
        )
        assertEquals(listOf("abcdef0123456789", "abcdef0123456789", null), move.options.map { move.answer(it)!!.cardVersion })
        assertNull(move.answer(move.options[1])?.until)
        assertNull(AnswerRequest.later(move.ref).cardVersion)
        assertNull(AnswerRequest.revising(move.ref, "shorter").cardVersion)
        assertEquals("v", AnswerRequest.revising("a", "Shorter", "v").cardVersion)
    }

    @Test fun draftDecodesOptionalTranslation() {
        val draft = card(more = """"draft":{"to":"Sam","channel":"whatsapp","text":"สวัสดีครับ","translation":"Hello"}""").draft
        assertEquals("สวัสดีครับ" to "Hello", draft?.let { it.text to it.translation })
    }

    @Test fun aDroppedButtonSaysDroppedOnceDone() {
        val options = card(
            """[{"id":"a","label":"Drop","icon":"drop"},{"id":"b","label":"Mark step done","icon":"done"},
            {"id":"c","label":"Send","outgoing":true,"icon":"send"}]""",
        ).options
        assertEquals(listOf("Dropped", "Done", "Sent"), options.map { it.doneLabel })
    }

    @Test fun aMultiSelectCardReadsItsTicksAndItsPlainNo() {
        val card = card(
            """[{"id":"park","label":"Park","takes":null},{"id":"drop","label":"Drop","takes":null,"icon":"drop","plainNo":true}]""",
            """"multiSelect":true,"recommended":"park"""",
        )
        assertTrue(card.multiSelect)
        assertEquals(listOf(false, true), card.options.map { it.plainNo })
        assertEquals(listOf(false, true), card.options.map { CardNotification.isOneTap(it, card) })
        assertFalse(card("""[{"id":"a","label":"A"}]""").multiSelect)
        // His ticks go together, in the card's order; none, or a card of one pick, is no answer.
        assertEquals(card.asks("park", "drop"), card.answer(ticked = setOf("drop", "park")))
        assertNull(card.answer(ticked = emptySet()))
        assertNull(card("""[{"id":"a","label":"A"}]""").answer(ticked = setOf("a")))
    }

    private val now = Instant.parse("2026-12-18T10:00:00Z")
    private fun closes(action: String, outcome: String, left: Int, matter: String, todos: String = "") =
        """"closes":{"action":"$action","matter":{"id":"m_1","name":"$matter"},"matterOutcome":"$outcome","remainingSteps":$left,
        "steps":[{"kind":"promise","ref":"obs_1","text":"Reply"}],"todoItems":[$todos]}"""
    private val send = """{"id":"send","label":"Send","outgoing":true,"role":"send"}"""
    private val noReply = """{"id":"no-reply-2","label":"No reply needed","role":"no-reply","icon":"drop",${closes("drop", "closes_matter", 0, "Dinner with Jonas")}}"""
    private val jonas = """"draft":{"to":"Jonas","text":"Hi"}"""
    private fun RequestForOwner.effects() = options.map { effect(it, now, clock24) }

    /** Effect lines come strictly from wire fields and the debt notice, never guessed from an option's label. */
    @Test fun wireDrivenEffectLinesAndOverflowClassification() {
        val draftCard = card(
            """[$send,{"id":"opaque-discard","label":"Custom label","role":"discard","discards":true},{"id":"label-only","label":"I’ll handle it"},
            {"id":"label-only-no-reply","label":"No reply needed"},$noReply,{"id":"drop","label":"Don’t send","icon":"drop"},
            {"id":"no","label":"Skip","icon":"no","plainNo":true}]""",
            """"askAgainAt":"2026-12-19T09:00:00Z",$jonas""",
        )
        fun only(vararg at: Int) = List(7) { it in at }
        assertEquals(only(4), draftCard.options.map(draftCard::isNoReplyNeeded))
        assertEquals(only(5), draftCard.options.map(draftCard::isDrop))
        assertEquals(only(6), draftCard.options.map(draftCard::isDraftPlainNo))
        assertEquals(only(4, 5, 6), draftCard.options.map(draftCard::isOverflowMenuAction))
        assertEquals(only(0, 1, 2, 3), draftCard.options.map(draftCard::showsInMainRow))
        assertEquals(listOf("no-reply-2"), draftCard.overflowMenuOptions.map { it.id })
        assertEquals(listOf(null, null, null, null, "Closes Dinner with Jonas. Nothing is sent.", null, null), draftCard.effects())
        assertEquals("Back tomorrow 09:00", draftCard.laterEffect(now, clock24))

        val roleOnly = card(
            """[$send,{"id":"no-reply-2","label":"No reply needed","role":"no-reply"},{"id":"no","label":"Don’t send","icon":"no","plainNo":true}]""", jonas,
        )
        assertEquals(listOf(false, true, false), roleOnly.options.map(roleOnly::isNoReplyNeeded))
        assertEquals(listOf(true, false, false), roleOnly.options.map(roleOnly::showsInMainRow))
        assertEquals(listOf("no-reply-2"), roleOnly.overflowMenuOptions.map { it.id })

        val closingDrop = card(
            """[$send,{"id":"drop-it","label":"Drop it","icon":"drop","ends":"step",${closes("drop", "keeps_matter_open", 1, "Dinner with Jonas")}},
            {"id":"discard","label":"I’ll handle it","role":"discard","discards":true},$noReply]""", jonas,
        )
        assertEquals(listOf(false, false, false, true), closingDrop.options.map(closingDrop::isNoReplyNeeded))
        assertEquals(listOf(false, true, false, false), closingDrop.options.map(closingDrop::isDrop))
        assertEquals(listOf("no-reply-2"), closingDrop.overflowMenuOptions.map { it.id })
        assertEquals("Drops this step. 1 step left.", closingDrop.effects()[1])
        assertEquals("Closes Dinner with Jonas. Nothing is sent.", closingDrop.effects()[3])

        val plainNo = card("""[$send,{"id":"no","label":"Don’t send","icon":"no","plainNo":true}]""", jonas)
        assertEquals(listOf(true, false), plainNo.options.map(plainNo::showsInMainRow))
        assertEquals(listOf("no"), plainNo.overflowMenuOptions.map { it.id })
        // With no draft, a plain no stays among the answers.
        val multi = card(
            """[{"id":"park","label":"Park"},{"id":"none","label":"None of these","icon":"no","plainNo":true}]""", """"multiSelect":true""",
        )
        assertEquals(listOf(true, true), multi.options.map(multi::showsInMainRow))
        assertTrue(multi.overflowMenuOptions.isEmpty())
        val dropOnly = card("""[$send,{"id":"drop","label":"Don’t send","icon":"drop"}]""", jonas)
        assertEquals(listOf("drop"), dropOnly.overflowMenuOptions.map { it.id })

        val owed = """"needs":[{"kind":"amount","line":"€420","value":420,"currency":"EUR"}]"""
        val todos = """{"ref":"t_1","text":"Pay"},{"ref":"t_2","text":"File receipt"}"""
        val move = card(
            """[{"id":"done","label":"Done","ends":"step",${closes("done", "closes_matter", 0, "the car repair", todos)}},
            {"id":"not-yet","label":"Not yet","role":"not-yet","askAgainAt":"2026-12-19T09:00:00Z"},
            {"id":"drop","label":"Drop","icon":"drop","ends":"step",${closes("drop", "keeps_matter_open", 1, "the car repair")}}]""",
            owed, group = "your move", ref = "move:m_car/s_1", asker = "Life",
        )
        assertEquals(
            listOf("Closes the car repair and its 2 to-dos.", "Life asks again tomorrow 09:00", "Drops this step. 1 step left. The debt stays owed."),
            move.effects(),
        )
        assertEquals(listOf(true, true, false), move.options.map(move::showsInMainRow))

        val debt = card("""[{"id":"done","label":"Done"},{"id":"drop","label":"Drop","icon":"drop"}]""", owed, group = "ending")
        assertEquals(listOf(null, "The debt stays owed."), debt.effects())
        assertNull(debt.laterEffect(now, clock24))
        // With no time to come back, "Not yet" and Later are not offered.
        val plain = card(
            """[{"id":"done","label":"Done"},{"id":"not-yet","label":"Not yet","role":"not-yet"},{"id":"drop","label":"Drop","icon":"drop"}]""",
            group = "ending",
        )
        assertEquals(listOf(null, null, null), plain.effects())
        assertEquals(listOf(true, false, false), plain.options.map(plain::showsInMainRow))
        assertNull(plain.laterEffect(now, clock24))
    }

    // Fixes

    private fun fixCard(
        options: String, ref: String = "fix:messages-automation/test", group: String = "fix", doneSeenBy: String? = "access",
        surface: String? = null, needs: String? = null, handoff: String? = null,
    ) = card(
        options,
        listOfNotNull(
            doneSeenBy?.let { """"doneSeenBy":"$it"""" }, surface?.let { """"desktopSurface":"$it"""" }, needs?.let { """"needs":$it""" },
            handoff?.let { """"computerHandoff":$it""" },
        ).joinToString(","),
        group = group, ref = ref, asker = "life",
    )

    private fun looking(card: RequestForOwner, option: RequestForOwner.Option) =
        AnswerOutcome.of(ActionState.Running(), option, card.needs, card.doneSeenBy, clock = clock24)

    @Test fun realFixWireFixtureDecodesDesktopSurfaceRoleFirstInFlightAndNoInventedRecommendation() {
        val cards = cardsOf("read_pending_owner_requests_fix.json").associateBy { it.ref }
        val (messenger, instagram) = cards.getValue("fix:signed-out/messenger") to cards.getValue("fix:not-linked/instagram")
        for (card in listOf(messenger, instagram)) {
            assertEquals(listOf(null, null, null, null), listOf(card.doneSeenBy, card.desktopSurface, card.computerHandoff, card.recommended))
            assertFalse(card.options.any { it.role == Role.SHOW_ON_COMPUTER })
        }
        assertEquals("messenger", messenger.phoneSignInNetwork)
        assertEquals("instagram", instagram.phoneSignInNetwork)
        assertNull(messenger.laterEffect(now, clock24))
        assertEquals("Life can read your Instagram messages and draft replies. You decide what to send.", instagram.context)

        val missing = cards.getValue("fix:messages-automation/0.26.6 25B200")
        val show = missing.options.first { it.role == Role.SHOW_ON_COMPUTER }
        assertEquals(DoneSeenBy.ACCESS to DesktopSurface.MENU_BAR, missing.doneSeenBy to missing.desktopSurface)
        assertTrue(show.looks)
        assertEquals("Puts this in Life’s menu bar on your computer.", missing.effect(show, now, clock24))
        assertEquals("Needs your computer to answer.", SendTap.outOfReachReason(show, missing))
        assertNull(looking(missing, show))

        val ready = cards.getValue("fix:messages-automation/0.26.6 25B201")
        val check = ready.options.first { it.role == Role.RUN_CHECK }
        assertEquals("Check Messages again", check.label)
        assertEquals("If access is ready, Life sends you a test message and unsends it.", ready.effect(check, now, clock24))
        assertEquals("Checking this needs your computer.", SendTap.outOfReachReason(check, ready))
        assertNull(looking(ready, check))

        // By its role, whatever its label.
        val opaque = fixCard("""[{"id":"opaque_check","label":"Run it now","looks":true,"role":"run-check"}]""")
        assertEquals("If access is ready, Life sends you a test message and unsends it.", opaque.effect(opaque.options[0], now, clock24))
        assertTrue(SendTap.isOutwardAction(opaque.options[0], opaque))

        val whatsapp = cards.getValue("fix:signed-out/whatsapp")
        assertNull(whatsapp.phoneSignInNetwork)
        assertNull(whatsapp.desktopSurface)
        assertEquals(listOf<NeedPart>(NeedPart.Code("K7TQ 92HD", "PIN", canCopy = true)), whatsapp.needParts)
    }

    @Test fun showOnComputerUsesDesktopSurfaceWordsAndBindsByRoleNeverLabel() {
        val handOff = """[{"id":"opt","label":"Open on desktop","looks":true,"role":"show-on-computer"}]"""
        val tray = fixCard(handOff, surface = "tray")
        assertEquals("Puts this in Life’s tray on your computer.", tray.effect(tray.options[0], now, clock24))
        val neutral = fixCard(handOff)
        assertEquals("Puts this in Life on your computer.", neutral.effect(neutral.options[0], now, clock24))
        val labelOnly = fixCard("""[{"id":"raise","label":"Show on my computer"},{"id":"keep","label":"Keep"}]""", "fix:budget/2026-12", doneSeenBy = null)
        assertNull(labelOnly.recommended)
        assertNull(labelOnly.effect(labelOnly.options[0], now, clock24))
        assertNull(SendTap.outOfReachReason(labelOnly.options[0], labelOnly))
    }

    @Test fun realShownAnswerFixtureDecodesStructuredNextStepAndServerWinsResolution() {
        val shown = decoded<AnswerResult>(fixture("answer_request_for_owner_fix_shown_on_computer.json"))
        val handoff = shown.computerHandoff!!
        assertEquals(ComputerHandoff.State.SHOWN, handoff.state)
        assertEquals("Allow Life under Accessibility, then check Messages again", handoff.nextStep)
        assertTrue(shown.leavesOpen)
        assertFalse(succeeded(shown).isConfirmed(isSend = false))

        val option = """[{"id":"show-on-computer","label":"Show on my computer","looks":true,"role":"show-on-computer"}]"""
        fun wire(state: String, at: String, acknowledged: String? = null) =
            """{"id":"${handoff.id}","title":"T","state":"$state","requestedAt":"$at","acknowledgedAt":${acknowledged?.let { "\"$it\"" }}}"""
        fun on(wire: String?) = fixCard(option, handoff.id, handoff = wire)
        val (first, later) = "2026-11-18T10:00:00.000Z" to "2026-11-18T10:05:00.000Z"
        // Once Life's word is that nothing waits, a stale one of the phone's never brings it back; before the first read it stands in.
        assertNull(on(null).resolvedComputerHandoff(handoff))
        assertEquals(handoff, on(null).resolvedComputerHandoff(handoff, isBeforeFirstRefresh = true))
        assertEquals(ComputerHandoff.State.SHOWN, on(wire("pending", first)).resolvedComputerHandoff(handoff)?.state)
        assertEquals(ComputerHandoff.State.PENDING, on(wire("pending", later)).resolvedComputerHandoff(handoff)?.state)
        val local = decoded<ComputerHandoff>(wire("pending", first))
        assertEquals(ComputerHandoff.State.SHOWN, on(wire("shown", first, "2026-11-18T10:00:01.000Z")).resolvedComputerHandoff(local)?.state)
        assertNull(on(null).resolvedComputerHandoff(decoded(wire("future-state", first)), isBeforeFirstRefresh = true))
    }

    @Test fun agentTextNeedStaysInRowsWhileFixPinNeedProducesCodeTile() {
        val card = fixCard(
            """[{"id":"done","label":"Done"}]""", "dec_text_1", "agent question", null,
            needs = """[{"kind":"text","label":"PIN","text":"K7TQ 92HD","copy":true,"line":"PIN: K7TQ 92HD"}]""",
        )
        assertEquals("PIN: K7TQ 92HD", (card.needParts.single() as NeedPart.Rows).rows.first().text)
    }

    /** The card's half of `chatReconnectUsesTheMatchingPhoneFlowAndRespectsPendingPINs`: a PIN that waits is that network's. */
    @Test fun aPendingPINIsItsOwnNetworks() {
        val pin = fixCard(
            "[]", "fix:signed-out/line", doneSeenBy = null, needs = """[{"kind":"text","line":"PIN: 1234","label":"PIN","text":"1234"}]""",
        )
        assertEquals("fix:signed-out/line", pin.signInPINRef("line"))
        assertNull(pin.signInPINRef("messenger"))
        assertNull(pin.phoneSignInNetwork)
    }

    @Test fun runtimeApprovalCardCanContinueOnlyWhenOutdatedAndNotContinued() {
        fun item(state: String, isOpen: Boolean, continuedAt: String? = null): RequestThreadItem {
            val continued = continuedAt?.let { ""","continuedAt":"$it"""" }.orEmpty()
            val raw = """
                {
                  "ref":"req_rt_1",
                  "state":"$state",
                  "isOpen":$isOpen,
                  "requestForOwner":{
                    "ref":"req_rt_1",
                    "cardVersion":"v1",
                    "group":"agent question",
                    "title":"Run this command?",
                    "question":"Run ls",
                    "asker":"agent",
                    "options":[{"id":"allow","label":"Allow"}],
                    "clips":[],
                    "likelyPeople":[],
                    "links":[],
                    "runtimeApproval":{"threadId":"t1","requestId":"r1","source":"ask_life"}$continued
                  }
                }
            """.trimIndent()
            return RequestThreadItem.of(
                kotlinx.serialization.json.Json.parseToJsonElement(raw) as kotlinx.serialization.json.JsonObject,
            )!!
        }

        val outdated = item("outdated", isOpen = false)
        assertEquals("r1", outdated.asked?.runtimeApproval?.requestId)
        assertTrue(outdated.canContinueRuntimeApproval)

        assertFalse(item("outdated", isOpen = false, continuedAt = "2027-01-02T12:00:00Z").canContinueRuntimeApproval)
        assertFalse(item("needs_you", isOpen = true).canContinueRuntimeApproval)
        assertFalse(item("settled", isOpen = false).canContinueRuntimeApproval)
    }
}
