package com.ericedouard.life.pendant

import com.ericedouard.life.press.Presses

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.maclink.Pairing
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.PairingStore
import com.sun.net.httpserver.HttpServer
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class OutboxTest {
    @get:Rule val folder = TemporaryFolder()

    private fun page(index: Long) = index to record(index.toInt())

    @Test fun onlyAConfirmedBatchLeavesTheOutbox() = runBlocking {
        val outbox = Outbox(folder.newFolder())
        outbox.put(page(3))
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val responses = listOf(503 to 3, 202 to 3, 200 to 2, 200 to 3).iterator()
        server.createContext("/") { exchange ->
            exchange.requestBody.readBytes()
            val (status, highest) = responses.next()
            val body = """{"highestPage":$highest,"labeledUntil":null}""".toByteArray()
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(status, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val uploader = Uploader(Pairing("http://127.0.0.1:${server.address.port}", "test"), outbox, folder.root, LifeOAuth.defaultHttp, NO_CLOCK, Presses(FakePreferences())) {
                error("Unexpected reband")
            }
            repeat(3) {
                assertEquals(true, runCatching { uploader.upload() }.isFailure)
                assertEquals(1L, outbox.count)
            }
            assertEquals(true, uploader.upload())
            assertEquals(0L, outbox.count)
            assertEquals(false, uploader.upload())
        } finally {
            server.stop(0)
        }
    }

    @Test fun eachDrainIsItsOwnFileInOrder() {
        val outbox = Outbox(folder.root)
        outbox.append(SOURCE, (0L..2).map(::page))
        assertEquals("not sent while it is written to", 0, outbox.files().size)
        outbox.put(page(3))
        outbox.put(page(9))
        assertEquals(listOf(listOf(0L, 1L, 2L, 3L), listOf(9L)), pages(outbox))
        assertEquals(5L, outbox.count)
        assertEquals("read again after a restart", 5L, Outbox(folder.root).count)
    }

    @Test fun aRecordIsStoredOnceAndOtherBytesAtItsPageAreRefused() {
        val outbox = Outbox(folder.root)
        assertEquals(2, outbox.append(SOURCE, listOf(page(1), page(2))))
        assertEquals(3, outbox.append(SOURCE, listOf(page(1), page(2), page(3))))
        assertEquals("up to the clash", 1, outbox.append(SOURCE, listOf(page(3), 2L to record(9), page(4))))
        outbox.close()
        assertEquals(listOf(listOf(1L, 2L, 3L)), pages(outbox))
        assertEquals(3L, outbox.count)
    }

    /** Killed between writing and fsync, the app finds the file whole in the phone's memory: the pendant's copy may still be the only one. */
    @Test fun whatAKilledAppLeftIsForcedToDiskBeforeItCountsAsDurable() {
        Outbox(folder.root).put(page(1), page(2))
        val forced = mutableListOf<File>()
        var fails = true
        val outbox = Outbox(folder.root) { file, _ ->
            if (fails) throw IOException("I/O error")
            forced.add(file)
        }
        assertEquals("counted on the page meanwhile", 2L, outbox.count)
        assertThrows(IOException::class.java) { outbox.append(SOURCE, listOf(page(1))) }
        fails = false
        assertEquals(2, outbox.append(SOURCE, listOf(page(1), page(2))))
        assertEquals(outbox.files(), forced)
        outbox.append(SOURCE, listOf(page(1)))
        assertEquals("once", 1, forced.size)
    }

    /** Files written before records were checked: a drain that broke off left the same ones twice. */
    @Test fun aRecordKeptTwiceCountsOnce() {
        val outbox = Outbox(folder.root)
        outbox.put(page(1), page(2), page(3))
        outbox.files().single().run { appendBytes(readBytes()) }
        assertEquals(3L, Outbox(folder.root).count)
    }

    @Test fun aTornTailEndsItsFile() {
        val outbox = Outbox(folder.root)
        outbox.put(page(0))
        val file = outbox.files().single()
        file.appendBytes(ByteArray(100))
        assertEquals(listOf(0L), Outbox.records(file).map { it.first }.toList())
    }

    /** Two Omis on one phone, and what waited before each had its source: each file goes to its own. */
    @Test fun aFileGoesToItsOmisSource() = runBlocking {
        Outbox(folder.root).put(page(1))
        Outbox(folder.root).files().single().run { assertTrue(renameTo(File(parentFile, "7.bin"))) }
        val outbox = Outbox(folder.root)
        outbox.append(SOURCE, listOf(page(Band.base(1))))
        outbox.append(OTHER, listOf(page(Band.base(2))))
        outbox.close()
        val got = mutableSetOf<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            exchange.requestBody.readBytes()
            val (_, source, _, page) = exchange.requestURI.path.trim('/').split('/')
            got += "$source ${Band.of(page.toLong())}"
            val body = """{"highestPage":$page,"labeledUntil":null}""".toByteArray()
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            Uploader(Pairing("http://127.0.0.1:${server.address.port}", "test"), outbox, folder.root, LifeOAuth.defaultHttp, NO_CLOCK, Presses(FakePreferences())) { error("Unexpected reband") }.upload()
        } finally {
            server.stop(0)
        }
        // Two files of the same millisecond have no order between them.
        assertEquals(setOf("android-omi 0", "android-omi-c0ffee000001 1", "android-omi-c0ffee000002 2"), got)
        assertEquals(0L, outbox.count)
    }

    /** A Limitless page is as long as it is, and goes with its own codec and the time this phone knows for it. */
    @Test fun limitlessPagesKeepTheirLengthAndSayWhenTheyWereRecorded() = runBlocking {
        val pages = (1L..3).map { it to limitlessPage(it, openedAt = it * 1_000) }
        var fails = false
        val outbox = Outbox(folder.newFolder()) { file, _ ->
            if (fails) { file.appendBytes(ByteArray(7)); throw IOException("No space left") }
        }
        assertEquals(1, outbox.append(Uploader.LIMITLESS_SOURCE, pages.take(1)))
        fails = true
        assertThrows(IOException::class.java) { outbox.append(Uploader.LIMITLESS_SOURCE, pages.drop(1)) }
        fails = false
        assertEquals("the torn end is gone, what landed is known", 3, outbox.append(Uploader.LIMITLESS_SOURCE, pages))
        assertEquals("other bytes at a page held", 0, outbox.append(Uploader.LIMITLESS_SOURCE, listOf(2L to limitlessPage(2, session = 9))))
        outbox.close()
        assertEquals(pages.map { it.second.toList() }, Outbox.records(outbox.files().single()).map { it.second.toList() }.toList())
        assertEquals(3L, outbox.count)

        val store = PendantStore(FakePreferences())
        val got = mutableListOf<Pair<String, String>>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            got += exchange.requestURI.path to exchange.requestBody.readBytes().toString(Charsets.ISO_8859_1)
            val body = """{"highestPage":3,"labeledUntil":null}""".toByteArray()
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            suspend fun upload() = Uploader(
                Pairing("http://127.0.0.1:${server.address.port}", "test"), outbox, folder.root, LifeOAuth.defaultHttp, LimitlessClock(store), store.presses,
            ) { error("Unexpected reband") }.upload()
            store.pendantBoot = 3
            store.lifeOmi = "A"
            store.recorder = "A"
            assertEquals("its clock is not known yet", false, upload())
            store.clockAnchors = listOf(ClockAnchor(page = 4, boot = 3, uptime = 4_000, openedAt = RECORDED_AT + 4_000))
            assertEquals(true, upload())
        } finally {
            server.stop(0)
        }
        val (path, body) = got.single()
        assertEquals("/sources/android-limitless/pages/1", path)
        assertTrue("codec", "\"codec\":\"limitless\"" in body)
        for (page in 1..3) assertTrue("page $page", "\"startMs\":${RECORDED_AT + page * 1_000}" in body)
        assertEquals(0L, outbox.count)
    }

    private fun Outbox.put(vararg records: Pair<Long, ByteArray>) {
        append(SOURCE, records.toList())
        close()
    }

    private fun pages(outbox: Outbox) = outbox.files().map { file -> Outbox.records(file).map { it.first }.toList() }

    @Test fun aWriteThatFailsPartwayKeepsItsWholeRecordsOnceAndNoTornOne() {
        var failures = 0
        val outbox = Outbox(folder.root) { file, _ ->
            if (failures-- > 0) {
                // The disk fills with one more record half written.
                file.appendBytes(ByteArray(100))
                throw IOException("No space left")
            }
        }
        outbox.append(SOURCE, listOf(page(0)))
        failures = 1
        val run = (1000L until 1100).map(::page)
        assertThrows(IOException::class.java) { outbox.append(SOURCE, run) }
        assertEquals("whole records landed", 101L, outbox.count)
        // The drain's last flush, or the next drain, brings them again.
        assertEquals(100, outbox.append(SOURCE, run))
        outbox.put(page(1))
        assertEquals(listOf(listOf(0L) + run.map { it.first } + 1L), pages(outbox))
        Outbox.records(outbox.files().single()).forEach { (page, record) -> assertArrayEquals(record(page.toInt()), record) }
    }

    @Test fun aFileThatCannotBeCutBackIsNeverWrittenAgain() {
        var isReadOnly = false
        val outbox = Outbox(folder.root) { file, _ ->
            if (isReadOnly) {
                file.setReadOnly()
                throw IOException("No space left")
            }
        }
        outbox.append(SOURCE, listOf(page(0)))
        isReadOnly = true
        assertThrows(IOException::class.java) { outbox.append(SOURCE, listOf(page(5))) }
        isReadOnly = false
        val file = outbox.files().single()
        // The superuser writes a read-only file all the same.
        assumeTrue(!file.canWrite())
        val left = file.length()
        outbox.put(page(1))
        assertEquals(left, file.length())
        assertEquals(listOf(1L), pages(outbox).last())
    }

    /** He pairs with another computer while an upload runs: it ends under the pairing it began with, address and token,
     * and what still waits goes to the computer paired now. */
    @Test fun refusedPagesSurviveRestartUntilConfirmed() = runBlocking {
        val dir = folder.newFolder()
        val outbox = Outbox(dir)
        outbox.put(page(1), page(5))
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            exchange.requestBody.readBytes()
            val accepted = exchange.requestHeaders.getFirst("Authorization") == "Bearer refreshed"
            val body = """{"highestPage":99,"labeledUntil":null}""".toByteArray()
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(if (accepted) 200 else 401, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val address = Pairing("http://127.0.0.1:${server.address.port}/voice", "phone")
            suspend fun upload(access: String) = Uploader(address, Outbox(dir), folder.root, com.ericedouard.life.signedVoice(access),
                NO_CLOCK, Presses(FakePreferences())) { error("Unexpected reband") }.upload()
            assertTrue(runCatching { upload("retired") }.isFailure)
            assertEquals(listOf(1L,5L), pages(Outbox(dir)).flatten())
            assertTrue(upload("refreshed"))
            assertTrue(Outbox(dir).files().isEmpty())
        } finally { server.stop(0) }
    }

    @Test fun anUploadKeepsThePairingItBeganWith() = runBlocking {
        val outbox = Outbox(folder.newFolder())
        val pairings = PairingStore(FakePreferences(), FlipSeal()) {}
        val got = mutableListOf<String>()
        var asked: () -> Unit = {}
        fun computer(name: String) = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/") { exchange ->
                exchange.requestBody.readBytes()
                got += "$name ${exchange.requestHeaders.getFirst("Authorization")} ${exchange.requestURI.path.substringAfterLast('/')}"
                asked()
                val body = """{"highestPage":99,"labeledUntil":null}""".toByteArray()
                exchange.responseHeaders.add("Content-Type", "application/json")
                exchange.sendResponseHeaders(200, body.size.toLong())
                exchange.responseBody.use { it.write(body) }
            }
            start()
        }
        val old = computer("old")
        val new = computer("new")
        try {
            suspend fun upload() = Uploader(pairings.pairing!!, outbox, folder.root, com.ericedouard.life.signedVoice(pairings.pairing!!.localId), NO_CLOCK, Presses(FakePreferences())) { error("Unexpected reband") }.upload()
            pairings.pairing = Pairing("http://127.0.0.1:${old.address.port}", "old-token")
            asked = {
                asked = {}
                pairings.pairing = Pairing("http://127.0.0.1:${new.address.port}", "new-token")
            }
            // A gap: two batches of one upload.
            outbox.put(page(1), page(5))
            upload()
            outbox.put(page(6))
            upload()
            assertEquals(listOf("old Bearer old-token 1", "old Bearer old-token 5", "new Bearer new-token 6"), got)
        } finally {
            old.stop(0)
            new.stop(0)
        }
    }

    /** A new pairing between two reads must not join the old address with the new token. */
    @Test fun aPairingIsReadWhole() {
        val prefs = FakePreferences()
        val pairings = PairingStore(prefs, FlipSeal()) {}
        val old = Pairing("https://old.example", "old-token")
        pairings.pairing = old
        prefs.afterRead = {
            prefs.afterRead = {}
            pairings.pairing = Pairing("https://new.example", "new-token")
        }
        assertEquals(old, pairings.pairing)
    }

    @Test fun aClearedRingMovesTheConflictAndEverythingAfterItInItsBand() {
        val band = Band.base(1)
        val outbox = Outbox(folder.root)
        outbox.put(page(3), page(4), page(5), page(band + 2))
        outbox.renumber { Uploader.rebanded(it, conflict = 4, base = 2 * band) }
        assertEquals(
            listOf(3L, 2 * band + 4, 2 * band + 5, band + 2),
            Outbox.records(outbox.files().single()).map { it.first }.toList(),
        )
    }

    @Test fun batchesStopAtGapsAndFiveHundredPages() {
        val pages = (0L until 600).map { it to ByteArray(0) } + (700L to ByteArray(0))
        assertEquals(listOf(500, 100, 1), Uploader.batches(pages.asSequence()).map { it.size }.toList())
    }

    @Test fun pendingWakeCancellationsDeferAudioUploadBeforeEachFile() = runBlocking {
        val outbox = Outbox(folder.newFolder())
        val got = mutableListOf<String>()
        var cancelsClear = false
        var flushChecks = 0
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/") { exchange ->
                exchange.requestBody.readBytes()
                val path = exchange.requestURI.path
                got += path
                // Simulate a manual cancel arriving mid-backlog after file 1 lands.
                if (got.size == 1) cancelsClear = false
                val body = """{"highestPage":99,"labeledUntil":null}""".toByteArray()
                exchange.responseHeaders.add("Content-Type", "application/json")
                exchange.sendResponseHeaders(200, body.size.toLong())
                exchange.responseBody.use { it.write(body) }
            }
            start()
        }
        try {
            val uploader = Uploader(
                Pairing("http://127.0.0.1:${server.address.port}", "test"),
                outbox,
                folder.root,
                LifeOAuth.defaultHttp,
                NO_CLOCK,
                Presses(FakePreferences()),
                flushWakeCancels = {
                    flushChecks++
                    cancelsClear
                },
            ) { error("Unexpected reband") }
            outbox.put(page(1))
            outbox.put(page(2))

            // While pending cancels remain unacknowledged, zero audio files upload.
            var deferred = false
            try {
                uploader.upload()
            } catch (_: IOException) {
                deferred = true
            }
            assertTrue("upload must defer when wake cancels fail to flush", deferred)
            assertEquals(emptyList<String>(), got)
            assertEquals(2L, outbox.count)

            // Once cancels clear, file 1 uploads; a new unacknowledged cancel defers file 2.
            cancelsClear = true
            deferred = false
            try {
                uploader.upload()
            } catch (_: IOException) {
                deferred = true
            }
            assertTrue("second file must defer when a new wake cancel is pending", deferred)
            assertEquals(1, got.size)
            assertEquals(1L, outbox.count)

            // Once the second cancel clears, file 2 uploads cleanly.
            cancelsClear = true
            assertEquals(true, uploader.upload())
            assertEquals(2, got.size)
            assertEquals(0L, outbox.count)
            assertTrue(flushChecks >= 4)
        } finally {
            server.stop(0)
        }
    }

    private companion object {
        val SOURCE = Uploader.sourceOf("C0:FF:EE:00:00:01")
        val NO_CLOCK = LimitlessClock(PendantStore(FakePreferences()))
        val OTHER = Uploader.sourceOf("C0:FF:EE:00:00:02")
    }
}
