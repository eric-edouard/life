package com.ericedouard.life.messaging

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.CHECK_WHO_FIRST
import com.ericedouard.life.answers.ChatAnswer
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.answers.Draft
import com.ericedouard.life.answers.DraftAnswers
import com.ericedouard.life.answers.DraftBarState
import com.ericedouard.life.answers.DraftEdit
import com.ericedouard.life.answers.DraftEditStore
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.dictation.ComposerOwner
import com.ericedouard.life.dictation.Dictation
import com.ericedouard.life.dictation.DictationHost
import com.ericedouard.life.dictation.DictationRun
import com.ericedouard.life.dictation.applyLandedText
import com.ericedouard.life.files.ThreadFile
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Regression case `draft-edit-never-sent`: what he writes to change a draft is never a message to the person, and a message
 * of his own is never taken as an edit (`DraftComposerTests.swift`). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-mdpi")
class DraftComposerTest {
    @get:Rule val rule = createComposeRule()

    private val chat = ChatRef("whatsapp", "nora")
    private val page = ChatPageTarget.Chat(chat)
    private val draft = Draft(to = "Nora Lind", channel = "whatsapp", text = "See you at eight")

    private fun edit(ref: String = "dec_a", vararg words: String = arrayOf("On my way", "Ten minutes")) =
        DraftEdit(ref = ref, matter = null, original = words.toList(), cardVersion = "v1")

    @Test fun aGoneDraftGivesBackOnlyWhatHeWroteInIt() {
        val edits = DraftEditStore()
        edits.begin(edit())
        assertNull("nothing changed", edits.takeGone("dec_a"))
        assertNull(edits.activeEdit())

        edits.begin(edit())
        edits.setWords("On my way now")
        assertEquals("On my way now", edits.takeGone("dec_a"))
        assertNull(edits.activeEdit())
        assertNull("once", edits.takeGone("dec_a"))

        edits.beginChange("dec_a")
        edits.setChangeWords("dec_a", " make it shorter ")
        assertEquals("make it shorter", edits.takeGone("dec_a"))
        assertNull(edits.changingRef)
    }

    /** Away or in the background his edit is set aside: the draft gone meanwhile, his words are still his. */
    @Test fun aGoneDraftGivesBackAnEditSetAside() {
        val edits = DraftEditStore()
        edits.begin(edit())
        edits.setWords("On my way now")
        edits.onBackground()
        assertEquals("On my way now", edits.takeGone("dec_a"))
    }

    /** A save on its way is Life's to answer; refused with the draft gone, it opens again and its words come back then. */
    @Test fun aSaveOnItsWayIsNotTaken() {
        val edits = DraftEditStore()
        edits.begin(edit())
        edits.setWords("On my way now")
        edits.commit()
        assertNull(edits.takeGone("dec_a"))
        edits.saveSettled("dec_a", isTaken = false)
        assertEquals("On my way now", edits.takeGone("dec_a"))
    }

    @Test fun pencilAndSparkleAreNeverOpenTogetherAndKeepWhatHeWrote() {
        val edits = DraftEditStore()
        edits.beginChange("dec_a")
        edits.setChangeWords("dec_a", "warmer")
        edits.begin(edit())
        assertNull(edits.changingRef)
        edits.setWords("On my way now")
        edits.beginChange("dec_a")
        assertNull(edits.activeEdit())
        assertEquals("warmer", edits.changeWords("dec_a"))
        edits.closeChange(asked = true)
        assertEquals("", edits.changeWords("dec_a"))
        edits.begin(edit())
        assertEquals("On my way now", edits.activeWords())
        edits.startOver()
        assertNull(edits.activeEdit())
    }

    /** Each kind of thing his composer can hold, against each kind of draft. */
    @Test fun onlyANewMessageOfHisRemovesANewMessageDraft() {
        val store = ComposerStore<ThreadFile>()
        fun removes(draft: Draft = this.draft, hasFiles: Boolean = false) = store.removes(draft, page, hasFiles)
        store.destinations[page] = chat
        assertFalse("empty", removes())
        assertTrue("a file", removes(hasFiles = true))
        store[page] = store[page].withText("   ")
        assertFalse("spaces", removes())
        store[page] = store[page].withText("Running late")
        assertTrue(removes())
        assertFalse("a reaction", removes(draft.copy(text = null, reaction = "👍")))
        assertFalse("an edit of a sent message", removes(draft.copy(replacesMessage = "m1")))
        assertFalse("another network", removes(draft.copy(channel = "telegram")))
        store[page] = store[page].clear().edit(MessageRef("whatsapp", "whatsapp:nora/1"), chat, "Fixed")
        assertFalse("he edits a sent message", removes())
        store.stranded[page] = "x"
        store.startOver()
        assertTrue(store.destinations.isEmpty() && store.stranded.isEmpty())
    }

    @Test fun aDraftStaysAsideWhileTheMessageThatRemovesItGoes() = runBlocking {
        val gate = CompletableDeferred<ChatAnswerEnd>()
        val sends = ChatSends(object : ChatSendDoor {
            override suspend fun askAndSend(
                card: OwnerComposedMessage, isReachable: () -> Boolean, sameSecond: () -> List<String>, asked: (String, String) -> Unit,
            ): ChatAnswerEnd = gate.await()
            override suspend fun answerCard(ref: String, cardVersion: String, isReachable: () -> Boolean) = gate.await()
            override suspend fun answerDraft(answer: ChatAnswer, isReachable: () -> Boolean): ChatAnswerEnd = error("never an edit")
        })
        val mine = ComposerStore.Slot<ThreadFile>().withText("Running late").ownerComposedMessage(chat, false, emptyList(), null)!!
        val going = async { sends.send(mine, over = setOf("dec_draft")) }
        while (sends.outgoing.isEmpty()) yield()
        assertEquals(setOf("dec_draft"), sends.replaced)
        gate.complete(ChatAnswerEnd.Answered("dec_mine", ActionState.Failed(ActionFailure("Not sent", isRetryAllowed = true))))
        going.await()
        assertFalse("it did not go: the draft is back", "dec_draft" in sends.replaced)
    }

    /** Words said for a draft edit that closed as they landed are never typed among those he can send, nor the other way round. */
    @Test fun wordsLandOnlyInTheFieldTheyWereSaidFor() = runBlocking {
        val own = "chat:whatsapp|nora"
        for ((said, shown) in listOf("draft-edit:dec_a:0" to own, "draft-revise:dec_a" to own, own to "draft-edit:dec_a:0")) {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            try {
                val words = CompletableDeferred<Dictation.Written>()
                val engine = Dictation(
                    scope = scope, begin = { DictationRun(level = { 0f }, finish = { byteArrayOf(1, 2, 3) }) },
                    transcribe = { words.await() }, isPermissionRefused = { false }, sampleEveryMs = Long.MAX_VALUE,
                )
                val host = DictationHost(engine, scope) {}
                fun owner(target: String) = if (target == own) ComposerOwner.Chat(own) else ComposerOwner.Naming(target)
                host.focus(owner(said), said, said)
                engine.start()
                engine.send(said)
                host.focus(owner(shown), shown, shown)
                words.complete(Dictation.Written("make it shorter", isUnsure = false))
                val landed = engine.state.value.landed ?: continue
                var typed = ""
                var isSent = false
                applyLandedText(engine, landed, shown, typed, onApply = { typed = it }, onAutoSend = { isSent = true })
                assertEquals("$said over $shown", "", typed)
                assertFalse(isSent)
            } finally {
                scope.cancel()
            }
        }
    }

    /** A Send he spoke for, then the editor opened before the words came: they land in his composer and are not sent. */
    @Test fun openingTheEditorStopsASpokenSend() = runBlocking {
        val own = "chat:whatsapp|nora"
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val words = CompletableDeferred<Dictation.Written>()
            val engine = Dictation(
                scope = scope, begin = { DictationRun(level = { 0f }, finish = { byteArrayOf(1, 2, 3) }) },
                transcribe = { words.await() }, isPermissionRefused = { false }, sampleEveryMs = Long.MAX_VALUE,
            )
            DictationHost(engine, scope) {}.focus(ComposerOwner.Chat(own), own, own)
            engine.start()
            engine.send(own)
            engine.disarmSend()
            words.complete(Dictation.Written("On my way", isUnsure = false))
            var typed = ""
            var isSent = false
            applyLandedText(engine, engine.state.value.landed!!, own, typed, onApply = { typed = it }, onAutoSend = { isSent = true })
            assertEquals("On my way", typed)
            assertFalse(isSent)
        } finally {
            scope.cancel()
        }
    }

    /** The draft's page over its chat's: one composer going leaves the other its dictation; the last one going ends it. */
    @Test fun leavingADraftsPageKeepsItsChatsDictation() {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val engine = Dictation(
                scope = scope, begin = { DictationRun(level = { 0f }, finish = { byteArrayOf(1) }) },
                transcribe = { Dictation.Written("", isUnsure = false) }, isPermissionRefused = { false }, sampleEveryMs = Long.MAX_VALUE,
            )
            val host = DictationHost(engine, scope) {}
            val chat = ComposerOwner.Chat("chat:whatsapp|nora")
            repeat(2) {
                host.mount(chat)
                host.focus(chat, "chat:whatsapp|nora", "chat:whatsapp|nora")
            }
            host.unmount(chat)
            assertEquals(chat, host.owner)
            host.unmount(chat)
            assertEquals(ComposerOwner.Thread, host.owner)
        } finally {
            scope.cancel()
        }
    }

    @Test fun hisComposerNamesWhomItGoesTo() {
        assertEquals("Message Nora", composerPrompt("Nora Lind", isGroup = false, isLargeText = false))
        assertEquals("Message Climbing Friday", composerPrompt("Climbing Friday", isGroup = true, isLargeText = false))
        assertEquals("Message +33 6 00 00 00 01", composerPrompt("+33 6 00 00 00 01", isGroup = false, isLargeText = false))
        assertEquals("Message", composerPrompt(null, isGroup = false, isLargeText = false))
        assertEquals("Message", composerPrompt("Nora Lind", isGroup = false, isLargeText = true))
    }

    /** While he writes his own the row keeps its height, says so, and its Send is not there to tap. */
    @Test fun aFadedDraftsRowHasNoSendAndMovesNothing() {
        var isFaded by mutableStateOf(false)
        val taps = mutableListOf<String>()
        rule.setContent {
            Column(Modifier.testTag("row")) {
                DraftControlRow(
                    ChatPageDraft("dec_a", "v1", draft = draft, isRevisable = true), chat = null,
                    answers = DraftAnswers(listOf(RequestForOwner.Option("send", "Send", outgoing = true), RequestForOwner.Option("discard", "Discard", discards = true))),
                    barState = DraftBarState.Open(), whyNotSend = null, isBusy = false, isSavingEdit = false, isEditing = false, isLifeOutOfReach = false,
                    canEdit = true, isHeld = false, isFaded = isFaded, heardAt = null, appName = "WhatsApp", openUrl = null,
                    onStop = {}, onDiscard = {}, onEdit = {}, onToggleChange = {}, onUnschedule = {}, onSend = { _, _ -> taps += "send" },
                )
            }
        }
        val before = rule.onNodeWithTag("row").getUnclippedBoundsInRoot()
        isFaded = true
        rule.waitForIdle()
        rule.onNodeWithText("Sending yours removes this draft").assertIsDisplayed()
        rule.onNodeWithText("Send").assertDoesNotExist()
        rule.onNodeWithContentDescription("Edit draft").assertDoesNotExist()
        val after = rule.onNodeWithTag("row").getUnclippedBoundsInRoot()
        assertEquals(before.bottom - before.top, after.bottom - after.top)
        isFaded = false
        rule.onNodeWithText("Send").performClick()
        assertEquals(listOf("send"), taps)
    }

    /** Regression case `guessed-recipient-has-a-way`: Send waits for who it is, the row opens that question, and only a new tap sends. */
    @Test fun aGuessedRecipientOffersItsQuestionAndNeverSends() {
        var why by mutableStateOf<String?>(CHECK_WHO_FIRST)
        val taps = mutableListOf<String>()
        rule.setContent {
            Column {
                DraftControlRow(
                    ChatPageDraft("dec_a", "v1", draft = draft, isRevisable = true), chat = null,
                    answers = DraftAnswers(listOf(RequestForOwner.Option("send", "Send", outgoing = true), RequestForOwner.Option("discard", "Discard", discards = true))),
                    barState = DraftBarState.Open(), whyNotSend = why, onCheckWho = { taps += "who" }, isBusy = false, isSavingEdit = false,
                    isEditing = false, isLifeOutOfReach = false, canEdit = true, isHeld = false, heardAt = null, appName = "WhatsApp", openUrl = null,
                    onStop = {}, onDiscard = { taps += "discard" }, onEdit = {}, onToggleChange = {}, onUnschedule = {}, onSend = { _, _ -> taps += "send" },
                )
            }
        }
        rule.onNodeWithText("Send").performClick()
        assertEquals(emptyList<String>(), taps)
        rule.onNodeWithText("Check who").performClick()
        rule.onNodeWithContentDescription("Discard").performClick()
        assertEquals(listOf("who", "discard"), taps)
        // Held for anything else, it offers no question.
        why = "WhatsApp isn’t connected."
        rule.onNodeWithText("Check who").assertDoesNotExist()
        why = null
        rule.waitForIdle()
        assertEquals(listOf("who", "discard"), taps)
        rule.onNodeWithText("Send").performClick()
        assertEquals(listOf("who", "discard", "send"), taps)
    }

    /** Regression case `guessed-recipient-has-a-way`: he doesn't care who it is, so the question goes and Send names the guess; only his tap sends. */
    @Test fun aDeclinedGuessIsNamedOnSendAndWaitsForHisTap() {
        var why by mutableStateOf<String?>(CHECK_WHO_FIRST)
        val taps = mutableListOf<String>()
        rule.setContent {
            Column {
                DraftControlRow(
                    ChatPageDraft("dec_a", "v1", draft = draft, isRevisable = true, isRecipientGuessed = true), chat = null,
                    answers = DraftAnswers(listOf(RequestForOwner.Option("send", "Send", outgoing = true))),
                    barState = DraftBarState.Open(), whyNotSend = why, onCheckWho = { taps += "who" }, isBusy = false, isSavingEdit = false,
                    isEditing = false, isLifeOutOfReach = false, canEdit = true, isHeld = false, heardAt = null, appName = "WhatsApp", openUrl = null,
                    onStop = {}, onDiscard = {}, onEdit = {}, onToggleChange = {}, onUnschedule = {}, onSend = { _, _ -> taps += "send" },
                )
            }
        }
        rule.onNodeWithText("Send to ~ Nora Lind").performClick()
        assertEquals(emptyList<String>(), taps)
        why = null
        rule.waitForIdle()
        rule.onNodeWithText("Check who").assertDoesNotExist()
        assertEquals(emptyList<String>(), taps)
        rule.onNodeWithText("Send to ~ Nora Lind").performClick()
        assertEquals(listOf("send"), taps)
    }

    /** What holds Send keeps its room, button and all, while he writes his own or his edit saves. */
    @Test fun aHeldDraftsWayOutKeepsItsRoom() {
        var isFaded by mutableStateOf(false)
        var isSaving by mutableStateOf(false)
        var held by mutableStateOf<HeldSend?>(null)
        rule.setContent {
            Column(Modifier.testTag("row")) {
                DraftControlRow(
                    ChatPageDraft("dec_a", "v1", draft = draft, isRevisable = true), chat = null,
                    answers = DraftAnswers(listOf(RequestForOwner.Option("send", "Send", outgoing = true))),
                    barState = DraftBarState.Open(), whyNotSend = held?.why ?: CHECK_WHO_FIRST, held = held, isBusy = false, isSavingEdit = isSaving,
                    isEditing = false, isLifeOutOfReach = false, canEdit = true, isHeld = false, isFaded = isFaded, heardAt = null, appName = "WhatsApp", openUrl = null,
                    onStop = {}, onDiscard = {}, onEdit = {}, onToggleChange = {}, onUnschedule = {}, onSend = { _, _ -> },
                )
            }
        }
        fun height() = rule.onNodeWithTag("row").getUnclippedBoundsInRoot().let { it.bottom - it.top }
        for ((hold, button) in listOf(null to "Check who", HeldSend(SendBlocker.SIGNED_OUT, "Signed out.", SendRecovery.Reconnect("whatsapp")) to "Reconnect")) {
            held = hold
            rule.onNodeWithText(button).assertIsDisplayed()
            val before = height()
            isFaded = true
            rule.onNodeWithText("Sending yours removes this draft").assertIsDisplayed()
            rule.onNodeWithText(button).assertDoesNotExist()
            assertEquals(button, before, height())
            isFaded = false
            isSaving = true
            rule.onNodeWithText("Saving…").assertIsDisplayed()
            assertEquals(button, before, height())
            isSaving = false
            rule.onNodeWithText(button).assertIsDisplayed()
            assertEquals(button, before, height())
        }
    }

    /** The editor's only way out for his words is the draft's card. */
    @Test fun theEditorHasATickOrASparkleAndNoSend() {
        var kind by mutableStateOf(DraftEditKind.ByHand)
        var gone = 0
        var closed = 0
        rule.setContent {
            Column {
                DraftEditorField(
                    kind, label = "Editing draft", words = "See you at nine", onWordsChange = {}, canGo = true, onGo = { gone++ }, onClose = { closed++ },
                    dictationHost = null, dictationTarget = "draft-edit:dec_a:0",
                )
            }
        }
        rule.onNodeWithContentDescription("Send").assertDoesNotExist()
        rule.onNodeWithContentDescription("Save draft").performClick()
        kind = DraftEditKind.ByWords
        rule.onNodeWithContentDescription("Send").assertDoesNotExist()
        rule.onNodeWithContentDescription("Change draft").performClick()
        rule.onNodeWithContentDescription("Stop editing").performClick()
        assertEquals(2 to 1, gone to closed)
    }

    /** "Shorter" beside words he wrote would drop them. */
    @Test fun aQuickEditIsOffOnceHeWritesHisOwnChange() {
        var words by mutableStateOf("")
        val picked = mutableListOf<String>()
        rule.setContent {
            Column {
                DraftEditorField(
                    DraftEditKind.ByWords, label = "Life changes the draft", words = words, onWordsChange = {}, canGo = true, onGo = {}, onClose = {},
                    dictationHost = null, dictationTarget = "draft-revise:dec_a", edits = listOf("Shorter"), onQuickEdit = { picked += it },
                )
            }
        }
        rule.onNodeWithText("Shorter").performClick()
        words = "Mention Friday"
        rule.onNodeWithText("Shorter").performClick()
        assertEquals(listOf("Shorter"), picked)
    }
}
