package com.ericedouard.life

import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.PairingStore
import com.sun.net.httpserver.HttpServer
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
        outbox.drain().append(listOf(page(3)))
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
            val uploader = Uploader(Pairing("http://127.0.0.1:${server.address.port}", "test"), outbox, folder.root, LifeOAuth.defaultHttp) {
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
        outbox.drain().apply {
            append((0L..2).map(::page))
            append(listOf(page(3)))
        }
        Thread.sleep(2)
        outbox.drain().append(listOf(page(9)))
        val files = outbox.files()
        assertEquals(listOf(listOf(0L, 1L, 2L, 3L), listOf(9L)), files.map { f -> Outbox.records(f).map { it.first }.toList() })
        assertEquals(5L, outbox.count)
    }

    @Test fun aTornTailEndsItsFile() {
        val outbox = Outbox(folder.root)
        outbox.drain().append(listOf(page(0)))
        val file = outbox.files().single()
        file.appendBytes(ByteArray(100))
        assertEquals(listOf(0L), Outbox.records(file).map { it.first }.toList())
    }

    /** Records whose write stops partway, with some of its bytes already in the file, as on a full disk. */
    private fun failing(atFailure: () -> Unit = {}) = object : AbstractList<Pair<Long, ByteArray>>() {
        override val size = 200
        override fun get(index: Int) = if (index < 100) page(1000L + index) else {
            atFailure()
            throw IOException("No space left")
        }
    }

    private fun pages(outbox: Outbox) = outbox.files().map { file -> Outbox.records(file).map { it.first }.toList() }

    @Test fun aWriteThatFailsPartwayKeepsItsWholeRecordsAndNoTornOne() {
        val outbox = Outbox(folder.root)
        val drain = outbox.drain()
        drain.append(listOf(page(0)))
        val file = outbox.files().single()
        val entry = file.length()
        // The disk stays full: the drain's last flush fails as its first one did, and then there is room again.
        repeat(2) {
            var torn = 0L
            val partOfOne = ByteArray(100)
            assertThrows(IOException::class.java) { drain.append(failing { file.appendBytes(partOfOne); torn = file.length() }) }
            assertEquals("a record was torn", 100L, torn % entry)
        }
        drain.append(listOf(page(1)))
        val kept = pages(outbox).single()
        val landed = (kept.size - 2) / 2
        assertTrue("whole records landed", landed > 0)
        val run = List(landed) { 1000L + it }
        assertEquals(listOf(0L) + run + run + 1L, kept)
        // What was written twice goes to the server in batches it accepts: each one without a gap.
        assertEquals(listOf(1, landed, landed, 1), Uploader.batches(Outbox.records(file)).map { it.size }.toList())
        Outbox.records(file).forEach { (page, record) -> assertArrayEquals(record(page.toInt()), record) }
    }

    @Test fun aFileThatCannotBeCutBackIsNeverWrittenAgain() {
        val outbox = Outbox(folder.root)
        val drain = outbox.drain()
        drain.append(listOf(page(0)))
        val file = outbox.files().single()
        assertThrows(IOException::class.java) { drain.append(failing { file.setReadOnly() }) }
        // The superuser writes a read-only file all the same.
        assumeTrue(!file.canWrite())
        val left = file.length()
        drain.append(listOf(page(1)))
        assertEquals(left, file.length())
        assertEquals(listOf(1L), pages(outbox).last())
    }

    /** He pairs with another computer while an upload runs: it ends under the pairing it began with, address and token,
     * and what still waits goes to the computer paired now. */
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
            suspend fun upload() = Uploader(pairings.pairing!!, outbox, folder.root, LifeOAuth.defaultHttp) { error("Unexpected reband") }.upload()
            pairings.pairing = Pairing("http://127.0.0.1:${old.address.port}", "old-token")
            asked = {
                asked = {}
                pairings.pairing = Pairing("http://127.0.0.1:${new.address.port}", "new-token")
            }
            // A gap: two batches of one upload.
            outbox.drain().append(listOf(page(1), page(5)))
            upload()
            outbox.drain().append(listOf(page(6)))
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
        outbox.drain().append(listOf(page(3), page(4), page(5), page(band + 2)))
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
}
