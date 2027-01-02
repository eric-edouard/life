package com.ericedouard.life.screen

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.screen.ComputerScreen.Batch
import com.ericedouard.life.screen.ComputerScreen.Button
import com.ericedouard.life.screen.ComputerScreen.ClipboardContent
import com.ericedouard.life.screen.ComputerScreen.ClipboardKind
import com.ericedouard.life.screen.ComputerScreen.ClipboardPreview
import com.ericedouard.life.screen.ComputerScreen.ClipboardWrite
import com.ericedouard.life.screen.ComputerScreen.Heard
import com.ericedouard.life.screen.ComputerScreen.Input
import com.ericedouard.life.screen.ComputerScreen.Modifier
import com.ericedouard.life.screen.ComputerScreen.PhoneScreen
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URLDecoder
import java.nio.charset.StandardCharsets

/**
 * Pure JVM tests for Order C1b (Computer screen control): Input wire serialization & coalescing,
 * PhoneScreen.clamped & switching (#5335), display-change queue pruning keeping button-up releases,
 * long UTF-16 chunking & shortcuts, bidirectional clipboard (#5333) + LINK_ONLY enforcement,
 * ComputerScreenHands gestures/modifiers, and ScreenViewport pinch-zoom/pan coordinate mapping.
 */
class ComputerScreenControlTest {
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

    @Test fun inputSerializationShortcutsAndCoalescingMatchServerWireContract() {
        // Shortcuts: only 1 UTF-16 unit after lowercasing becomes a key shortcut.
        assertEquals(Input.key("c", listOf(Modifier.Command)), Input.shortcut("C", listOf(Modifier.Command)))
        assertEquals(Input.key("é", listOf(Modifier.Command)), Input.shortcut("é", listOf(Modifier.Command)))
        assertNull(Input.shortcut("hello", listOf(Modifier.Command)))
        assertNull(Input.shortcut("👍", listOf(Modifier.Command))) // surrogate pair = 2 UTF-16 units
        assertNull(Input.shortcut("İ", listOf(Modifier.Command))) // lowercases to 2 UTF-16 units ("i\u0307")
        assertNull(Input.shortcut("c", emptyList()))

        // Coalescing: consecutive moves keep latest; consecutive scrolls sum up to 4000; others never join.
        assertEquals(Input.move(0.9, 0.5), Input.move(0.2, 0.5).joined(Input.move(0.9, 0.5)))
        assertEquals(Input.scroll(4, 6, 0.5, 0.5), Input.scroll(1, 2, 0.1, 0.1).joined(Input.scroll(3, 4, 0.5, 0.5)))
        assertNull(Input.scroll(3000, 0, 0.0, 0.0).joined(Input.scroll(1001, 0, 0.0, 0.0)))
        assertNull(Input.move(0.1, 0.1).joined(Input.scroll(1, 1, 0.1, 0.1)))
        assertNull(Input.button(Button.Left, true, 0.1, 0.1).joined(Input.button(Button.Left, false, 0.1, 0.1)))

        // Batch JSON includes only non-null fields and serializes enum wire names.
        val json = LifeAPI.json.encodeToString(
            Batch(
                view = "v1",
                batch = 2,
                display = 1,
                inputs = listOf(Input.button(Button.Right, isDown = true, x = 0.5, y = 0.25, clicks = 1, modifiers = listOf(Modifier.Command))),
            ),
        )
        assertTrue(json.contains(""""kind":"button""""))
        assertTrue(json.contains(""""button":"right""""))
        assertTrue(json.contains(""""modifiers":["command"]"""))
        assertFalse(json.contains(""""showDisplay""""))
        assertFalse(json.contains(""""phoneScreen""""))
    }

    @Test fun numberedBatchesCoalesceAndDisplayChangePrunesQueueWhileKeepingButtonUp() = runBlocking<Unit> {
        val stream = Channel<Heard>(Channel.UNLIMITED)
        val batches = mutableListOf<Batch>()
        var hold: CompletableDeferred<Unit>? = null
        val view = ComputerScreenView(
            scope = this,
            watch = { hear -> for (h in stream) hear(h) },
            give = { batch ->
                batches += batch
                hold?.await()
                true
            },
            wait = { yield() },
        )

        view.open()
        stream.send(Heard.Opened("view-1"))
        stream.send(Heard.Shown(screen(display = 1)))
        stream.send(Heard.Picture(seq = 1, isKey = true, data = byteArrayOf(1)))
        while (view.phase != ComputerScreenView.Phase.Live) yield()
        while (batches.size < 1) yield()
        batches.clear()

        // Hold batch 2 so batch 3 gathers moves and scrolls.
        hold = CompletableDeferred()
        view.act(listOf(Input.button(Button.Left, isDown = true, x = 0.1, y = 0.1)))
        while (batches.size < 1) yield()

        for (step in 2..9) view.act(listOf(Input.move(step / 10.0, 0.5)))
        view.act(
            listOf(
                Input.button(Button.Left, isDown = false, x = 0.9, y = 0.5),
                Input.scroll(1, 2, 0.0, 0.0),
                Input.scroll(3, 4, 0.0, 0.0),
            ),
        )
        hold.complete(Unit)
        hold = null
        while (batches.size < 2) yield()

        assertEquals(listOf(2, 3), batches.map { it.batch })
        assertEquals(listOf(Input.Kind.Move, Input.Kind.Button, Input.Kind.Scroll), batches[1].inputs!!.map { it.kind })
        assertEquals(0.9, batches[1].inputs!![0].x!!, 1e-6)
        assertEquals(4, batches[1].inputs!![2].dx)
        assertEquals(6, batches[1].inputs!![2].dy)

        // Now queue move + button-up + right-down while batch 3 is held, then switch display to 2.
        hold = CompletableDeferred()
        view.act(listOf(Input.button(Button.Left, isDown = true, x = 0.1, y = 0.1)))
        while (batches.size < 3) yield()

        view.act(
            listOf(
                Input.move(0.5, 0.5),
                Input.button(Button.Left, isDown = false, x = 0.5, y = 0.5),
                Input.button(Button.Right, isDown = true, x = 0.0, y = 0.0),
            ),
        )
        stream.send(Heard.Shown(screen(display = 2)))
        while (view.screen?.display != 2L) yield()

        hold.complete(Unit)
        hold = null
        while (batches.size < 4) yield()

        // Only the left button-up release survives the display change!
        assertEquals(2L, batches[3].display)
        val remaining = batches[3].inputs!!
        assertEquals(1, remaining.size)
        assertEquals(Button.Left, remaining[0].button)
        assertEquals(false, remaining[0].isDown)

        // Look-only mode (`canControl = false`) drops all hand inputs silently.
        stream.send(Heard.Shown(screen(display = 2, canControl = false)))
        while (view.screen?.canControl != false) yield()
        view.act(listOf(Input.move(0.3, 0.3)))
        yield()
        assertEquals(4, batches.size)

        stream.close()
    }

    @Test fun longPasteChunksSafelyAcrossSurrogatePairsUnderServerLimits() = runBlocking<Unit> {
        val stream = Channel<Heard>(Channel.UNLIMITED)
        val batches = mutableListOf<Batch>()
        val view = ComputerScreenView(
            scope = this,
            watch = { hear -> for (h in stream) hear(h) },
            give = { batches += it; true },
            wait = { yield() },
        )

        view.open()
        stream.send(Heard.Opened("view-1"))
        stream.send(Heard.Shown(screen()))
        stream.send(Heard.Picture(seq = 1, isKey = true, data = byteArrayOf(1)))
        while (view.phase != ComputerScreenView.Phase.Live) yield()
        while (batches.size < 1) yield()
        batches.clear()

        val words = "👩‍👩‍👧‍👦a".repeat(1500)
        view.type(words)
        var reconstructed = StringBuilder()
        var index = 0
        while (reconstructed.length < words.length) {
            while (batches.size <= index) yield()
            val batch = batches[index]
            val serialized = LifeAPI.json.encodeToString(batch)
            assertTrue("Batch must stay under 64 KB", serialized.toByteArray(Charsets.UTF_8).size < 64 * 1024)
            for (input in batch.inputs.orEmpty()) {
                val piece = checkNotNull(input.text)
                assertTrue("Each text piece <= 2000 UTF-16 units", piece.length <= ComputerScreenView.LONGEST_TEXT)
                assertFalse("Never end on dangling high surrogate", Character.isHighSurrogate(piece.last()))
                reconstructed.append(piece)
            }
            index++
        }
        assertEquals(words, reconstructed.toString())
        stream.close()
    }

    @Test fun phoneScreenClampingSwitchingPendingCancellationAndFallbackNotice() = runBlocking<Unit> {
        // Clamping rules matching iOS PhoneScreen.clamped exactly.
        assertEquals(PhoneScreen(392, 852), PhoneScreen.clamped(393.0, 852.0))
        assertEquals(PhoneScreen(392, 852), PhoneScreen.clamped(852.0, 393.0))
        val tiny = PhoneScreen.clamped(100.0, 200.0)
        assertTrue(tiny.width >= PhoneScreen.MIN_WIDTH && tiny.height >= PhoneScreen.MIN_HEIGHT && tiny.width % 2 == 0 && tiny.height % 2 == 0)
        val huge = PhoneScreen.clamped(2000.0, 4000.0)
        assertTrue(huge.width <= PhoneScreen.MAX_WIDTH && huge.height <= PhoneScreen.MAX_HEIGHT && huge.width % 2 == 0 && huge.height % 2 == 0)

        val stream = Channel<Heard>(Channel.UNLIMITED)
        val batches = mutableListOf<Batch>()
        val view = ComputerScreenView(
            scope = this,
            watch = { hear -> for (h in stream) hear(h) },
            give = { batches += it; true },
            wait = { yield() },
        )

        view.open()
        stream.send(Heard.Opened("view-1"))
        stream.send(Heard.Shown(screen(display = 1, supportsPhoneScreen = true, isPhoneScreen = false)))
        stream.send(Heard.Picture(seq = 1, isKey = true, data = byteArrayOf(1)))
        while (view.phase != ComputerScreenView.Phase.Live) yield()
        while (batches.size < 1) yield()
        batches.clear()

        // Request phone screen; repeated same-dimension request while pending is idempotent.
        view.showPhoneScreen(393.0, 852.0)
        while (batches.size < 1) yield()
        assertEquals(PhoneScreen(392, 852), batches[0].phoneScreen)
        view.showPhoneScreen(393.0, 852.0)
        yield()
        assertEquals(1, batches.size)

        // Selecting current physical display 1 while pending MUST send showDisplay: 1 to cancel!
        view.showDisplay(1)
        while (batches.size < 2) yield()
        assertEquals(1L, batches[1].showDisplay)

        // Request phone screen again, then receive fallback notice (frame 10) -> clears pending without ending stream.
        view.showPhoneScreen(393.0, 852.0)
        while (batches.size < 3) yield()
        stream.send(Heard.Notice("Couldn’t create a phone-shaped screen."))
        while (view.notice?.message != "Couldn’t create a phone-shaped screen.") yield()
        assertEquals(ComputerScreenView.Phase.Live, view.phase)

        // Active phone screen switches back to display 1 cleanly.
        stream.send(Heard.Shown(screen(display = 99, supportsPhoneScreen = true, isPhoneScreen = true)))
        while (view.screen?.isPhoneScreen != true) yield()
        view.showDisplay(1)
        while (batches.size < 4) yield()
        assertEquals(1L, batches[3].showDisplay)

        // Windows (`supportsPhoneScreen = false`) ignores showPhoneScreen.
        stream.send(Heard.Shown(screen(display = 7, system = "windows", supportsPhoneScreen = false)))
        while (view.screen?.display != 7L) yield()
        view.showPhoneScreen(393.0, 852.0)
        yield()
        assertEquals(4, batches.size)
        stream.close()
    }

    @Test fun clipboardCopyPasteOutcomesAndMacLinkOnlyHttpEndpoints() = runBlocking {
        // Preview formatting & menu header copy.
        assertEquals("hello world", ComputerScreen.clipboardPreview("  hello\n\t world  "))
        assertEquals("a".repeat(48) + "…", ComputerScreen.clipboardPreview("a".repeat(60)))
        assertEquals("On computer: hi", clipboardMenuHeader(ClipboardPreview(ClipboardKind.Text, "hi")))
        assertEquals("On computer: image", clipboardMenuHeader(ClipboardPreview(ClipboardKind.Image)))
        assertEquals("On computer: text over 64 KB", clipboardMenuHeader(ClipboardPreview(ClipboardKind.TooLarge)))
        assertEquals("Computer clipboard is empty", clipboardMenuHeader(ClipboardPreview(ClipboardKind.Empty)))

        // View-level paste/copy state machine (Mac Cmd+V, Windows Ctrl+V, look-only CopiedOnly, local size/empty checks).
        val stream = Channel<Heard>(Channel.UNLIMITED)
        val batches = mutableListOf<Batch>()
        val writes = mutableListOf<ClipboardWrite>()
        var readResult: () -> ClipboardContent = { ClipboardContent(ClipboardKind.Empty) }
        var writeError: LifeError? = null
        var cardError: LifeError? = null
        val view = ComputerScreenView(
            scope = this,
            watch = { hear -> for (h in stream) hear(h) },
            give = { batches += it; true },
            wait = { yield() },
            readClipboard = { readResult() },
            writeClipboard = {
                writes += it
                writeError?.let { error -> throw error }
            },
            giveCard = { cardError?.let { error -> throw error } ?: setOf(ComputerScreen.CardPart.Kind.Number) },
        )

        view.open()
        stream.send(Heard.Opened("view-1"))
        stream.send(Heard.Shown(screen(display = 1, canControl = true)))
        stream.send(Heard.Picture(seq = 1, isKey = true, data = byteArrayOf(1)))
        while (view.phase != ComputerScreenView.Phase.Live) yield()
        while (batches.size < 1) yield()
        batches.clear()

        assertEquals(ComputerScreenView.ClipboardPasteOutcome.Pasted, view.pasteToComputer("hello mac"))
        assertEquals(listOf(ClipboardWrite("view-1", "hello mac")), writes)
        while (batches.size < 1) yield()
        assertEquals(Input.key("v", listOf(Modifier.Command)), batches[0].inputs!!.single())

        // Windows sends Ctrl+V.
        stream.send(Heard.Shown(screen(display = 7, canControl = true, system = "windows")))
        while (view.screen?.isWindows != true) yield()
        assertEquals(ComputerScreenView.ClipboardPasteOutcome.Pasted, view.pasteToComputer("hello win"))
        while (batches.size < 2) yield()
        assertEquals(Input.key("v", listOf(Modifier.Control)), batches[1].inputs!!.single())

        // Look-only copies without sending keystroke; empty and > 64 KB rejected locally.
        stream.send(Heard.Shown(screen(display = 7, canControl = false, system = "windows")))
        while (view.screen?.canControl != false) yield()
        assertEquals(ComputerScreenView.ClipboardPasteOutcome.CopiedOnly, view.pasteToComputer("copy only"))
        assertEquals(2, batches.size)
        assertEquals(ComputerScreenView.ClipboardPasteOutcome.Empty, view.pasteToComputer(""))
        assertEquals(ComputerScreenView.ClipboardPasteOutcome.TooLarge, view.pasteToComputer("a".repeat(65_537)))
        assertEquals(3, writes.size)

        // Copy outcomes never break the live stream.
        readResult = { ClipboardContent(ClipboardKind.Text, "hi", "hi") }
        assertEquals(ComputerScreenView.ClipboardCopyOutcome.Text("hi"), view.copyFromComputer())
        readResult = { ClipboardContent(ClipboardKind.Image) }
        assertEquals(ComputerScreenView.ClipboardCopyOutcome.Image, view.copyFromComputer())
        readResult = { ClipboardContent(ClipboardKind.TooLarge) }
        assertEquals(ComputerScreenView.ClipboardCopyOutcome.TooLarge, view.copyFromComputer())
        readResult = { throw LifeError.Refused("Your computer is locked.") }
        assertEquals(ComputerScreenView.ClipboardCopyOutcome.Failed("Your computer is locked."), view.copyFromComputer())
        assertNull(view.updateNeeded)

        // A proven older computer leads to Updates, asked once a tap; any other answer takes that back.
        readResult = { throw LifeError.Failed("old clipboard", 404, needsUpdate = true) }
        assertEquals(ComputerScreenView.ClipboardCopyOutcome.NeedsUpdate, view.copyFromComputer())
        assertEquals("old clipboard", view.updateNeeded)
        writeError = LifeError.Failed("old clipboard", 404, needsUpdate = true)
        assertEquals(ComputerScreenView.ClipboardPasteOutcome.NeedsUpdate, view.pasteToComputer("once"))
        assertEquals(4, writes.size)
        writeError = LifeError.TimedOut
        assertEquals(ComputerScreenView.ClipboardPasteOutcome.Failed(LifeError.TimedOut.reason), view.pasteToComputer("unsure"))
        assertNull(view.updateNeeded)
        val number = listOf(ComputerScreen.CardPart(ComputerScreen.CardPart.Kind.Number, "4242424242424242"))
        cardError = LifeError.Failed("old card", 404, needsUpdate = true)
        assertEquals(ComputerScreenView.CardFillOutcome.NeedsUpdate, view.fillCard(number, isTapped = false))
        assertEquals("old card", view.updateNeeded)
        cardError = null
        assertEquals(ComputerScreenView.CardFillOutcome.Filled(setOf(ComputerScreen.CardPart.Kind.Number)), view.fillCard(number, isTapped = false))
        assertNull(view.updateNeeded)
        assertEquals(ComputerScreenView.Phase.Live, view.phase)
        stream.close()

        // HTTP endpoint verification: LINK_ONLY, URL query encoding, and a 50 KB clipboard.
        FakeLife().use { life ->
            val paired = life.pair()
            val store = FakeLife.Memory(paired)
            var hits = 0
            var lastQuery: String? = null
            var lastPostBody: String? = null
            val bigText = "x".repeat(50_000)

            life.computerScreen = { ex ->
                hits++
                when (ex.requestURI.path) {
                    "/computer-screen/clipboard" -> if (ex.requestMethod == "GET") {
                        lastQuery = ex.requestURI.rawQuery
                        ex.answer(200, """{"kind":"text","preview":"xxx","text":"$bigText"}""")
                    } else {
                        lastPostBody = ex.requestBody.readBytes().decodeToString()
                        ex.answer(200, """{"ok":true}""")
                    }
                    else -> ex.answer(404)
                }
            }

            // Release client without Mac link refuses both clipboard endpoints locally with zero network hits.
            val strictApi = LifeAPI(MCPClient(store, trustsLoopback = false), paired.pairingId)
            for (call in listOf<suspend () -> Unit>(
                { strictApi.readComputerClipboard("v1") },
                { strictApi.writeComputerClipboard(ClipboardWrite("v1", "hi")) },
            )) {
                var refused: LifeError? = null
                try {
                    call()
                } catch (e: LifeError) {
                    refused = e
                }
                assertEquals(ComputerScreen.LINK_ONLY, refused?.reason)
            }
            assertEquals(0, hits)

            // Trusted loopback test client: query param encoded safely and 50 KB response succeeds.
            val debugApi = LifeAPI(MCPClient(store, trustsLoopback = true), paired.pairingId)
            val content = debugApi.readComputerClipboard("view-1/a?b=c")
            assertEquals(ClipboardKind.Text, content.kind)
            assertEquals(bigText, content.text)
            assertNotNull(lastQuery)
            val decodedView = URLDecoder.decode(lastQuery!!.removePrefix("view="), StandardCharsets.UTF_8.name())
            assertEquals("view-1/a?b=c", decodedView)

            debugApi.writeComputerClipboard(ClipboardWrite("view-1", "pasted"))
            val postJson = Json.parseToJsonElement(checkNotNull(lastPostBody)).jsonObject
            assertEquals("view-1", postJson["view"]?.jsonPrimitive?.content)
            assertEquals("pasted", postJson["text"]?.jsonPrimitive?.content)

            // Only a missing route proves the computer older.
            for ((status, isOlder) in listOf(403 to false, 404 to true, 500 to false)) {
                life.computerScreen = { it.answer(status) }
                val error = runCatching { debugApi.readComputerClipboard("v1") }.exceptionOrNull() as LifeError.Failed
                assertEquals("$status", isOlder, error.needsUpdate)
            }
        }
    }

    @Test fun handsGesturesStickyModifiersAndViewportCoordinateMapping() {
        val inputs = mutableListOf<List<Input>>()
        val typed = mutableListOf<Pair<String, List<Modifier>>>()
        val hands = ComputerScreenHands(
            sendInputs = { inputs += it },
            sendTyped = { t, mods -> typed += t to mods },
        )

        // Single, double, triple click cycle within 400 ms and 3% distance; far tap resets to 1.
        hands.tap(0.5, 0.5, nowMillis = 1000L)
        hands.tap(0.51, 0.5, nowMillis = 1200L)
        hands.tap(0.51, 0.51, nowMillis = 1350L)
        hands.tap(0.51, 0.51, nowMillis = 1500L) // wraps back to 1
        hands.tap(0.8, 0.8, nowMillis = 1600L) // far -> 1
        assertEquals(listOf(1, 2, 3, 1, 1), inputs.map { it[0].clicks })

        // Sticky modifiers apply in canonical order and clear on next act/type.
        inputs.clear()
        hands.toggle(Modifier.Shift)
        hands.toggle(Modifier.Command)
        hands.secondaryTap(0.2, 0.3)
        assertTrue(hands.modifiers.isEmpty())
        assertEquals(listOf(Modifier.Command, Modifier.Shift), inputs.single()[0].modifiers)
        assertEquals(Button.Right, inputs.single()[0].button)

        // Sub-pixel scroll accumulation carries remainder cleanly.
        inputs.clear()
        hands.scroll(0.4, 0.4, 0.5, 0.5)
        hands.scroll(0.4, 0.4, 0.5, 0.5)
        assertTrue(inputs.isEmpty())
        hands.scroll(0.4, 0.4, 0.5, 0.5)
        assertEquals(listOf(Input.scroll(1, 1, 0.5, 0.5)), inputs.single())

        // Newline and tab map to named keys; normal text uses typed with held modifiers.
        inputs.clear()
        hands.type("\n")
        hands.type("\t")
        hands.toggle(Modifier.Control)
        hands.type("c")
        assertEquals(listOf("return", "tab"), inputs.map { it.single().key })
        assertEquals(listOf("c" to listOf(Modifier.Control)), typed)

        // Viewport coordinate mapping: 16:10 video (1600x1000) fitted in 1000x1000 container -> left=0, top=187.5, height=625.
        val vp = ScreenViewport()
        val fit = ScreenViewport.fittedRect(1000f, 1000f, 1600, 1000)
        assertEquals(0f, fit.left, 0.01f)
        assertEquals(187.5f, fit.top, 0.01f)
        assertEquals(1000f, fit.width, 0.01f)
        assertEquals(625f, fit.height, 0.01f)

        val (cx, cy) = vp.toNormalized(500f, 500f, 1000f, 1000f, 1600, 1000)
        assertEquals(0.5, cx, 1e-4)
        assertEquals(0.5, cy, 1e-4)

        // Zoom 2x anchored at center, then pan right by +200px: screen center (500, 500) now hits normalized x = 0.4.
        val zoomed = vp.transform(2f, 200f, 0f, 500f, 500f, 1000f, 1000f, 1600, 1000)
        assertEquals(2f, zoomed.scale, 0.001f)
        assertEquals(200f, zoomed.panX, 0.01f)
        val (zx, zy) = zoomed.toNormalized(500f, 500f, 1000f, 1000f, 1600, 1000)
        assertEquals(0.4, zx, 1e-4)
        assertEquals(0.5, zy, 1e-4)

        // Scale clamps to [1, 6].
        val overZoomed = vp.transform(20f, 0f, 0f, 500f, 500f, 1000f, 1000f, 1600, 1000)
        assertEquals(ScreenViewport.MAX_SCALE, overZoomed.scale, 0.001f)
        val underZoomed = vp.transform(0.2f, 0f, 0f, 500f, 500f, 1000f, 1000f, 1600, 1000)
        assertEquals(ScreenViewport.MIN_SCALE, underZoomed.scale, 0.001f)
    }
}
