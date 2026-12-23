package com.ericedouard.life

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class OutboxTest {
    @get:Rule val folder = TemporaryFolder()

    private fun page(index: Long) = index to record(index.toInt())

    @Test fun onlyAConfirmedBatchLeavesTheOutbox() = runBlocking {
        val outbox = Outbox(folder.newFolder())
        val pairing = Pairing("", "test")
        outbox.drain(pairing.computer).append(listOf(page(3)))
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
            val uploader = Uploader(pairing.copy(server = "http://127.0.0.1:${server.address.port}"), outbox, folder.root) {
                error("Unexpected reband")
            }
            repeat(3) {
                assertEquals(true, runCatching { uploader.upload() }.isFailure)
                assertEquals(1L, outbox.waiting(pairing.computer).here)
            }
            assertEquals(true, uploader.upload())
            assertEquals(0L, outbox.waiting(pairing.computer).here)
            assertEquals(false, uploader.upload())
        } finally {
            server.stop(0)
        }
    }

    @Test fun eachDrainIsItsOwnFileInOrder() {
        val outbox = Outbox(folder.root)
        outbox.drain("a").apply {
            append((0L..2).map(::page))
            append(listOf(page(3)))
        }
        Thread.sleep(2)
        outbox.drain("a").append(listOf(page(9)))
        val files = outbox.files("a")
        assertEquals(listOf(listOf(0L, 1L, 2L, 3L), listOf(9L)), files.map { f -> Outbox.records(f).map { it.first }.toList() })
        assertEquals(5L, outbox.waiting("a").here)
    }

    @Test fun aTornTailEndsItsFile() {
        val outbox = Outbox(folder.root)
        outbox.drain("a").append(listOf(page(0)))
        val file = outbox.files("a").single()
        file.appendBytes(ByteArray(100))
        assertEquals(listOf(0L), Outbox.records(file).map { it.first }.toList())
    }

    @Test fun aClearedRingMovesTheConflictAndEverythingAfterItInItsBand() {
        val band = Band.base(1)
        val outbox = Outbox(folder.root)
        outbox.drain("a").append(listOf(page(3), page(4), page(5), page(band + 2)))
        outbox.renumber("a") { Uploader.rebanded(it, conflict = 4, base = 2 * band) }
        assertEquals(
            listOf(3L, 2 * band + 4, 2 * band + 5, band + 2),
            Outbox.records(outbox.files("a").single()).map { it.first }.toList(),
        )
    }

    /** C57: what was recorded for one computer reaches no other, and what belongs to none is kept until he says. */
    @Test fun aFileGoesToTheComputerItWasRecordedForAndNoOther() = runBlocking {
        val outbox = Outbox(folder.newFolder())
        val sent = mutableListOf<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            exchange.requestBody.readBytes()
            sent += exchange.requestHeaders.getFirst("Authorization") + " " + exchange.requestURI.path.substringAfterLast('/')
            val body = """{"highestPage":99,"labeledUntil":null}""".toByteArray()
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val home = Pairing("http://127.0.0.1:${server.address.port}", "home-token")
            val work = home.copy(token = "work-token")
            suspend fun upload(to: Pairing) = Uploader(to, outbox, folder.root) { error("Unexpected reband") }.upload()
            // A drain with no pairing, or from before files were stamped; then one for each computer.
            outbox.drain(null).append(listOf(page(1)))
            Thread.sleep(2)
            outbox.drain(home.computer).append(listOf(page(2)))
            Thread.sleep(2)
            outbox.drain(work.computer).append(listOf(page(3)))

            assertEquals(Waiting(here = 1, elsewhere = 1, unclaimed = 1), outbox.waiting(work.computer))
            assertEquals(Waiting(elsewhere = 2, unclaimed = 1), outbox.waiting(null))
            assertEquals(true, upload(work))
            assertEquals(listOf("Bearer work-token 3"), sent)
            // Paired with the first again, at another address: the same computer, and its audio goes.
            assertEquals(home.computer, home.copy(server = "https://home.example").computer)
            assertEquals(true, upload(home))
            assertEquals(listOf("Bearer work-token 3", "Bearer home-token 2"), sent)
            assertEquals(false, upload(home))
            assertEquals(Waiting(unclaimed = 1), outbox.waiting(home.computer))

            outbox.claim(home.computer) { it == null }
            assertEquals(false, upload(work))
            assertEquals(true, upload(home))
            assertEquals("Bearer home-token 1", sent.last())
            assertEquals(Waiting(), outbox.waiting(home.computer))
        } finally {
            server.stop(0)
        }
    }

    @Test fun aRebandLeavesAnotherComputersPagesAsTheyAre() {
        val outbox = Outbox(folder.root)
        outbox.drain("a").append(listOf(page(4)))
        Thread.sleep(2)
        outbox.drain("b").append(listOf(page(5)))
        outbox.renumber("a") { it + 100 }
        assertEquals(listOf(104L), Outbox.records(outbox.files("a").single()).map { it.first }.toList())
        assertEquals(listOf(5L), Outbox.records(outbox.files("b").single()).map { it.first }.toList())
    }

    /** A file from before files were stamped, and one drain that left a file for each computer under one time. */
    @Test fun aClaimNeverReplacesAFile() {
        val outbox = Outbox(folder.root)
        outbox.drain("a").append(listOf(page(2)))
        val stamped = outbox.files("a").single()
        val started = stamped.name.substringBefore('-')
        stamped.copyTo(stamped.resolveSibling("$started.bin"))
        stamped.copyTo(stamped.resolveSibling("$started-b.bin"))
        assertEquals(Waiting(here = 1, elsewhere = 1, unclaimed = 1), outbox.waiting("a"))
        outbox.claim("a") { it == null }
        assertEquals(Waiting(here = 2, elsewhere = 1), outbox.waiting("a"))
        outbox.claim("a") { it != null }
        assertEquals(Waiting(here = 3), outbox.waiting("a"))
    }

    @Test fun batchesStopAtGapsAndFiveHundredPages() {
        val pages = (0L until 600).map { it to ByteArray(0) } + (700L to ByteArray(0))
        assertEquals(listOf(500, 100, 1), Uploader.batches(pages.asSequence()).map { it.size }.toList())
    }
}
