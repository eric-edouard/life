package com.ericedouard.life.messaging

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionProof
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.CHECK_WHO_FIRST
import com.ericedouard.life.answers.ChatAnswer
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.DraftBarState
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.UnsureSend
import com.ericedouard.life.answers.wireJson
import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.thread.Handed
import com.ericedouard.life.thread.LiveAnswer
import com.ericedouard.life.thread.ThreadEntry
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests covering all 25 rules of M6a (M3c draft UI wiring + Draft a reply + ChatSends "Life's drafts on this page"). */
class DraftReplyAndChatDraftsTest {
    private val wa = ChatRef("whatsapp", "5550001@s.whatsapp.net")
    private val tg = ChatRef("telegram", "42")
    private val t0 = Instant.parse("2026-12-24T12:00:00Z")

    private fun msg(id: String = "msg:whatsapp|1", chat: ChatRef = wa, fromMe: Boolean = false) =
        ChatMessage(id = id, chat = chat.description, at = t0, fromMe = fromMe, text = "hi")

    private fun sendOpt(id: String = "send") = RequestForOwner.Option(id = id, label = "Send", outgoing = true)
    private fun discardOpt(id: String = "discard") = RequestForOwner.Option(id = id, label = "Discard", discards = true, role = RequestForOwner.Option.Role.DISCARD)

    private fun draft(
        ref: String = "dec_1",
        version: String = "v1",
        text: String = "Sounds good",
        channel: String? = "whatsapp",
        from: String? = null,
        fields: Set<String> = setOf("channel", "to", "text"),
        options: List<RequestForOwner.Option> = listOf(sendOpt(), discardOpt()),
        revision: RequestForOwner.Revision? = null,
        handEditedAt: String? = null,
        bubblesByOwner: List<Int> = emptyList(),
        isRecipientGuessed: Boolean = false,
        isRevisable: Boolean = true,
        edits: List<String> = listOf("Shorter", "Warmer"),
        files: List<Draft.File> = emptyList(),
    ) = ChatPageDraft(
        requestForOwner = ref,
        cardVersion = version,
        draft = Draft(
            to = "Pat Sample",
            channel = channel,
            from = from,
            text = text,
            files = files,
            fields = fields,
        ),
        options = options,
        revision = revision,
        handEditedAt = handEditedAt,
        bubblesByOwner = bubblesByOwner,
        isRecipientGuessed = isRecipientGuessed,
        isRevisable = isRevisable,
        edits = edits,
    )

    private fun entry(
        id: String = "e1",
        phase: ThreadEntry.Phase = ThreadEntry.Phase.Sending,
        words: String = DraftReplyAsk.WORDS,
        screen: AskedFrom? = DraftReplyAsk.screen(wa),
        key: String = "key-$id",
        handed: List<Handed> = emptyList(),
        why: String? = null,
    ) = ThreadEntry(
        id = id,
        at = t0,
        phase = phase,
        words = words,
        key = key,
        screen = screen,
        handed = handed,
        why = why,
    )

    private class FakeDoor(var onAnswer: suspend (ChatAnswer, Boolean) -> ChatAnswerEnd = { _, _ -> ChatAnswerEnd.OutOfReach }) : ChatSendDoor {
        override suspend fun askAndSend(
            card: OwnerComposedMessage,
            isReachable: () -> Boolean,
            sameSecond: () -> List<String>,
            asked: (ref: String, cardVersion: String) -> Unit,
        ): ChatAnswerEnd = ChatAnswerEnd.OutOfReach

        override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean): ChatAnswerEnd =
            ChatAnswerEnd.OutOfReach

        override suspend fun answerDraft(answer: ChatAnswer, isReachable: () -> Boolean): ChatAnswerEnd =
            onAnswer(answer, isReachable())
    }

    // --- Part B: DraftReplyAsk ---

    @Test fun draftReplyAskConstantsAndScreen() {
        assertEquals("Draft a reply", DraftReplyAsk.WORDS)
        assertEquals("messaging", DraftReplyAsk.TAB)
        assertEquals(AskedFrom(open = wa.description, tab = "messaging"), DraftReplyAsk.screen(wa))
    }

    @Test fun draftReplyAskChatRefGuards() {
        val target = ChatPageTarget.Person("person:pat_sample")
        assertEquals(wa, DraftReplyAsk.chatRef(target, newest = msg(chat = wa), hasLater = false, hasDraft = false, hasOutgoing = false))
        assertEquals(tg, DraftReplyAsk.chatRef(ChatPageTarget.Chat(tg), newest = msg(chat = wa), hasLater = false, hasDraft = false, hasOutgoing = false))
        assertNull(DraftReplyAsk.chatRef(target, newest = null, hasLater = false, hasDraft = false, hasOutgoing = false))
        assertNull(DraftReplyAsk.chatRef(target, newest = msg(), hasLater = true, hasDraft = false, hasOutgoing = false))
        assertNull(DraftReplyAsk.chatRef(target, newest = msg(), hasLater = false, hasDraft = true, hasOutgoing = false))
        assertNull(DraftReplyAsk.chatRef(target, newest = msg(), hasLater = false, hasDraft = false, hasOutgoing = true))
    }

    // --- Part B: DraftReply pure state ---

    @Test fun findEntryFollowsDraftAskIdElseLastMatchingUnderWayNotEnded() {
        val matching = entry(id = "e1", phase = ThreadEntry.Phase.Sending)
        val ended = entry(id = "e2", phase = ThreadEntry.Phase.Sending)
        val otherChat = entry(id = "e3", phase = ThreadEntry.Phase.Sending, screen = DraftReplyAsk.screen(tg))
        val otherWords = entry(id = "e4", phase = ThreadEntry.Phase.Sending, words = "Hi")
        val handedRunning = entry(id = "e5", phase = ThreadEntry.Phase.Answered, handed = listOf(Handed(running = true)))

        assertEquals("e2", DraftReply.findEntry(listOf(matching, ended), "e2", ChatPageTarget.Chat(wa), msg(), emptySet())?.id)
        assertEquals("e5", DraftReply.findEntry(listOf(matching, ended, otherChat, otherWords, handedRunning), null, ChatPageTarget.Chat(wa), msg(), setOf("e2"))?.id)
        assertNull(DraftReply.findEntry(listOf(matching, otherChat, otherWords), null, ChatPageTarget.Chat(wa), msg(), setOf("e1")))
    }

    @Test fun stepOfNeverSaysSending() {
        assertEquals("Waiting for your computer…", DraftReply.stepOf(entry(phase = ThreadEntry.Phase.Waiting), live = null))
        assertEquals("Thinking…", DraftReply.stepOf(entry(phase = ThreadEntry.Phase.Sending), live = null))
        assertEquals("Thinking…", DraftReply.stepOf(entry(phase = ThreadEntry.Phase.Sending), live = LiveAnswer()))
        assertEquals("Offline", DraftReply.stepOf(entry(phase = ThreadEntry.Phase.Sending), live = LiveAnswer(), isOffline = true))
    }

    @Test fun writingIsNullWhenNotDraftingAndUsesAskSlotId() {
        val sending = entry(id = "ask-42", phase = ThreadEntry.Phase.Sending)
        val writing = DraftReply.writing(sending, ChatPageTarget.Chat(wa), msg(), live = null)
        assertEquals("ask-ask-42", writing?.id)
        assertEquals("whatsapp", writing?.channel)
        assertEquals("Thinking…", writing?.step)

        val answered = entry(id = "ask-42", phase = ThreadEntry.Phase.Answered)
        assertTrue(DraftReply.isLanding(answered))
        assertTrue(DraftReply.isDrafting(answered))
        assertNotNull(DraftReply.writing(answered, ChatPageTarget.Chat(wa), msg(), live = null))

        val failed = entry(id = "ask-42", phase = ThreadEntry.Phase.Failed, why = "Agent off")
        assertFalse(DraftReply.isDrafting(failed))
        assertNull(DraftReply.writing(failed, ChatPageTarget.Chat(wa), msg(), live = null))
        assertEquals("Agent off", DraftReply.failure(failed))
    }

    // --- Part B: ChatSends "Life's drafts on this page" ---

    @Test fun firstReadIsBaselineNeverSweeps() {
        val sends = ChatSends(FakeDoor())
        val d = draft(ref = "dec_a", version = "v1")
        sends.reads(listOf(d))
        assertFalse(sends.isNew(d))
        assertFalse(sends.takesSweep(d, listOf(d)))
    }

    @Test fun askBubbleSlotTransfersToArrivingDraftAndEndsAsk() {
        val sends = ChatSends(FakeDoor())
        sends.reads(emptyList())
        sends.asked("e1")
        assertEquals("e1", sends.draftAskID)

        val arrived = draft(ref = "dec_a", version = "v1")
        sends.reads(listOf(arrived))
        assertEquals("ask-e1", sends.slot("dec_a", listOf(arrived)))
        assertNull("matching ask should end once draft lands in its slot", sends.draftAskID)
        assertTrue("e1" in sends.endedAsks)
        assertTrue(sends.takesSweep(arrived, listOf(arrived)))
        assertFalse("sweep happens only once", sends.takesSweep(arrived, listOf(arrived)))
        assertEquals("ask-e1", sends.slot("dec_a", listOf(arrived)))
    }

    @Test fun draftLandingAfterStopIsThereNeverAnnouncedOrWaiting() {
        val sends = ChatSends(FakeDoor())
        sends.reads(emptyList())
        sends.asked("e1")
        sends.endAsk(isStopped = true)
        assertTrue("e1" in sends.endedAsks)
        assertNull(sends.draftAskID)

        val late = draft(ref = "dec_late", version = "v1")
        sends.reads(listOf(late))
        assertTrue("dec_late" in sends.lateDrafts)
        assertFalse(sends.isNew(late))
        assertFalse(sends.takesSweep(late, listOf(late)))
        assertFalse("late draft must not count as waiting", DraftReply.hasWaitingDraft(listOf(late), sends))
    }

    @Test fun newerIncomingMessageClearsStopSoLaterDraftCountsAsNew() {
        val sends = ChatSends(FakeDoor())
        sends.reads(emptyList())
        assertFalse(sends.newestChanged("m1", isIncoming = true))
        sends.asked("e1")
        sends.endAsk(isStopped = true)

        // Reopening with the same newest message ID must keep Stop suppression intact.
        assertFalse(sends.newestChanged("m1", isIncoming = true))
        val late = draft(ref = "dec_still_late", version = "v1")
        sends.reads(listOf(late))
        assertTrue("dec_still_late" in sends.lateDrafts)
        assertFalse(sends.isNew(late))

        // A genuinely newer incoming message clears Stop suppression.
        assertTrue(sends.newestChanged("m2", isIncoming = true))
        val after = draft(ref = "dec_after", version = "v1")
        sends.reads(listOf(after))
        assertFalse("dec_after" in sends.lateDrafts)
        assertTrue(sends.isNew(after))
        assertTrue(DraftReply.hasWaitingDraft(listOf(after), sends))
    }

    @Test fun genuinelyNewerMessageDetachesActiveDraftAsk() {
        val sends = ChatSends(FakeDoor())
        sends.newestChanged("m1", isIncoming = true)
        sends.asked("e1")
        assertEquals("e1", sends.draftAskID)

        // Same newest ID keeps ask attached.
        assertFalse(sends.newestChanged("m1", isIncoming = true))
        assertEquals("e1", sends.draftAskID)

        // Genuinely newer message ends and detaches the active ask.
        assertTrue(sends.newestChanged("m2", isIncoming = true))
        assertNull(sends.draftAskID)
        assertTrue("e1" in sends.endedAsks)
    }

    @Test fun mailDraftBearingChannelUsesLifeOnlyReach() = runBlocking {
        val checkedChannels = mutableListOf<String?>()
        val door = FakeDoor { _, reachable ->
            assertTrue(reachable)
            ChatAnswerEnd.Answered("dec_mail", ActionState.Succeeded(ActionProof.Recorded))
        }
        val sends = ChatSends(
            door = door,
            isDraftReachable = { channel ->
                checkedChannels += channel
                channel == null
            },
        )
        val mailWithChannel = draft(
            ref = "dec_mail",
            channel = "gmail",
            from = "me@example.com",
            fields = setOf("from", "to", "text", "channel"),
        )
        val end = sends.answerDraft(
            ChatAnswer.Card(AnswerRequest("dec_mail", listOf("send"), "v1")),
            ref = "dec_mail",
            shown = mailWithChannel,
            channel = null,
        )
        assertTrue(end is ChatAnswerEnd.Answered)
        assertEquals(listOf<String?>(null), checkedChannels)
    }

    @Test fun changedDraftKeepsOriginalBubbleSlot() {
        val sends = ChatSends(FakeDoor())
        val original = draft(
            ref = "dec_old",
            version = "v1",
            revision = RequestForOwner.Revision(at = "2026-12-24T12:00:00Z", words = "shorter", state = RequestForOwner.Revision.State.REDOING),
        )
        sends.reads(listOf(original))
        assertEquals("dec_old", sends.slot("dec_old", listOf(original)))

        // Life replaces old card with new card in the same bubble slot.
        val replacement = draft(ref = "dec_new", version = "v1")
        sends.reads(listOf(replacement))
        assertEquals("dec_old", sends.slot("dec_new", listOf(replacement)))
        assertTrue(sends.takesSweep(replacement, listOf(replacement)))
        assertEquals("dec_old", sends.slot("dec_new", listOf(replacement)))
    }

    @Test fun stoppedChangeSuppressesReplacementDraftAsLate() {
        val sends = ChatSends(FakeDoor())
        val original = draft(
            ref = "dec_old",
            version = "v1",
            revision = RequestForOwner.Revision(at = "2026-12-24T12:00:00Z", words = "shorter", state = RequestForOwner.Revision.State.REDOING),
        )
        sends.reads(listOf(original))
        sends.stopChange("dec_old", "v1")
        assertTrue(sends.isChangeStopped("dec_old", "v1"))

        val replacement = draft(ref = "dec_new", version = "v1")
        sends.reads(listOf(replacement))
        assertTrue("dec_new" in sends.lateDrafts)
        assertFalse(sends.isNew(replacement))
    }

    @Test fun handEditedDraftNeverSweepsAsNew() {
        val sends = ChatSends(FakeDoor())
        sends.reads(emptyList())
        val mine = draft(ref = "dec_mine", version = "v2", handEditedAt = "2026-12-24T12:01:00Z")
        sends.reads(listOf(mine))
        assertFalse(sends.isNew(mine))
        assertFalse(sends.takesSweep(mine, listOf(mine)))
    }

    // --- Part A: Discards, foot slots, reach, bar state ---

    @Test fun openDraftsFiltersOnlyDiscardedMatchingVersion() {
        val v1 = draft(ref = "dec_a", version = "v1")
        val v2 = draft(ref = "dec_a", version = "v2")
        val gone = mapOf("dec_a" to AnswerRequest("dec_a", listOf("discard"), cardVersion = "v1"))
        assertTrue(DraftReply.openDrafts(listOf(v1), gone, emptySet()).isEmpty())
        assertEquals(listOf(v2), DraftReply.openDrafts(listOf(v2), gone, emptySet()))
        // Regression case `own-message-over-draft`: one his own message took the place of is out, whatever its version.
        assertTrue(DraftReply.openDrafts(listOf(v2), gone, setOf("dec_a")).isEmpty())
    }

    @Test fun draftFootSlotsPlacesGoneActiveFirstThenOpenThenWriting() = runBlocking {
        val door = FakeDoor { _, _ ->
            ChatAnswerEnd.Answered("dec_gone", ActionState.Succeeded(ActionProof.Recorded))
        }
        val sends = ChatSends(door)
        // Hold an active draft send in memory by keeping door pending.
        val deferred = CompletableDeferred<ChatAnswerEnd>()
        val busyDoor = FakeDoor { _, _ -> deferred.await() }
        val busySends = ChatSends(busyDoor)
        val sentDraft = draft(ref = "dec_gone", version = "v1")
        val openDraft = draft(ref = "dec_open", version = "v1")
        val job = async(Dispatchers.Unconfined) {
            busySends.answerDraft(ChatAnswer.Card(AnswerRequest("dec_gone", listOf("send"), "v1")), "dec_gone", shown = sentDraft)
        }
        val writing = DraftReply.Writing(id = "ask-9", channel = "whatsapp", step = "Thinking…")
        val slots = draftFootSlots(listOf(openDraft), busySends, writing)
        assertEquals(listOf("dec_gone", "dec_open", "ask-9"), slots.map { it.id })
        assertNotNull(slots[0].active)
        assertNull(slots[1].active)
        assertNotNull(slots[2].writing)
        deferred.complete(ChatAnswerEnd.OutOfReach)
        job.await()
        assertEquals(emptyList<DraftFootSlot>(), draftFootSlots(emptyList(), sends, null))
    }

    @Test fun whyNotSendRespectsLifeNetworkMailGuessRedraftAndUnshownFields() {
        val waDown = listOf(ListedNetwork("whatsapp", "WhatsApp", state = "disconnected", why = "Phone link off"))
        val waOk = listOf(ListedNetwork("whatsapp", "WhatsApp", state = "ready"))

        assertEquals("Your computer is offline", draft().whyNotSend(DRAWN_DRAFT_FIELDS, true, true, waOk))
        assertEquals("Phone link off.", draft().whyNotSend(DRAWN_DRAFT_FIELDS, false, true, waDown))
        assertNull(draft().whyNotSend(DRAWN_DRAFT_FIELDS, false, true, waOk))
        assertEquals(PAIR_AGAIN_TO_SEND, draft().whyNotSend(DRAWN_DRAFT_FIELDS, false, false, waOk))

        // Mail checks Life reach alone (ignores WhatsApp / typed-code pairing).
        val mail = draft(channel = null, from = "me@example.com", fields = setOf("from", "to", "text"))
        assertNull(mail.whyNotSend(DRAWN_DRAFT_FIELDS, false, false, waDown))
        assertEquals("Your computer is offline", mail.whyNotSend(DRAWN_DRAFT_FIELDS, true, true, waOk))

        // Guessed recipient, redoing, and unshown fields block Send; drawn files allow Send.
        assertEquals(
            "Life isn’t sure who this goes to. Check who it is, then send.",
            draft(isRecipientGuessed = true).whyNotSend(DRAWN_DRAFT_FIELDS, false, true, waOk),
        )
        assertNotNull(draft(revision = RequestForOwner.Revision("2026-12-24T12:00:00Z", "shorter", RequestForOwner.Revision.State.REDOING)).whyNotSend(DRAWN_DRAFT_FIELDS, false, true, waOk))
        val withFile = draft(files = listOf(Draft.File("a.pdf", 12)), fields = setOf("channel", "to", "text", "files"))
        assertNull(withFile.whyNotSend(DRAWN_DRAFT_FIELDS, false, true, waOk))
        val withPhoto = draft(files = listOf(Draft.File("a.png", 12, mime = "image/png")), fields = setOf("channel", "to", "text", "files"))
        assertNull(withPhoto.whyNotSend(DRAWN_DRAFT_FIELDS, false, true, waOk))
        val withUnknown = draft(files = listOf(Draft.File("a.pdf", 12)), fields = setOf("channel", "to", "text", "files", "somethingNew"))
        assertEquals("Review and send on your computer", withUnknown.whyNotSend(DRAWN_DRAFT_FIELDS, false, true, waOk))
        assertEquals("Review and send on your computer", draft().copy(draft = null).whyNotSend(DRAWN_DRAFT_FIELDS, false, true, waOk))
    }

    /** Regression case `guessed-recipient-has-a-way`: a guess Life asks about waits for his answer; one it never asked about, or he
     * said he doesn't care about, has no question to open, so only what holds any other Send holds it. */
    @Test fun onlyAGuessLifeAsksAboutHoldsItsSend() {
        val guessed = draft(isRecipientGuessed = true)
        val card = guessed.toRequestForOwner("Pat Sample")
        val asked = RequestThreadItem("dec_1", card = card.copy(confirm = listOf(card.copy(ref = "person:inf_pat"))))
        val unasked = RequestThreadItem("dec_1", card = card)
        assertEquals(listOf(true, false), listOf(asked, unasked).map { it.asksWho })
        // Not read yet, or not readable here: it counts as asked.
        assertTrue((null as RequestThreadItem?).asksWho)
        assertTrue(RequestThreadItem("dec_1").asksWho)

        fun why(item: RequestThreadItem?, draft: ChatPageDraft = guessed, isOffline: Boolean = false, isPaired: Boolean = true, state: String = "ready") =
            draft.whyNotSend(
                DRAWN_DRAFT_FIELDS, isOffline, isPaired, listOf(ListedNetwork("whatsapp", "WhatsApp", state = state, why = "WhatsApp signed you out")),
                isWhoAsked = item.asksWho,
            )
        assertEquals(CHECK_WHO_FIRST, why(asked))
        assertEquals(CHECK_WHO_FIRST, why(null))
        assertNull(why(unasked))
        // Who it goes to comes before the sign-in, and every other hold stands for a guess nobody asks about.
        assertEquals(CHECK_WHO_FIRST, why(asked, state = "signed_out"))
        assertEquals("WhatsApp signed you out.", why(unasked, state = "signed_out"))
        assertEquals("Your computer is offline", why(unasked, isOffline = true))
        assertEquals(PAIR_AGAIN_TO_SEND, why(unasked, isPaired = false))
        val redoing = guessed.copy(revision = RequestForOwner.Revision("2026-12-24T12:00:00Z", "shorter", RequestForOwner.Revision.State.REDOING))
        assertEquals("Life is changing it. Send waits for the new words.", why(unasked, redoing))
    }

    @Test fun chatDraftBarStateMayHaveGoneNeverOffersRetryAndHandEditKeepsNotSent() {
        val sends = ChatSends(FakeDoor())
        val d = draft()
        val unsureFailure = ActionFailure("May have gone", isRetryAllowed = false, mayHaveHappened = true)
        val unsureState = chatDraftBarState(
            DraftFootSlot("dec_1", draft = d),
            ActionState.Failed(unsureFailure),
            tappedOption = "send",
            sendOptionId = "send",
            sends = sends,
        )
        assertEquals(DraftBarState.MayHaveGone, unsureState)
        assertEquals(listOf(DraftBarState.Control.CHECK), unsureState.controls)

        val handEdited = draft(handEditedAt = "2026-12-24T12:00:00Z")
        val handEditedState = chatDraftBarState(
            DraftFootSlot("dec_1", draft = handEdited),
            ActionState.Failed(ActionFailure("WhatsApp is down", isRetryAllowed = true)),
            tappedOption = "send",
            sendOptionId = "send",
            sends = sends,
        )
        assertTrue(handEditedState is DraftBarState.NotSent)
        assertTrue(DraftBarState.Control.TRY_AGAIN in handEditedState.controls)
    }

    @Test fun aFailedSendLifeHoldsOffersTryAgainAfterARestart() {
        val failed = draft().copy(failedSend = RequestForOwner.NotSent("2026-12-29T18:34:22Z", canRetry = true, reason = "WhatsApp isn't connected right now"))
        fun bar(d: ChatPageDraft, action: ActionState = ActionState.Idle, tapped: String? = null, isUnsure: Boolean = false) =
            chatDraftBarState(DraftFootSlot("dec_1", draft = d), action, tapped, "send", ChatSends(FakeDoor()), isUnsure = isUnsure)
        assertEquals(DraftBarState.NotSent("Not sent: WhatsApp isn't connected right now"), bar(failed))
        assertEquals(DraftBarState.Open(), bar(draft()))
        assertEquals("never beside a send that may have gone", DraftBarState.MayHaveGone, bar(failed, isUnsure = true))
        assertEquals(DraftBarState.Sending, bar(failed, ActionState.Running(), "send"))
    }

    /** A typed message macOS refused, read again with its chat: the page names the app to allow, only while Try again is there. */
    @Test fun aTypedMessageMacOSRefusedNamesItsAppOnItsPage() {
        fun bar(target: String, canRetry: Boolean = true, action: ActionState = ActionState.Idle, tapped: String? = null): DraftBarState {
            val failed = wireJson.decodeFromString<RequestForOwner.NotSent>(
                """{"at":"2027-01-02T09:00:00Z","canRetry":$canRetry,"reason":"Life isn’t allowed to use Messages","automationTarget":$target}""",
            )
            return chatDraftBarState(DraftFootSlot("dec_1", draft = draft().copy(failedSend = failed)), action, tapped, "send", ChatSends(FakeDoor()))
        }
        val line = "Not sent: Life isn’t allowed to use Messages"
        assertEquals(DraftBarState.NotSent(line, AnswerResult.AutomationTarget.MESSAGES), bar("\"messages\""))
        assertEquals(DraftBarState.NotSent(line, AnswerResult.AutomationTarget.MAIL), bar("\"mail\""))
        for (none in listOf("null", "\"calendar\"")) assertEquals(none, DraftBarState.NotSent(line), bar(none))
        assertEquals(DraftBarState.Open(line), bar("\"messages\"", canRetry = false))
        // His newest Send speaks for itself, whatever Life's older record holds.
        val down = ActionFailure("Messages is down", isRetryAllowed = true)
        assertEquals(DraftBarState.NotSent("Messages is down"), bar("\"messages\"", action = ActionState.Failed(down), tapped = "send"))
        assertEquals(DraftBarState.Sending, bar("\"messages\"", action = ActionState.Running(), tapped = "send"))
    }

    @Test fun uncertainDraftStaysMayHaveGoneAfterStopHoldingAndReopen() {
        val sends = ChatSends(FakeDoor())
        val d = draft(ref = "dec_unsure", version = "v1")
        // Simulate leaving the chat (stopHolding clears activeDrafts) and reopening with no local tapped state.
        sends.stopHolding()
        val unsureMap = mapOf("dec_unsure" to UnsureSend(cardVersion = "v1", isLifesWord = true))
        val isUnsure = isDraftUnsure(d, ActionState.Idle, "dec_unsure", unsureMap)
        assertTrue(isUnsure)
        val reopenedState = chatDraftBarState(
            DraftFootSlot("dec_unsure", draft = d, active = null),
            ActionState.Idle,
            tappedOption = null,
            sendOptionId = "send",
            sends = sends,
            isUnsure = isUnsure,
        )
        assertEquals(DraftBarState.MayHaveGone, reopenedState)
        assertEquals(listOf(DraftBarState.Control.CHECK), reopenedState.controls)

        // A newer cardVersion is a different draft and is NOT blocked by the old version's uncertainty.
        val newer = draft(ref = "dec_unsure", version = "v2")
        assertFalse(isDraftUnsure(newer, ActionState.Idle, "dec_unsure", unsureMap))
    }

    @Test fun retriedAfterUsesRemainderCardWhenStoppedPartway() {
        val base = AnswerRequest("dec_1", listOf("send"), cardVersion = "v1")
        val partial = ActionState.Failed(
            ActionFailure(
                reason = "Stopped",
                isRetryAllowed = true,
                stopped = AnswerResult.Stopped(sent = 1, of = 2, remainder = "dec_rest", remainderCardVersion = "v2", why = "stopped"),
            ),
        )
        assertEquals(AnswerRequest("dec_rest", listOf("send"), cardVersion = "v2"), base.retriedAfter(partial))
        assertEquals(base, base.retriedAfter(ActionState.Idle))
    }
}
