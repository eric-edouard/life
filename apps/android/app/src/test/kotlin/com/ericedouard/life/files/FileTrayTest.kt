package com.ericedouard.life.files

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.thread.ThreadKit.Companion.until
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** His files from the field to Life (the iPhone's `UploadsTests`), over the real client against a made-up Life. */
class FileTrayTest {
    @get:Rule val folder = TemporaryFolder()
    private val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val home = store.held!!
    private val files by lazy { PhoneFiles(File(folder.root, "tray"), File(folder.root, "sent")) { store.held?.pairingId } }
    private var clock = 1_000L
    private val api get() = store.held?.let { LifeAPI(MCPClient(store), it.pairingId) }

    @After fun stop() = life.close()

    /** `test` over a tray as the app starts it; what still runs at its end is let go. */
    private fun run(test: suspend CoroutineScope.(FileTray) -> Unit) = runBlocking {
        val job = Job()
        try {
            val scope = CoroutineScope(coroutineContext + job)
            scope.test(FileTray(files, { api }, scope, { clock }).apply { open() })
        } finally {
            job.cancel()
        }
    }

    private var made = 0
    private fun item(words: String, name: String = "$words.txt") = FileItem(folder.newFolder("new-${made++}")).apply {
        bytes.writeText(words)
        write(FileAbout(name, "text/plain"))
    }

    private fun away(isAway: Boolean) {
        store.held = if (isAway) home.copy(endpoint = home.endpoint.copy(origin = "http://127.0.0.1:1")) else home
    }

    private val FileTray.names get() = of("").map { it.name }

    @Test fun eachGoesAndIsLifes() = run { tray ->
        assertTrue(tray.put(listOf(item("a"), item("b")), ""))
        assertTrue(tray.put(listOf(item("c")), "dec_1"))
        until("all are there") { tray.all.all { it.sent != null } }
        assertEquals(listOf("a.txt", "b.txt"), tray.names)
        assertEquals(ThreadFile(FakeLife.idOf("a"), "a.txt", "text/plain", 1), tray.of("").first().sent)
        assertEquals("dec_1", tray.all.last().about.subject)
        assertEquals(setOf("a", "b", "c"), life.uploads.toSet())
    }

    @Test fun threeGoAtOnceAndTheRestInTheirOrder() = run { tray ->
        val gate = CountDownLatch(1)
        val going = AtomicInteger()
        life.files = { exchange ->
            val body = exchange.requestBody.readBytes().decodeToString()
            going.incrementAndGet()
            gate.await()
            life.uploads += body
            exchange.answer(200, """{"id":"${FakeLife.idOf(body)}","size":1}""")
        }
        tray.put("abcde".map { item("$it") }, "")
        until("three go") { going.get() == 3 }
        assertEquals(3, tray.all.count { it.job != null })
        // Removed while it goes: it stops, and the next takes its place.
        tray.remove(tray.all.first())
        until("the next goes") { going.get() == 4 }
        gate.countDown()
        until("all are there") { tray.all.all { it.sent != null } }
        assertEquals(listOf("b.txt", "c.txt", "d.txt", "e.txt"), tray.names)
    }

    @Test fun outOfReachTheyWaitAndGoOnceLifeAnswers() = run { tray ->
        away(true)
        tray.put(listOf(item("a"), item("b")), "")
        until("they wait") { tray.isWaitingForLife && tray.all.none { it.job != null } }
        assertTrue(tray.all.all { it.isUploading })
        away(false)
        tray.goAgain()
        until("all are there") { tray.all.all { it.sent != null } }
        assertEquals(2, life.uploads.size)
    }

    @Test fun whyLifeRefusesIsSaidAndATapTriesAgain() = run { tray ->
        life.files = { it.requestBody.readBytes(); it.answer(507, "The Mac’s disk is full.", "text/plain; charset=UTF-8") }
        tray.put(listOf(item("a")), "")
        until("it failed") { tray.all.single().failure != null }
        assertEquals("The Mac’s disk is full.", tray.all.single().failure)
        // Life answering again tries nothing he was told failed.
        tray.goAgain()
        assertNull(tray.all.single().job)
        life.files = null
        tray.retry(tray.all.single())
        until("it is there") { tray.all.single().sent != null }
        assertNull(tray.all.single().failure)
    }

    /** Cut in front it goes once more by itself, then he is told; cut while he was away, it is never a failure. */
    @Test fun aCutOneGoesAgain() = run { tray ->
        life.files = { it.requestBody.read(); it.close() }
        tray.put(listOf(item("a")), "")
        until("it waits") { tray.isWaitingForLife }
        tray.left()
        tray.goAgain()
        until("he is told") { tray.all.single().failure != null }

        val gate = CountDownLatch(1)
        life.files = { gate.await(); it.close() }
        tray.retry(tray.all.single())
        tray.all.single().drops = 5
        tray.left()
        gate.countDown()
        until("it waits") { tray.isWaitingForLife }
        assertNull(tray.all.single().failure)
        life.files = null
        tray.goAgain()
        until("it is there") { tray.all.single().sent != null }
    }

    @Test fun theAppsEndLosesNone() {
        run { tray ->
            tray.put(listOf(item("a")), "")
            until("it is there") { tray.all.single().sent != null }
            away(true)
            tray.put(listOf(item("b")), "")
        }
        away(false)
        // Ended as one was coming in.
        File(files.waiting(home.pairingId), "0-half").mkdirs()
        run { tray ->
            until("both are there") { tray.all.size == 2 && tray.all.all { it.sent != null } }
            assertEquals(listOf("a.txt", "b.txt"), tray.names)
        }
        assertEquals(listOf("a", "b"), life.uploads.toList())
        // Life lets go of a file no ask holds after a day.
        clock += 24 * 3_600_000L
        run { tray -> until("they went again") { life.uploads.size == 4 && tray.all.all { it.sent != null } } }
    }

    @Test fun aChatsMessageLeavesNoCopyOnThisPhone() = run { tray ->
        tray.put(listOf(item("a")), "")
        until("it is there") { tray.all.all { it.sent != null } }
        val sent = tray.of("").single().sent!!
        tray.asked("", keepsCopy = false)
        assertTrue(tray.all.isEmpty())
        assertFalse(files.sent(home.pairingId, sent)!!.exists())
    }

    @Test fun anAskTakesThemAndTheThreadKeepsACopy() = run { tray ->
        tray.put(listOf(item("a"), item("b")), "")
        until("all are there") { tray.all.all { it.sent != null } }
        val sent = tray.of("").map { it.sent!! }
        tray.asked("")
        assertTrue(tray.all.isEmpty())
        assertEquals(0, files.waiting(home.pairingId).list()!!.size)
        life.files = { error("this phone has it") }
        assertEquals("a", tray.onPhone(sent[0])!!.readText())
        // He deleted the other: its copy goes, and Life gives none.
        tray.keepSent(setOf(sent[0].id))
        life.files = { it.answer(404, "not found", "text/plain") }
        assertNull(tray.onPhone(sent[1]))
        assertNotNull(tray.onPhone(sent[0]))
        life.files = null
        assertEquals("the bytes", tray.onPhone(sent[1])!!.readText())
        assertNull(tray.onPhone(sent[1].copy(id = "file_../../x")))
    }

    @Test fun anotherPairingNeverGetsThem() = run { tray ->
        away(true)
        tray.put(listOf(item("a")), "")
        until("it waits") { tray.isWaitingForLife }
        store.held = home.copy(pairingId = "another")
        tray.goAgain()
        tray.open()
        assertTrue(tray.all.isEmpty())
        files.dropOthers()
        assertFalse(files.waiting(home.pairingId).exists())
        assertTrue(life.uploads.isEmpty())
    }

    // The two calls, by themselves

    @Test fun aFreshTokenIsAskedOnce() = runBlocking {
        life.accessToken = "access-0"
        val file = folder.newFile().apply { writeText("a") }
        assertEquals(FakeLife.idOf("a"), api!!.uploadFile(file, "text/plain"))
        assertEquals(1, life.refreshes)
    }

    @Test fun aProxysNoIsAComputerOutOfReach() = runBlocking {
        val file = folder.newFile().apply { writeText("a") }
        suspend fun failure() = runCatching { api!!.uploadFile(file, "text/plain") }.exceptionOrNull()
        life.files = { it.requestBody.readBytes(); it.answer(502, "<html>", "text/html") }
        assertEquals(LifeError.Unreachable, failure())
        life.files = { it.requestBody.readBytes(); it.answer(500, "<html>", "text/html") }
        assertEquals("Life answered 500.", (failure() as LifeError).reason)
        life.files = { it.requestBody.readBytes(); it.answer(200, """{"id":"../a"}""") }
        assertTrue(failure() is LifeError.Failed)
    }

    @Test fun aReadCutOffLeavesNothing() = runBlocking {
        val to = File(folder.root, "copy")
        life.files = { with(FakeLife) { it.cutOff(promised = 100, sent = "half") } }
        assertTrue(runCatching { api!!.readFile(FakeLife.idOf("a"), to) }.exceptionOrNull() is LifeError)
        assertFalse(to.exists())
        assertFalse(File(to.path + ".part").exists())
    }
}
