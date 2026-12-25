package com.ericedouard.life.screen

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.screen.ComputerScreen.Batch
import com.ericedouard.life.screen.ComputerScreen.Ending
import com.ericedouard.life.screen.ComputerScreen.Heard
import com.ericedouard.life.settings.SettingNames
import com.ericedouard.life.shell.ScreenLink
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import okio.Buffer
import okio.Source
import okio.Timeout
import okio.buffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.util.Base64

/**
 * Pure JVM tests for Order C1a (Computer screen viewing & connection): binary frame parser, HEVC Annex-B
 * start-code converter & `PictureOrder`, `ComputerScreenView` session state machine (acks, display switching,
 * keyframe refresh, token-expiry auto-reopen, pairing isolation), Mac-link-only transport, and notices.
 */
class ComputerScreenTest {
    private fun frame(kind: Int, content: ByteArray): ByteArray {
        val length = content.size + 1
        return ByteBuffer.allocate(4 + length)
            .putInt(length)
            .put(kind.toByte())
            .put(content)
            .array()
    }

    private fun jsonFrame(kind: Int, json: String): ByteArray = frame(kind, json.toByteArray(Charsets.UTF_8))

    private fun screen(
        display: Long = 1,
        canControl: Boolean = true,
        system: String? = null,
        supportsPhoneScreen: Boolean = false,
        isPhoneScreen: Boolean = false,
    ) = ComputerScreen.Screen(
        display = display,
        displays = listOf(ComputerScreen.Display(1, "Built-in"), ComputerScreen.Display(2, "Desk")),
        width = 1920,
        height = 1200,
        canControl = canControl,
        system = system,
        supportsPhoneScreen = supportsPhoneScreen,
        isPhoneScreen = isPhoneScreen,
    )

    @Test fun framesDecodeAcrossArbitraryChunkSizesAndSkipUnknownKinds() {
        val vps = Base64.getEncoder().encodeToString(byteArrayOf(1, 2))
        val picPayload = byteArrayOf(0, 0, 1, 2, 9, 8) // seq = 258, data = [9, 8]
        val stream = ByteArrayOutputStream().apply {
            write(jsonFrame(1, """{"display":1,"displays":[{"id":1,"name":"Built-in"}],"width":1920,"height":1200,"canControl":true,"supportsPhoneScreen":true,"isPhoneScreen":false}"""))
            write(jsonFrame(2, """{"sets":["$vps"]}"""))
            write(frame(3, picPayload))
            write(jsonFrame(6, """{"isOutOfReach":true}"""))
            write(jsonFrame(8, """{"kind":"text","preview":"hello"}"""))
            write(frame(9, byteArrayOf(42))) // unknown future frame kind: skipped
            write(jsonFrame(10, """{"message":"Fallback notice"}"""))
            write(jsonFrame(5, """{"why":"no-display"}"""))
            write(jsonFrame(5, """{"why":"future-reason"}"""))
        }.toByteArray()

        for (chunkSize in listOf(1, 3, 7, stream.size)) {
            val chunkedSource = object : Source {
                private var offset = 0
                override fun read(sink: Buffer, byteCount: Long): Long {
                    if (offset >= stream.size) return -1L
                    val take = minOf(chunkSize.toLong(), byteCount, (stream.size - offset).toLong()).toInt()
                    sink.write(stream, offset, take)
                    offset += take
                    return take.toLong()
                }
                override fun timeout(): Timeout = Timeout.NONE
                override fun close() = Unit
            }.buffer()
            val heard = mutableListOf<Heard>()
            ComputerScreen.readFrames(chunkedSource) { heard += it }
            assertEquals("chunkSize=$chunkSize", 8, heard.size)
            val shown = heard[0] as Heard.Shown
            assertEquals(1920, shown.screen.width)
            assertTrue(shown.screen.supportsPhoneScreen)
            assertFalse(shown.screen.isPhoneScreen)
            assertArrayEquals(byteArrayOf(1, 2), (heard[1] as Heard.Format).sets.single())
            val pic = heard[2] as Heard.Picture
            assertEquals(258L, pic.seq)
            assertTrue(pic.isKey)
            assertArrayEquals(byteArrayOf(9, 8), pic.data)
            assertEquals(Heard.OutOfReach(true), heard[3])
            assertEquals(Heard.Clipboard(ComputerScreen.ClipboardPreview(ComputerScreen.ClipboardKind.Text, "hello")), heard[4])
            assertEquals(Heard.Notice("Fallback notice"), heard[5])
            assertEquals(Heard.Ended(Ending.NoDisplay), heard[6])
            assertEquals(Heard.Ended(Ending.Failed), heard[7])
        }

        // Oversized length (> 8 MB) fails cleanly.
        val bad = Buffer().writeInt(-1).writeByte(1)
        var failed = false
        try {
            ComputerScreen.readFrames(bad) {}
        } catch (_: LifeError.Failed) {
            failed = true
        }
        assertTrue(failed)
    }

    @Test fun pictureOrderAndStartCodedConvertLengthPrefixedNalUnitsAndRejectMalformed() {
        val order = PictureOrder()
        val steps = listOf(
            true to false,
            false to false,
            false to true,
            false to false,
            true to false,
            false to false,
        ).map { (isKey, flushed) -> order.step(isKey, flushed) }
        assertEquals(
            listOf(
                PictureOrder.Step.Draw,
                PictureOrder.Step.Draw,
                PictureOrder.Step.AskWhole,
                PictureOrder.Step.Skip,
                PictureOrder.Step.Draw,
                PictureOrder.Step.Draw,
            ),
            steps,
        )
        assertEquals(PictureOrder.Step.Draw, order.step(isKey = true, wasFlushed = true))
        order.lost()
        assertEquals(PictureOrder.Step.Skip, order.step(isKey = false, wasFlushed = false))

        // Valid 2-NAL length-prefixed buffer converts to Annex-B start codes.
        val input = ByteBuffer.allocate(4 + 2 + 4 + 3)
            .putInt(2).put(0x26).put(0x01)
            .putInt(3).put(0x40).put(0x01).put(0x0c)
            .array()
        val expected = byteArrayOf(0, 0, 0, 1, 0x26, 0x01, 0, 0, 0, 1, 0x40, 0x01, 0x0c)
        assertArrayEquals(expected, startCoded(input))

        // Parameter set buffer prefixes each set with 00 00 00 01.
        assertArrayEquals(
            byteArrayOf(0, 0, 0, 1, 0x40, 0, 0, 0, 1, 0x42, 0x01),
            parameterSetBuffer(listOf(byteArrayOf(0x40), byteArrayOf(0x42, 0x01))),
        )

        // Malformed buffers return null.
        assertNull(startCoded(ByteArray(0)))
        assertNull(startCoded(byteArrayOf(0, 0, 1)))
        assertNull(startCoded(ByteBuffer.allocate(6).putInt(0).put(1).put(2).array()))
        assertNull(startCoded(ByteBuffer.allocate(6).putInt(10).put(1).put(2).array()))
    }

    @Test fun computerScreenViewAcksRequestsKeyframeSwitchesDisplayRetriesAndCloses() = runBlocking<Unit> {
        val stream = Channel<Heard>(Channel.UNLIMITED)
        val batches = mutableListOf<Batch>()
        val failures = ArrayDeque<LifeError?>()
        var holdGive: CompletableDeferred<Unit>? = null

        val view = ComputerScreenView(
            scope = this,
            watch = { hear ->
                for (item in stream) hear(item)
            },
            give = { batch ->
                batches += batch
                holdGive?.await()
                val err = if (failures.isEmpty()) null else failures.removeFirst()
                if (err != null) throw err
                true
            },
            wait = { yield() },
        )

        var drawResult = true
        view.draw = { heard -> if (heard is Heard.Picture) drawResult else true }

        view.open()
        assertEquals(ComputerScreenView.Phase.Connecting, view.phase)
        stream.send(Heard.Opened("view-1"))
        stream.send(Heard.Shown(screen()))
        while (view.phase != ComputerScreenView.Phase.Live) yield()

        // Picture ack without refresh.
        stream.send(Heard.Picture(seq = 7, isKey = true, data = byteArrayOf(1)))
        while (batches.size < 1) yield()
        assertEquals(Batch(view = "view-1", batch = 1, ack = 7), batches[0])

        // Picture where decoder returns false requests whole keyframe (`refresh = true`).
        drawResult = false
        stream.send(Heard.Picture(seq = 8, isKey = false, data = byteArrayOf(2)))
        while (batches.size < 2) yield()
        assertEquals(Batch(view = "view-1", batch = 2, ack = 8, refresh = true), batches[1])

        // Switching displays sends showDisplay; picking current display is a no-op.
        view.showDisplay(1)
        yield()
        assertEquals(2, batches.size)
        failures += LifeError.Unreachable
        failures += LifeError.StreamDropped
        failures += null
        view.showDisplay(2)
        while (batches.size < 5) yield()
        // Same batch number 3 retried across lost answers!
        assertEquals(listOf(3, 3, 3), batches.subList(2, 5).map { it.batch })
        assertEquals(2L, batches[2].showDisplay)
        assertEquals(ComputerScreenView.Phase.Live, view.phase)

        // Closing sends end = true even if another batch is held.
        holdGive = CompletableDeferred()
        view.showDisplay(2)
        while (batches.size < 6) yield()
        val closeJob = launch { view.close() }
        while (batches.size < 7) yield()
        holdGive.complete(Unit)
        closeJob.join()
        assertEquals(true, batches.last().end)
        assertEquals(ComputerScreenView.Phase.Ended(Ending.Closed), view.phase)
        stream.close()
    }

    @Test fun autoReopensOnlyOnExpiredAfterPictureAndResetsOnPairingChange() = runBlocking {
        val streams = mutableListOf<Channel<Heard>>()
        val view = ComputerScreenView(
            scope = this,
            watch = { hear ->
                val ch = Channel<Heard>(Channel.UNLIMITED)
                streams += ch
                for (item in ch) hear(item)
            },
            give = { true },
            wait = { yield() },
        )

        view.open()
        while (streams.size < 1) yield()
        streams[0].send(Heard.Opened("v1"))
        streams[0].send(Heard.Shown(screen(system = "windows")))
        while (view.phase != ComputerScreenView.Phase.Live) yield()
        assertTrue(view.screen!!.isWindows)

        // OutOfReach + Clipboard + Notice update without ending live state.
        streams[0].send(Heard.OutOfReach(true))
        streams[0].send(Heard.Clipboard(ComputerScreen.ClipboardPreview(ComputerScreen.ClipboardKind.Image)))
        streams[0].send(Heard.Notice("Display fallback"))
        while (view.notice?.message != "Display fallback") yield()
        assertTrue(view.isOutOfReach)
        assertEquals(ComputerScreen.ClipboardKind.Image, view.clipboardPreview?.kind)
        assertEquals(ComputerScreenView.Phase.Live, view.phase)

        // Expired AFTER drawing a picture auto-reopens (B128).
        streams[0].send(Heard.Picture(seq = 1, isKey = true, data = byteArrayOf(1)))
        streams[0].send(Heard.Ended(Ending.Expired))
        while (streams.size < 2) yield()
        assertEquals(ComputerScreenView.Phase.Connecting, view.phase)

        // Expired BEFORE any picture must NOT auto-reopen in an infinite loop.
        streams[1].send(Heard.Ended(Ending.Expired))
        while (view.phase != ComputerScreenView.Phase.Ended(Ending.Expired)) yield()
        assertEquals(2, streams.size)

        // Pairing change wipes live state and marks Revoked.
        view.open()
        while (streams.size < 3) yield()
        streams[2].send(Heard.Opened("v3"))
        streams[2].send(Heard.Shown(screen()))
        while (view.phase != ComputerScreenView.Phase.Live) yield()
        view.resetForPairingChange()
        assertEquals(ComputerScreenView.Phase.Ended(Ending.Revoked), view.phase)
        assertNull(view.screen)
        assertNull(view.clipboardPreview)
        assertNull(view.notice)
        streams.forEach { it.close() }
    }

    @Test fun computerScreenApiEnforcesMacLinkOnlyAndHandlesStillAndStreamOverHttp() = FakeLife().use { life ->
        val paired = life.pair()
        val store = FakeLife.Memory(paired)
        var serverHits = 0
        val postedBodies = mutableListOf<String>()
        var inputCode = 200
        var stillResponse: Pair<Int, ByteArray> = 200 to byteArrayOf(0xFF.toByte(), 0xD8.toByte())

        life.computerScreen = { ex ->
            serverHits++
            when (ex.requestURI.path) {
                "/computer-screen" -> {
                    val payload = jsonFrame(1, """{"display":1,"displays":[],"width":1280,"height":800,"canControl":false}""") +
                        jsonFrame(5, """{"why":"stopped"}""")
                    ex.responseHeaders.add("x-life-view", "view-http-1")
                    ex.responseHeaders.add("content-type", "application/octet-stream")
                    ex.sendResponseHeaders(200, payload.size.toLong())
                    ex.responseBody.use { it.write(payload) }
                }
                "/computer-screen/input" -> {
                    postedBodies += ex.requestBody.readBytes().decodeToString()
                    ex.answer(inputCode, """{"taken":"taken"}""")
                }
                "/computer-screen/still" -> {
                    val (code, bytes) = stillResponse
                    ex.responseHeaders.add("content-type", if (code == 200) "image/jpeg" else "text/plain")
                    ex.sendResponseHeaders(code, bytes.size.toLong())
                    ex.responseBody.use { it.write(bytes) }
                }
                else -> ex.answer(404)
            }
        }

        // Release client (trustsLoopback = false) without Mac link MUST refuse all 3 endpoints locally.
        val releaseApi = LifeAPI(MCPClient(store, trustsLoopback = false), paired.pairingId)
        runBlocking {
            for (call in listOf<suspend () -> Unit>(
                { releaseApi.viewComputerScreen {} },
                { releaseApi.sendComputerScreenInput(Batch("v", 1, ack = 1)) },
                { releaseApi.readComputerStill() },
            )) {
                var refused: LifeError? = null
                try {
                    call()
                } catch (e: LifeError) {
                    refused = e
                }
                assertEquals(ComputerScreen.LINK_ONLY, refused?.reason)
            }
            assertEquals("Must never hit network without Mac link", 0, serverHits)
        }

        // Loopback test client verifies real HTTP streaming, input batch, and still endpoints.
        val debugApi = LifeAPI(MCPClient(store, trustsLoopback = true), paired.pairingId)
        runBlocking {
            val heard = mutableListOf<Heard>()
            debugApi.viewComputerScreen { heard += it }
            assertEquals(3, heard.size)
            assertEquals(Heard.Opened("view-http-1"), heard[0])
            assertEquals(1280, (heard[1] as Heard.Shown).screen.width)
            assertFalse((heard[1] as Heard.Shown).screen.canControl)
            assertEquals(Heard.Ended(Ending.Stopped), heard[2])

            assertTrue(debugApi.sendComputerScreenInput(Batch("view-http-1", 1, ack = 5, showDisplay = 2)))
            assertTrue(postedBodies.single().contains(""""showDisplay":2"""))
            inputCode = 409
            assertFalse(debugApi.sendComputerScreenInput(Batch("view-http-1", 2, end = true)))

            val pic = debugApi.readComputerStill() as ComputerScreen.Still.Picture
            assertArrayEquals(byteArrayOf(0xFF.toByte(), 0xD8.toByte()), pic.bytes)

            stillResponse = 409 to "locked".toByteArray()
            assertEquals(ComputerScreen.Still.Nothing(Ending.Locked), debugApi.readComputerStill())

            stillResponse = 404 to ByteArray(0)
            assertEquals(ComputerScreen.Still.Nothing(Ending.Unsupported), debugApi.readComputerStill())
        }
    }

    @Test fun noticesCoverAllEndingsSettingEnabledAndSecurityInvariantsHold() {
        for (ending in Ending.entries) {
            val words = ComputerScreenNotice.words(ComputerScreenView.Phase.Ended(ending))
            assertTrue("Empty title for $ending", words.title.isNotBlank())
            assertFalse("Must say phone, not iPhone: $words", words.title.contains("iPhone") || words.line.orEmpty().contains("iPhone"))
        }
        assertNotNull(ComputerScreenNotice.words(ComputerScreenView.Phase.Lost("dropped")).line)

        // B114: host.screenOnPhone is now supported on Android.
        assertFalse("host.screenOnPhone" in SettingNames.notOnAndroid)

        // External link lands in Settings > Computer (never opens ComputerScreenPage directly).
        assertEquals(ScreenLink.ComputerScreen, ScreenLink.of("computer-screen"))
        assertNull(ScreenLink.of("computer_screen"))

        // Security invariants in ComputerScreenPage.kt.
        val pageSource = File("src/main/kotlin/com/ericedouard/life/screen/ComputerScreenPage.kt").readText()
        assertTrue(pageSource.contains("SecureWindow.hold("))
        assertTrue(pageSource.contains("FLAG_KEEP_SCREEN_ON"))
        assertTrue(pageSource.contains("OutOfRecents()"))
        assertTrue(pageSource.contains("Lifecycle.Event.ON_STOP"))
    }
}
