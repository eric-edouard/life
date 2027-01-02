package com.ericedouard.life.thread

import com.ericedouard.life.connector.AskedFrom

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.PairingStore
import java.io.File
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

private fun entry(id: Int, answer: String? = null, error: String? = null, words: String? = "words $id", follows: Int? = null) =
    WireEntry(id, Instant.parse("2026-01-01T00:00:00Z"), words = words, answer = answer, error = error, follows = follows)

private val card = RequestThreadItem("dec_a", state = RequestThreadItem.State.NEEDS_YOU)

private fun ring(id: Int, ring: Int = 1, state: Reminder.State = Reminder.State.WAITING, until: Instant? = null, words: String? = null, revision: Int = 1) =
    entry(id, "Vitamins\nWith food.", words = words).copy(reminder = Reminder("rem_1", revision, ring, state, "Vitamins", until = until))

private fun page(vararg entries: WireEntry) = ThreadPage(entries.toList(), listOf(card))

class ToldTest {
    private fun textsOf(told: Told, page: ThreadPage) = told.newsOf(page).map { it.text }

    @Test fun `a first look is the baseline and later looks tell only what is new`() {
        val first = page(entry(1, "one"), entry(2))
        val told = Told.of(first)
        assertEquals(emptyList<String>(), textsOf(told, first))

        // Entry 2 got its answer, entry 3 ended on an error, entry 4 is still open.
        val second = page(entry(1, "one"), entry(2, "two"), entry(3, error = "why"), entry(4))
        assertEquals(listOf("two", "why"), textsOf(told, second))
        assertEquals(emptyList<String>(), textsOf(told.after(second), second))
    }

    @Test fun `an ask answered after a later one is still told`() {
        val told = Told.of(page(entry(10))).after(page(entry(10), entry(11, "eleven")))
        assertEquals(listOf("ten"), textsOf(told, page(entry(10, "ten"), entry(11, "eleven"))))
    }

    @Test fun `an answer that comes after an error is told, in its place`() {
        val failed = page(entry(1, error = "Life did not answer."))
        val told = Told().after(failed)
        val news = told.newsOf(page(entry(1, "one")))
        assertEquals(listOf("one"), news.map { it.text })
        assertEquals(Told().newsOf(failed).single().tag, news.single().tag)
    }

    @Test fun `blank words are no news and leave the real answer to be told`() {
        val blank = page(entry(1, ""))
        assertEquals(emptyList<String>(), textsOf(Told(), blank))
        assertEquals(listOf("one"), textsOf(Told().after(blank), page(entry(1, "one"))))
    }

    @Test fun `a late reply to his ask is told, a card and an agent's own notice are not`() {
        val late = entry(3, "late", words = null, follows = 1)
        val notice = entry(4, error = "An agent stopped.", words = null)
        assertEquals(listOf("late"), textsOf(Told(), page(late, notice)))
    }

    @Test fun `a reminder rings once per ring, under its own title, until it is answered or over`() {
        val now = Instant.parse("2026-12-23T09:00:00Z")
        val told = Told.of(page())
        val news = told.ringsOf(page(ring(1)), now).single()
        assertEquals(listOf("reminder/rem_1", "Vitamins", "With food."), listOf(news.tag, news.title, news.text))
        assertEquals("not an answer too", emptyList<String>(), textsOf(told, page(ring(1, words = "remind me"))))
        val after = told.after(page(ring(1)))
        assertEquals(0, after.ringsOf(page(ring(1)), now).size)
        assertEquals("rings again", news.tag, after.ringsOf(page(ring(2, ring = 2)), now).single().tag)
        assertEquals(0, told.ringsOf(page(ring(1, state = Reminder.State.DONE)), now).size)
        assertEquals(0, told.ringsOf(page(ring(1, until = now)), now).size)
    }

    @Test fun `a reply names the exchange it answers`() {
        val context = Told().newsOf(page(entry(4, "At eight.", words = "When is dinner?"))).single().context
        assertEquals("Reply to #4 · Ask: When is dinner? · Life: At eight.", context.title)
    }

    @Test fun `an answer brings its own sound, found by the service or by its push, and a failure none`() {
        val sound = "snd_0123456789abcdef"
        val booked = entry(2, "Booked.").copy(sound = sound)
        val failed = entry(3, error = "The site was down.").copy(sound = sound)
        assertEquals(listOf(null, sound, null), Told().newsOf(page(entry(1, "Yes."), booked, failed)).map { it.sound })
        fun pushed(entry: WireEntry) = Told().newsOfPush("thread.answered", ThreadPage(entries = listOf(entry, entry(9, "Booked.")), matchedEntryId = entry.id))?.sound
        assertEquals(sound, pushed(booked))
        assertEquals(sound, pushed(entry(4).copy(replyEntry = 9, sound = sound)))
        assertEquals(null, pushed(failed))
    }

    @Test fun `a soundless reply is told as one`() =
        assertEquals(listOf(false, true), Told().newsOf(page(entry(1, "Yes."), entry(2, "Your brief.", words = null, follows = 1).copy(isSoundless = true))).map { it.isSoundless })

    @Test fun `a late reply as Life sends it is told`() {
        val read = LifeAPI.parseThread(File("../../../fixtures/wire/life/read_life_conversation_late_reply.json").readText())
        assertEquals(true, "The plumber comes Thursday." in textsOf(Told(), read))
    }

    @Test fun `a paused press answer with no words is told`() {
        val paused = WireEntry(
            id = 7,
            at = Instant.parse("2026-01-01T00:00:00Z"),
            words = null,
            answer = "Your pendant is paused, so Life didn’t hear you.",
            pressId = "press-1",
            isPendantPaused = true,
        )
        assertEquals(listOf("Your pendant is paused, so Life didn’t hear you."), textsOf(Told(), page(paused)))
    }
}

class ToldStoreTest {
    private val life = FakeLife()
    private val shade = linkedMapOf<String, String>()
    private val heard = mutableListOf<String>()
    private var posts = 0
    private val notices = object : ThreadNotices {
        override fun post(news: Told.News, alerts: Boolean) {
            posts += 1
            shade[news.tag] = news.text
            if (alerts) heard += news.text
        }
        override fun clearAnswers() { shade.keys.removeAll { it.startsWith(Told.TAG) } }
        override fun remove(tag: String) { shade.remove(tag) }
        override fun notAnswered(tag: String) { shade[tag] = "not saved" }
        override fun clear() = shade.clear()
    }
    private val prefs = FakePreferences()
    private val pairing = PairingStore(prefs, FlipSeal(), left = notices::clear)
    private val told = ToldStore(prefs, pairing, notices)

    @After fun stop() = life.close()

    private val done = ReminderAnswer(ReminderAnswer.Word.DONE, "rem_1", 1, 1)
    private fun tap(isLocked: () -> Boolean = { false }, pause: () -> Unit = {}, save: (ReminderAnswer) -> Boolean) =
        runBlocking { told.answer(ReminderTap("A", done), isLocked, { pause() }) { save(it) } }

    private fun pair(id: String) = pairing.save(life.pair().copy(pairingId = id))

    @Test fun `what the service reads is notified once, and the screen takes it down`() {
        pair("A")
        told.notify("A", page(entry(1, "one"), entry(2)))
        assertEquals(emptyMap<String, String>(), shade)
        val next = page(entry(1, "one"), entry(2, "two"))
        told.notify("A", next)
        assertEquals(listOf("two"), shade.values.toList())
        told.shown("A", next)
        told.notify("A", next)
        assertEquals(emptyMap<String, String>(), shade)
    }

    @Test fun `a reminder rings with the thread in front too, and stands until it is answered anywhere`() {
        pair("A")
        told.notify("A", page())
        told.shown("A", page(ring(1), entry(2, "two")))
        assertEquals(listOf("With food."), shade.values.toList())
        told.shown("A", page(ring(1)))
        assertEquals(1, shade.size)
        told.notify("A", page(ring(1, state = Reminder.State.LATER)))
        assertEquals(0, shade.size)
        told.notify("A", page(ring(3, ring = 2)))
        told.answered("rem_1")
        assertEquals(0, shade.size)
    }

    @Test fun `a ring his Undo brings back stands again without a sound, and the next one rings`() {
        pair("A")
        told.notify("A", page())
        told.notify("A", page(ring(1)))
        told.notify("A", page(ring(1, state = Reminder.State.DONE)))
        assertEquals(0, shade.size)
        told.notify("A", page(ring(1, revision = 2)))
        assertEquals(1, shade.size)
        assertEquals("the same ring", 1, heard.size)
        told.notify("A", page(ring(2, ring = 2, revision = 2)))
        assertEquals(2, heard.size)
    }

    @Test fun `after an outage all that came shows, and one rings, a reminder first`() {
        pair("A")
        told.notify("A", page())
        told.notify("A", page(entry(1, "one"), ring(2), entry(3, "three")))
        assertEquals(setOf("one", "three", "With food."), shade.values.toSet())
        assertEquals(listOf("With food."), heard)
        told.notify("A", page(entry(4, "four"), entry(5, "five")))
        assertEquals(2, heard.size)
    }

    @Test fun `an answer that was not saved is said under its own pairing alone`() {
        pair("A")
        tap { false }
        assertEquals(listOf("not saved"), shade.values.toList())
        pair("B")
        tap { false }
        assertEquals(0, shade.size)
    }

    @Test fun `Done on the lock screen is saved once his PIN opens the phone, once`() {
        pair("A")
        told.notify("A", page())
        told.notify("A", page(ring(1)))
        var waits = 0
        val saved = mutableListOf<ReminderAnswer>()
        tap(isLocked = { waits < 5 }, pause = { waits++ }) { saved.add(it) }
        assertEquals(listOf(done), saved)
        assertEquals(0, shade.size)
    }

    @Test fun `Later tapped while his Done is on its way does nothing`() = runBlocking {
        pair("A")
        val saving = CompletableDeferred<Boolean>()
        val saved = mutableListOf<ReminderAnswer>()
        val first = launch(start = CoroutineStart.UNDISPATCHED) { told.answer(ReminderTap("A", done), { false }) { saved += it; saving.await() } }
        told.answer(ReminderTap("A", done.copy(answer = ReminderAnswer.Word.LATER)), { false }) { saved += it; false }
        saving.complete(true)
        first.join()
        assertEquals(listOf(done), saved)
        assertEquals(0, shade.size)
    }

    @Test fun `on a phone that stays locked nothing is saved, and he is told`() {
        pair("A")
        tap(isLocked = { true }) { error("nothing goes") }
        assertEquals(listOf("not saved"), shade.values.toList())
    }

    @Test fun `new tokens keep what he was told and its notification`() {
        pair("A")
        told.notify("A", page(entry(1)))
        told.notify("A", page(entry(1, "one")))
        pairing.swap("A", pairing.load()!!)
        assertEquals(listOf("one"), shade.values.toList())
        shade.clear()
        told.notify("A", page(entry(1, "one")))
        assertEquals(emptyMap<String, String>(), shade)
    }

    @Test fun `pairing again starts over, and nothing of the last pairing is told`() {
        pair("A")
        told.notify("A", page(entry(1)))
        pair("B")
        told.notify("B", page(entry(1, "from before")))
        assertEquals(emptyMap<String, String>(), shade)
    }

    @Test fun `pairing again takes the old notifications down and a late page of the old pairing counts for nothing`() {
        pair("A")
        told.notify("A", page(entry(90)))
        told.notify("A", page(entry(90, "old")))
        pair("B")
        assertEquals(emptyMap<String, String>(), shade)

        told.notify("A", page(entry(90, "old"), entry(91, "old too")))
        told.notify("B", page(entry(1)))
        told.notify("A", page(entry(92, "old again")))
        assertEquals(emptyMap<String, String>(), shade)
        told.notify("B", page(entry(1, "new")))
        assertEquals(listOf("new"), shade.values.toList())
    }

    @Test fun `told_now push is notified once via matchedEntryId even with null words and follows`() {
        pair("A")
        val toldNow = ThreadPage(
            entries = listOf(entry(77, answer = "Your flight gate changed to B12.", words = null, follows = null)),
            matchedEntryId = 77,
        )
        assertEquals(true, told.notifyPush("A", "thread.answered", toldNow))
        assertEquals(listOf("Your flight gate changed to B12."), shade.values.toList())
        assertEquals(1, posts)
        // Duplicate push returns true (already handled, no stand-in) without posting again.
        assertEquals(true, told.notifyPush("A", "thread.answered", toldNow))
        assertEquals(listOf("Your flight gate changed to B12."), shade.values.toList())
        assertEquals(1, posts)
    }

    @Test fun `a push that makes no sound still shows, quietly`() {
        pair("A")
        val brief = ThreadPage(entries = listOf(entry(78, answer = "Your day is clear.", words = null)), matchedEntryId = 78)
        assertEquals(true, told.notifyPush("A", "thread.answered", brief, alerts = false))
        assertEquals(listOf("Your day is clear."), shade.values.toList())
        assertEquals(emptyList<String>(), heard)
    }

    @Test fun `a soundless reply the service finds first makes no sound, nor does its push after`() {
        pair("A")
        told.notify("A", page(entry(1, "Yes.")))
        val brief = entry(78, answer = "Your day is clear.", words = null, follows = 1).copy(isSoundless = true)
        told.notify("A", page(entry(1, "Yes."), brief))
        assertEquals(true, told.notifyPush("A", "thread.answered", ThreadPage(entries = listOf(brief), matchedEntryId = 78), alerts = false))
        assertEquals(listOf("Your day is clear."), shade.values.toList())
        assertEquals(1, posts)
        assertEquals(emptyList<String>(), heard)
    }

    @Test fun `failure sentence splits cleanly per #5494`() {
        val split = ThreadNotification.failure("Life didn’t recognize your voice. Say “Hey Life” to try again.")
        assertEquals("Life didn’t recognize your voice" to "Say “Hey Life” to try again.", split)
        val newline = ThreadNotification.failure("First line\nSecond line")
        assertEquals(ThreadNotification.FAILED_TITLE to "First line\nSecond line", newline)
        val bare = ThreadNotification.failure(". Try again.")
        assertEquals(ThreadNotification.FAILED_TITLE to ". Try again.", bare)
    }

    @Test fun `calm wake-dismissed entries never trigger alerting failure notifications`() {
        val cancelled = WireEntry(
            id = 101,
            at = java.time.Instant.parse("2026-12-25T10:00:00Z"),
            words = "",
            error = com.ericedouard.life.spokenask.HeyLifeCueRouter.SPOKEN_CANCELLED_LINE,
        )
        val noRequest = WireEntry(
            id = 102,
            at = java.time.Instant.parse("2026-12-25T10:01:00Z"),
            words = "",
            error = com.ericedouard.life.spokenask.HeyLifeCueRouter.SPOKEN_NO_REQUEST_LINE,
        )
        val realFailure = WireEntry(
            id = 103,
            at = java.time.Instant.parse("2026-12-25T10:02:00Z"),
            words = "Check notes",
            error = "Something broke.",
        )
        val news = Told().newsOf(ThreadPage(entries = listOf(cancelled, noRequest, realFailure)))
        assertEquals(listOf("thread/103"), news.map { it.tag })
        assertEquals(ThreadNotification.FAILED_TITLE, news.single().title)

        val preview = ThreadNotification.of("thread.failed", ThreadPage(entries = listOf(cancelled), matchedEntryId = 101))!!
        assertEquals("Hey Life", preview.title)
        assertEquals(com.ericedouard.life.spokenask.HeyLifeCueRouter.SPOKEN_CANCELLED_LINE, preview.body)
    }

    @Test fun `hidden redacted entry resolves by server ID without leaking text`() {
        val redacted = ThreadPage(
            entries = listOf(entry(88, answer = ThreadNotification.HIDDEN_ANSWER, words = null)),
            matchedEntryId = 88,
        )
        val news = Told().newsOfPush("thread.answered", redacted)!!
        assertEquals(true, news.isHiddenRedacted)
        assertEquals(ThreadNotification.HIDDEN_ANSWER, news.text)
        assertEquals(null, news.context.title)
    }

    @Test fun `contact block renders cleanly in notification previews`() {
        val md = "Here is the number:\n```life:contact\n{\"name\":\"Clinic\",\"number\":\"+6612345678\"}\n```"
        assertEquals("Here is the number: Clinic: +6612345678", ThreadNotification.plainPreview(md))
        assertEquals("Here is the number:\n\nClinic: +6612345678", com.ericedouard.life.blocks.AnswerPart.plainText(com.ericedouard.life.blocks.AnswerPart.of(md)))
    }

    @Test fun `ReplyStore reuses written idempotency key and clears on unpair`() {
        val store = ReplyStore(FakePreferences())
        val ctx = AskedFrom(tab = "Life", title = "Reply to #1")
        val first = store.record("A", "Yes please", ctx)
        val second = store.record("A", "Yes please", ctx)
        assertEquals(first.key, second.key)
        store.clear()
        assertEquals(null, store.load())
    }

    @Test fun `ThreadActions refuses locked phone and wrong pairing`() = runBlocking {
        var pairingNow: String? = "A"
        var isLocked = true
        val stopped = mutableListOf<String>()
        val removed = mutableListOf<String>()
        val dismissed = mutableListOf<String>()
        val failed = mutableListOf<String>()
        val actions = ThreadActions(
            pairing = { pairingNow },
            isLocked = { isLocked },
            stopRun = { stopped += it; true },
            removeAppointment = { removed += it; true },
            dismiss = { dismissed += it },
            failed = { tag, _ -> failed += tag },
            pause = {},
        )
        actions.handle(ThreadActionTap("old", ThreadActionTap.Kind.STOP, "key_1", "thread/1"))
        assertEquals(0, stopped.size + failed.size)

        actions.handle(ThreadActionTap("A", ThreadActionTap.Kind.STOP, "key_1", "thread/1"))
        assertEquals(0, stopped.size)
        assertEquals(listOf("thread/1"), failed)

        isLocked = false
        actions.handle(ThreadActionTap("A", ThreadActionTap.Kind.REMOVE_APPOINTMENT, "appt_1", "push/calendar.added/id"))
        assertEquals(listOf("appt_1"), removed)
        assertEquals(listOf("push/calendar.added/id"), dismissed)
    }
}
