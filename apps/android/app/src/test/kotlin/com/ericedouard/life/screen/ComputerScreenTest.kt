package com.ericedouard.life.screen

import com.ericedouard.life.answers.ActionFailure
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.AnswerRequest
import com.ericedouard.life.answers.AnswerResult
import com.ericedouard.life.answers.CallError
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestForOwner.Option.ComputerFocus
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.answers.card
import com.ericedouard.life.answers.decoded
import com.ericedouard.life.answers.failed
import com.ericedouard.life.answers.succeeded
import com.ericedouard.life.cards.computerLaunch
import com.ericedouard.life.cards.directComputerLaunch
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.screen.ComputerScreen.Batch
import com.ericedouard.life.screen.ComputerScreen.Ending
import com.ericedouard.life.screen.ComputerScreen.Heard
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingNames
import com.ericedouard.life.settings.SettingsView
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
        while (view.screen == null) yield()
        // Preparing state stays in Connecting until the first decoded picture frame arrives.
        assertEquals(ComputerScreenView.Phase.Connecting, view.phase)

        // First picture moves phase to Live and sends ack without refresh.
        stream.send(Heard.Picture(seq = 7, isKey = true, data = byteArrayOf(1)))
        while (view.phase != ComputerScreenView.Phase.Live) yield()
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
        streams[0].send(Heard.Picture(seq = 1, isKey = true, data = byteArrayOf(1)))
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
        streams[2].send(Heard.Picture(seq = 1, isKey = true, data = byteArrayOf(1)))
        while (view.phase != ComputerScreenView.Phase.Live) yield()
        view.resetForPairingChange()
        assertEquals(ComputerScreenView.Phase.Ended(Ending.Revoked), view.phase)
        assertNull(view.screen)
        assertNull(view.clipboardPreview)
        assertNull(view.notice)
        streams.forEach { it.close() }
    }

    @Test fun startupRetryRecoversOnEndedFailedAndStaysConnectingUntilFirstPicture() = runBlocking {
        val streams = mutableListOf<Channel<Heard>>()
        val delays = mutableListOf<Long>()
        val view = ComputerScreenView(
            scope = this,
            watch = { hear ->
                val ch = Channel<Heard>(Channel.UNLIMITED)
                streams += ch
                for (item in ch) hear(item)
            },
            give = { true },
            wait = { millis ->
                delays += millis
                yield()
            },
        )

        view.open()
        while (streams.size < 1) yield()
        assertEquals(ComputerScreenView.Phase.Connecting, view.phase)
        streams[0].send(Heard.Ended(Ending.Failed))
        while (streams.size < 2) yield()
        assertEquals(ComputerScreenView.Phase.Connecting, view.phase)
        assertEquals(listOf(400L), delays)

        // Second attempt sends screen metadata: must remain Connecting until first picture arrives.
        streams[1].send(Heard.Opened("v2"))
        streams[1].send(Heard.Shown(screen()))
        while (view.screen == null) yield()
        assertEquals(ComputerScreenView.Phase.Connecting, view.phase)

        streams[1].send(Heard.Picture(seq = 1, isKey = true, data = byteArrayOf(1)))
        while (view.phase != ComputerScreenView.Phase.Live) yield()
        assertEquals(ComputerScreenView.Phase.Live, view.phase)
        streams.forEach { it.close() }
    }

    @Test fun startupRetryExhaustsOnRepeatedEndedFailed() = runBlocking {
        val streams = mutableListOf<Channel<Heard>>()
        val delays = mutableListOf<Long>()
        val view = ComputerScreenView(
            scope = this,
            watch = { hear ->
                val ch = Channel<Heard>(Channel.UNLIMITED)
                streams += ch
                for (item in ch) hear(item)
            },
            give = { true },
            wait = { millis ->
                delays += millis
                yield()
            },
        )

        view.open()
        for (attempt in 1..3) {
            while (streams.size < attempt) yield()
            assertEquals(ComputerScreenView.Phase.Connecting, view.phase)
            streams[attempt - 1].send(Heard.Ended(Ending.Failed))
        }
        while (view.phase != ComputerScreenView.Phase.Ended(Ending.Failed)) yield()
        assertEquals(3, streams.size)
        assertEquals(listOf(400L, 800L), delays)
        streams.forEach { it.close() }
    }

    @Test fun preFrameTransportDropRetriesAndRecoversBeforeFirstPicture() = runBlocking {
        var attempts = 0
        val delays = mutableListOf<Long>()
        var liveStream: Channel<Heard>? = null
        val view = ComputerScreenView(
            scope = this,
            watch = { hear ->
                attempts++
                when (attempts) {
                    1 -> throw LifeError.StreamDropped
                    2 -> {
                        hear(Heard.Opened("v2"))
                        hear(Heard.Shown(screen()))
                        // Stream drops cleanly before any picture arrives.
                    }
                    else -> {
                        val ch = Channel<Heard>(Channel.UNLIMITED)
                        liveStream = ch
                        for (item in ch) hear(item)
                    }
                }
            },
            give = { true },
            wait = { millis ->
                delays += millis
                yield()
            },
        )

        view.open()
        while (liveStream == null) yield()
        assertEquals(ComputerScreenView.Phase.Connecting, view.phase)
        assertEquals(3, attempts)
        assertEquals(listOf(400L, 800L), delays)

        liveStream!!.send(Heard.Opened("v3"))
        liveStream!!.send(Heard.Shown(screen()))
        while (view.screen == null) yield()
        assertEquals(ComputerScreenView.Phase.Connecting, view.phase)

        liveStream!!.send(Heard.Picture(seq = 1, isKey = true, data = byteArrayOf(1)))
        while (view.phase != ComputerScreenView.Phase.Live) yield()

        // Once a frame has been drawn, a transport drop transitions directly to Lost without retrying.
        liveStream!!.close()
        while (view.phase !is ComputerScreenView.Phase.Lost) yield()
        assertEquals(ComputerScreenView.Phase.Lost(ComputerScreenView.DROPPED), view.phase)
        assertEquals(3, attempts)
    }

    @Test fun preFrameTransportDropExhaustsIntoLostAndDoesNotRetryNonTransientErrors() = runBlocking {
        var attempts = 0
        val delays = mutableListOf<Long>()
        val view = ComputerScreenView(
            scope = this,
            watch = { _ ->
                attempts++
                throw LifeError.Unreachable
            },
            give = { true },
            wait = { millis ->
                delays += millis
                yield()
            },
        )

        view.open()
        while (view.phase !is ComputerScreenView.Phase.Lost) yield()
        assertEquals(ComputerScreenView.Phase.Lost(LifeError.Unreachable.reason), view.phase)
        assertEquals(3, attempts)
        assertEquals(listOf(400L, 800L), delays)

        // A refused pairing or a proven older computer is said as one, and opens again only on his tap. Nothing else is.
        for ((error, phase) in listOf(
            LifeError.NotPaired to ComputerScreenView.Phase.Ended(Ending.Revoked),
            LifeError.UnknownPhone to ComputerScreenView.Phase.UnknownPhone,
            LifeError.KeyUnusable to ComputerScreenView.Phase.Lost(LifeError.KeyUnusable.reason),
            LifeError.Failed("Not from here", status = 403).let { it to ComputerScreenView.Phase.Lost(it.reason) },
            LifeError.Failed("Update Life", status = 404, needsUpdate = true).let { it to ComputerScreenView.Phase.NeedsUpdate(it.reason) },
            LifeError.Failed("Update Life", status = 404).let { it to ComputerScreenView.Phase.Lost(it.reason) },
        )) {
            var refusedAttempts = 0
            val refused = ComputerScreenView(
                scope = this,
                watch = { _ ->
                    refusedAttempts++
                    throw error
                },
                give = { true },
                wait = { yield() },
            )
            refused.open()
            while (refused.phase == ComputerScreenView.Phase.Connecting) yield()
            assertEquals(phase, refused.phase)
            assertEquals(1, refusedAttempts)
            refused.open()
            while (refused.phase == ComputerScreenView.Phase.Connecting) yield()
            assertEquals(2, refusedAttempts)
        }
    }

    @Test fun aPairingRefusedWhileHeUsesItIsSaidAsOne() = runBlocking {
        val stream = Channel<Heard>(Channel.UNLIMITED)
        val view = ComputerScreenView(
            scope = this,
            watch = { hear -> for (item in stream) hear(item) },
            give = { throw LifeError.UnknownPhone },
            wait = { yield() },
        )
        view.open()
        stream.send(Heard.Opened("v1"))
        stream.send(Heard.Shown(screen()))
        stream.send(Heard.Picture(seq = 1, isKey = true, data = byteArrayOf(1)))
        while (view.phase != ComputerScreenView.Phase.UnknownPhone) yield()
        assertNull(view.screen)
    }

    @Test fun accessibilityIsOfferedOnlyWhileTheComputerSaysItIsToDo() {
        fun offered(id: String, status: MacStep.Status) = SettingsView(
            sections = emptyList(), settings = emptyList(),
            macSteps = listOf(MacStep(id, "A", section = "host", status = status, canOpen = false)),
        ).accessibilityStepToDo != null
        val offering = MacStep.Status.entries.filter { offered("permission:accessibility", it) }
        assertEquals(listOf(MacStep.Status.Needed, MacStep.Status.Waiting, MacStep.Status.Broken), offering)
        assertFalse(offered("computer_screen", MacStep.Status.Needed))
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
        assertFalse("iPhone" in ComputerScreenNotice.words(ComputerScreenView.Phase.UnknownPhone).toString())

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

    /** A phone upright, his computer's wide screen across it. */
    private val phoneW = 400f
    private val phoneH = 800f
    private fun framed(focus: ComputerFocus, w: Float = phoneW, h: Float = 250f, viewportH: Float = phoneH) =
        ComputerScreenFocus.computeTransform(focus, w, h, phoneW, viewportH)

    @Test fun theCardsPartFillsTheViewCentredUpToTwelveTimes() {
        // Off centre: the middle of the view is the middle of the part.
        val view = framed(ComputerFocus(0.5, 0.25, 0.1, 0.2))
        assertEquals(10f, view.scale, 0.01f)
        val (x, y) = view.toNormalized(phoneW / 2, phoneH / 2, phoneW, phoneH, 1600, 1000)
        assertEquals(0.55, x, 0.001)
        assertEquals(0.35, y, 0.001)

        assertEquals(12f, ScreenViewport.MAX_SCALE)
        assertEquals(12f, framed(ComputerFocus(0.5, 0.5, 0.001, 0.001)).scale)
        assertEquals(1f, framed(ComputerFocus(0.0, 0.0, 1.0, 1.0)).scale)
    }

    @Test fun aPartInACornerNeverShowsPastTheScreensEdge() {
        val corner = framed(ComputerFocus(0.0, 0.0, 0.1, 0.1))
        assertEquals((400f * corner.scale - phoneW) / 2, corner.panX, 0.01f)
        assertEquals((250f * corner.scale - phoneH) / 2, corner.panY, 0.01f)
        assertEquals(corner, corner.clamped(phoneW, phoneH, 1600, 1000))
        val far = framed(ComputerFocus(0.9, 0.9, 0.1, 0.1))
        assertEquals(-corner.panX, far.panX, 0.01f)
        assertEquals(-corner.panY, far.panY, 0.01f)
    }

    @Test fun aSizeNotKnownYetOrAPartOffTheScreenShowsItWhole() {
        val focus = ComputerFocus(0.4, 0.4, 0.2, 0.2)
        assertEquals(ScreenViewport(), framed(focus, w = 0f))
        assertEquals(ScreenViewport(), framed(focus, h = 0f))
        assertEquals(ScreenViewport(), framed(focus, viewportH = -4f))
        assertEquals(ScreenViewport(), framed(ComputerFocus(0.9, 0.0, 0.2, 0.2)))
        assertEquals(ScreenViewport(), framed(ComputerFocus(0.0, 0.0, 0.0, 0.2)))
    }

    @Test fun refocusComesOnceHeMovedAndEndsWithTheDisplay() {
        val focus = ComputerFocus(0.4, 0.4, 0.2, 0.2)
        val framing = ScreenFraming(focus)
        framing.shown(screen(display = 1))
        assertFalse(framing.canRefocus)
        framing.moved = ScreenViewport(2f)
        assertTrue(framing.canRefocus)
        framing.refocus()
        assertFalse(framing.canRefocus)
        // The same display again (a new token) keeps both.
        framing.moved = ScreenViewport(2f)
        framing.shown(screen(display = 1))
        assertTrue(framing.canRefocus)

        framing.shown(screen(display = 2))
        assertNull(framing.focus)
        assertNull(framing.moved)
        framing.shown(screen(display = 1))
        framing.moved = ScreenViewport(2f)
        assertFalse("Gone for the session", framing.canRefocus)

        val onPhone = ScreenFraming(focus)
        onPhone.shown(screen(display = 1))
        onPhone.shown(screen(display = 1, isPhoneScreen = true))
        assertNull(onPhone.focus)
    }

    private val see = """{"id":"see","label":"See my computer","showsComputer":true,"computerFocus":{"x":0.4,"y":0.4,"width":0.2,"height":0.2}}"""
    private val done = """{"id":"done","label":"It’s done"}"""
    private fun open(card: RequestForOwner, state: RequestThreadItem.State = RequestThreadItem.State.NEEDS_YOU) =
        RequestThreadItem(card.ref, state = state, card = card)
    private fun direct(card: RequestForOwner) = open(card).directComputerLaunch(isOutOfReach = false)

    @Test fun aCardThatOnlyAsksToLookAndConfirmOpensTheScreenItself() {
        val card = card("[$see,$done]", title = "Solve the check")
        val launch = ComputerScreenLaunch(
            "dec_1",
            card.cardVersion,
            "Solve the check",
            "done",
            ComputerFocus(0.4, 0.4, 0.2, 0.2),
            doneButtonLabel = "It’s done",
        )
        assertEquals(launch, direct(card))
        // His no stays on the card, one tap away, and is never Done.
        assertEquals("done", direct(card("""[$see,$done,{"id":"no","label":"Not now","plainNo":true}]"""))?.doneOptionId)

        assertNull(open(card).directComputerLaunch(isOutOfReach = true))
        assertNull(open(card, RequestThreadItem.State.SETTLED).directComputerLaunch(isOutOfReach = false))
        assertNull(RequestThreadItem("dec_1", state = RequestThreadItem.State.NEEDS_YOU).directComputerLaunch(isOutOfReach = false))
    }

    @Test fun aCardWithMoreToReadOrChooseOpensWhole() {
        val more = """{"id":"other","label":"Use another site"}"""
        for ((why, card) in mapOf(
            "no screen" to card("[$done]"),
            "no Done" to card("[$see]"),
            "only a no" to card("""[$see,{"id":"no","label":"Not now","plainNo":true}]"""),
            "two answers" to card("[$see,$done,$more]"),
            "several picks" to card("[$see,$done]", """"multiSelect":true"""),
            "a draft" to card("[$see,$done]", """"draft":{"to":"Kit","channel":"whatsapp","text":"Hi"}"""),
            "something to read" to card("[$see,$done]", """"needs":[{"kind":"text","line":"4821","text":"4821"}]"""),
            "his words" to card("""[$see,{"id":"done","label":"Done","takes":"note"}]"""),
            "a check of him" to card("""[$see,{"id":"done","label":"Done","verifiesOwner":true}]"""),
            "a send" to card("""[$see,{"id":"done","label":"Done","outgoing":true}]"""),
            "review files" to card("[$see,$done]", """"reviewFiles":[{"index":0,"id":"rf1","name":"proof.pdf","mime":"application/pdf"}]"""),
            "clips" to card("[$see,$done]", """"clips":[{"text":"Hello there"}]"""),
            "active visual" to card("[$see,$done]", """"visual":{"html":"<p>hi</p>","fallback":"hi"}"""),
            "isPlan" to card("[$see,$done]", """"isPlan":true"""),
            "plan steps" to card("[$see,$done]", """"plan":[{"text":"Step 1","by":"agent"}]"""),
            "replacedBy" to card("[$see,$done]", """"replacedBy":"dec_2""""),
            "non-agentQuestion group" to card("[$see,$done]").copy(group = com.ericedouard.life.answers.RequestForOwnerGroup.YOUR_MOVE),
            "extra non-decline option" to card("""[$see,$done,{"id":"admin","label":"Run","runsAdmin":true}]"""),
            "two showsComputer options" to card("[$see,$see,$done]"),
        )) assertNull(why, direct(card))
        // A decline or later option beside see + done still allows direct launch.
        assertEquals("done", direct(card("""[$see,$done,{"id":"later","label":"Later","role":"later"}]"""))?.doneOptionId)
        assertEquals("done", direct(card("""[$see,$done,{"id":"dec","label":"Skip","role":"decline"}]"""))?.doneOptionId)
        // Its own button still opens the screen for it, with no Done to give there.
        val two = card("[$see,$done,$more]").computerLaunch
        assertEquals("dec_1", two?.ref)
        assertNull(two?.doneOptionId)
    }

    @Test fun howTheCardClosedSaysHowTheScreenEnds() {
        val launch = ComputerScreenLaunch("dec_1", "v1", "Solve the check", "done")
        fun closed(json: String) = RequestThreadItem("dec_1", isOpen = false, closed = decoded(json))
        fun finish(ask: RequestThreadItem?, state: ActionState? = null, given: AnswerRequest? = null) = computerScreenFinish(launch, ask, state, given)

        assertNull(finish(null))
        assertNull(finish(open(card("[$see,$done]"))))
        assertEquals(ComputerScreenFinish.Solved("The page went through"), finish(closed("""{"withdrawn":{"why":"The page went through"}}""")))
        val longWhy = "The check went through after verifying your account and loading the confirmation page on the computer."
        assertTrue(longWhy.length > 90)
        assertEquals(ComputerScreenFinish.Solved(longWhy), finish(closed("""{"withdrawn":{"why":"$longWhy"}}""")))
        assertEquals(ComputerScreenFinish.Solved(null), finish(closed("""{"withdrawn":{"why":" "}}""")))
        assertEquals(ComputerScreenFinish.Elsewhere, finish(closed("""{"withdrawn":{"why":"New one","replacedBy":"dec_2"}}""")))
        assertEquals(ComputerScreenFinish.Elsewhere, finish(closed("""{"answer":{"options":["done"]}}""")))
        assertEquals(ComputerScreenFinish.Expired, finish(closed("{}")))
        // Closed in a shape this app can't read.
        assertEquals(ComputerScreenFinish.Elsewhere, finish(RequestThreadItem("dec_1", isOpen = false)))

        // His Done here: told by Life's answer, or by the read that beat it.
        val given = AnswerRequest("dec_1", listOf("done"), "v1")
        val taken = succeeded(AnswerResult("dec_1", "agent question"))
        assertEquals(ComputerScreenFinish.Done("Done"), finish(open(card("[$see,$done]")), taken, given))
        assertEquals(ComputerScreenFinish.Done("Done"), finish(closed("""{"answer":{"options":["done"]}}"""), ActionState.Running(), given))
        val customLaunch = launch.copy(doneLabel = "Sent")
        assertEquals(ComputerScreenFinish.Done("Sent"), computerScreenFinish(customLaunch, open(card("[$see,$done]")), taken, given))
        assertNull(finish(open(card("[$see,$done]")), ActionState.Running(), given))
        assertNull(finish(open(card("[$see,$done]")), failed(CallError.Unreachable), given))
        assertNull("Another version's", finish(open(card("[$see,$done]")), taken, given.copy(cardVersion = "v0")))
    }

    @Test fun aDoneThatFailedSaysWhyAndRepeatsOnlyWhenItMay() {
        assertNull(computerScreenProblem(null))
        assertNull(computerScreenProblem(ActionState.Running()))
        assertEquals(
            ComputerScreenProblem("Your computer cannot be reached.", ComputerScreenProblem.Next.Again), computerScreenProblem(failed(CallError.Unreachable)),
        )
        assertEquals(ComputerScreenProblem("The card changed."), computerScreenProblem(failed(CallError.Refused("The card changed."))))
        assertEquals(ComputerScreenProblem.Next.Check, computerScreenProblem(failed(CallError.TimedOut))?.next)
        assertEquals(ComputerScreenProblem.Next.Again, computerScreenProblem(ActionState.Failed(ActionFailure.neverCame))?.next)
    }

    @Test fun outcomeHoldLengthsTapGuardAndSingleCloseMatchSpec() {
        assertEquals(2_000L, ComputerScreenOutcomeTiming.holdMillis(hasReason = false, isScreenReaderRunning = false))
        assertEquals(2_800L, ComputerScreenOutcomeTiming.holdMillis(hasReason = true, isScreenReaderRunning = false))
        assertEquals(4_000L, ComputerScreenOutcomeTiming.holdMillis(hasReason = false, isScreenReaderRunning = true))
        assertEquals(4_000L, ComputerScreenOutcomeTiming.holdMillis(hasReason = true, isScreenReaderRunning = true))
        assertFalse(ComputerScreenOutcomeTiming.allowsTap(919L))
        assertTrue(ComputerScreenOutcomeTiming.allowsTap(920L))

        val gate = ComputerScreenCloseGate()
        assertTrue(gate.take())
        assertFalse(gate.take())
    }
}
