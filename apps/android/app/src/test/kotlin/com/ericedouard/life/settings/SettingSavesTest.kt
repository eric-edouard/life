package com.ericedouard.life.settings

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Changes that cross each other, by the cases of the iPhone's `SettingSavesTests`. */
class SettingSavesTest {
    private val saves = SettingSaves()

    /** Life's side of one setting: what it holds, what it was sent, and an answer it can keep waiting or refuse. */
    private class Held(var value: JsonElement) {
        val sent = mutableListOf<JsonElement>()
        val refusals = mutableListOf<String>()
        private val open = CompletableDeferred<Unit>()

        suspend fun send(next: JsonElement): SettingSave {
            sent += next
            open.await()
            refusals.removeFirstOrNull()?.let { return SettingSave.Refused(it) }
            value = next
            return SettingSave.Saved
        }

        fun answerAll() = open.complete(Unit)
        suspend fun untilSent() { while (sent.isEmpty()) yield() }
    }

    private fun texts(vararg words: String) = JsonArray(words.map(::JsonPrimitive))

    private fun CoroutineScope.change(life: Held, item: String, isIn: Boolean): Deferred<SettingSave> = async {
        saves.change("sources", read = { life.value }, by = { it.with(JsonPrimitive(item), isIn) }, send = life::send)
    }

    @Test fun quickPicksGoOneAfterTheOtherAndAPassedOneIsNeverSaidSaved() = runBlocking {
        val life = Held(JsonPrimitive("a"))
        val (b, c, d) = listOf("b", "c", "d").map(::JsonPrimitive)
        val first = async { saves.pick("level") { life.send(b) } }
        life.untilSent()
        val passed = async { saves.pick("level") { life.send(c) } }
        yield()
        val newest = async { saves.pick("level") { life.send(d) } }
        yield()
        assertEquals("one setting never waits for another", SettingSave.Saved, saves.pick("another") { SettingSave.Saved })
        assertEquals(listOf(b), life.sent)
        assertTrue(saves.isBusy("level") && !saves.isBusy("another"))
        life.answerAll()
        assertEquals(listOf(SettingSave.Saved, SettingSave.Passed, SettingSave.Saved), listOf(first, passed, newest).map { it.await() })
        assertEquals(listOf(b, d), life.sent)
    }

    // The iPhone's regression case: settings-shared-value-lost-update.
    @Test fun twoSourcesTurnedOffQuicklyBothStayOff() = runBlocking {
        val life = Held(texts("mail", "notes", "photos"))
        val changes = listOf("mail", "notes", "photos").map { change(life, it, isIn = false).also { life.untilSent() } }
        life.answerAll()
        assertTrue("a change is never passed", changes.all { it.await() == SettingSave.Saved })
        assertEquals(texts(), life.value)
    }

    @Test fun aChangeAfterARefusedOneBuildsOnWhatLifeReallyHolds() = runBlocking {
        val life = Held(texts("mail", "notes"))
        life.refusals += "Life is busy."
        val mail = change(life, "mail", isIn = false)
        life.untilSent()
        val notes = change(life, "notes", isIn = false)
        yield()
        life.answerAll()
        assertEquals(SettingSave.Refused("Life is busy."), mail.await())
        assertEquals(SettingSave.Saved, notes.await())
        assertEquals("the refused change is not slipped in with the next", texts("mail"), life.value)
    }

    @Test fun aChangeOfAValueThatCannotBeReadSendsNothing() = runBlocking {
        val life = Held(texts("mail"))
        val save = saves.change("sources", read = { null }, by = { it }, send = life::send)
        assertEquals(SettingSave.Refused(SettingSaves.UNREAD), save)
        assertTrue(life.sent.isEmpty())
    }
}
