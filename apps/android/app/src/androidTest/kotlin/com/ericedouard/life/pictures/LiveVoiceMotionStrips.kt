package com.ericedouard.life.pictures

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import com.ericedouard.life.App
import com.ericedouard.life.Store
import com.ericedouard.life.livevoice.AudioStartResult
import com.ericedouard.life.livevoice.LiveVoiceAudio
import com.ericedouard.life.livevoice.LiveVoiceBar
import com.ericedouard.life.livevoice.LiveVoiceInfo
import com.ericedouard.life.livevoice.LiveVoiceState
import com.ericedouard.life.thread.AskField
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.THREAD_TAB
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Design
import com.ericedouard.life.ui.LifeTheme
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import mockwebserver3.MockResponse
import okio.Buffer
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Deterministic Compose frame-strip captures (autoAdvance = false) proving "nothing blinks":
 * (i) first letter typed, (ii) tap on the voice key until the bar is open, (iii) End, (iv) Life stops speaking.
 */
class LiveVoiceMotionStrips {
    @get:Rule val rule = createComposeRule()

    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val folder = File(
        InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: error("Run it with Gradle"),
    )

    private val silentAudio = object : LiveVoiceAudio {
        override fun start(onPcm: (ByteArray, Float) -> Unit, onSystemEnd: () -> Unit) = AudioStartResult.Started
        override fun setSpeed(speed: Double) = Unit
        override fun play(pcm24k: ByteArray, onLevel: (Float) -> Unit) = onLevel(0.75f)
        override fun flushPlayback() = Unit
        override fun stopMicrophone() = Unit
        override suspend fun awaitPlaybackDrain(maxWaitMs: Long) = Unit
        override fun stop() = Unit
    }

    init {
        check(Build.HARDWARE == "ranchu") { "Motion strips run on an emulator only." }
    }

    @Before fun setUp() {
        val device = UiDevice.getInstance(instrumentation)
        device.executeShellCommand("cmd uimode night yes")
        device.executeShellCommand("settings put global animator_duration_scale 1")
        Store.liveVoiceAudioOverride = silentAudio
    }

    @After fun tearDown() {
        Store.of(context).liveVoice.end(sendEnd = false)
        Store.liveVoiceAudioOverride = null
        UiDevice.getInstance(instrumentation).executeShellCommand("cmd uimode night no")
    }

    @Test fun stripFirstLetterTyped() = withPairedApp { app ->
        rule.mainClock.autoAdvance = false
        rule.setContent {
            LifeTheme(Design.builtIn, hasHaptics = { false }) {
                Box(Modifier.width(360.dp).background(Brand.current.page).padding(vertical = 8.dp).testTag("strip")) {
                    AskField(app, AskedFrom(tab = THREAD_TAB))
                }
            }
        }
        rule.mainClock.advanceTimeByFrame()
        rule.waitForIdle()

        val frames = mutableListOf<Pair<Long, Bitmap>>()
        frames += 0L to capture()
        // Trigger first letter typed.
        rule.runOnIdle {
            app.draft("").edit { replace(0, length, "H") }
        }
        for (ms in listOf(32L, 64L, 96L, 144L, 192L, 256L, 360L)) {
            rule.mainClock.advanceTimeBy(ms - frames.last().first)
            frames += ms to capture()
        }
        saveStrip(
            name = "live-voice-strip-typed",
            shows = "8-frame strip of first letter typed: Send morphs in slot while left voice key slides/scales/fades in.",
            frames = frames,
        )
    }

    @Test fun stripVoiceKeyToBarOpen() = withPairedApp(
        events = listOf(
            """{"kind":"ready","conversation":"lv_strip","speed":1.0}""",
            """{"kind":"heard","text":"Did Nora answer?"}""",
        ),
    ) { app ->
        rule.mainClock.autoAdvance = false
        rule.setContent {
            LifeTheme(Design.builtIn, hasHaptics = { false }) {
                Box(Modifier.width(360.dp).background(Brand.current.page).padding(vertical = 8.dp).testTag("strip")) {
                    AskField(app, AskedFrom(tab = THREAD_TAB))
                }
            }
        }
        rule.mainClock.advanceTimeByFrame()
        rule.waitForIdle()

        val frames = mutableListOf<Pair<Long, Bitmap>>()
        frames += 0L to capture()
        rule.runOnIdle { app.store.liveVoice.start(greets = false) }
        for (ms in listOf(32L, 64L, 96L, 144L, 192L, 256L, 384L)) {
            rule.mainClock.advanceTimeBy(ms - frames.last().first)
            frames += ms to capture()
        }
        saveStrip(
            name = "live-voice-strip-open",
            shows = "8-frame strip of tapping voice key until live bar is open: single smooth height+fade open, keys slide out.",
            frames = frames,
        )
    }

    @Test fun stripEndConversation() = withPairedApp(
        events = listOf(
            """{"kind":"ready","conversation":"lv_strip_end","speed":1.0}""",
            """{"kind":"said","text":"Let me look."}""",
        ),
    ) { app ->
        rule.mainClock.autoAdvance = false
        rule.setContent {
            LifeTheme(Design.builtIn, hasHaptics = { false }) {
                Box(Modifier.width(360.dp).background(Brand.current.page).padding(vertical = 8.dp).testTag("strip")) {
                    AskField(app, AskedFrom(tab = THREAD_TAB))
                }
            }
        }
        rule.runOnIdle { app.store.liveVoice.start(greets = false) }
        rule.mainClock.advanceTimeBy(500L)
        rule.waitForIdle()

        val frames = mutableListOf<Pair<Long, Bitmap>>()
        frames += 0L to capture()
        rule.runOnIdle { app.store.liveVoice.end(sendEnd = false) }
        for (ms in listOf(32L, 64L, 96L, 144L, 192L, 256L, 384L)) {
            rule.mainClock.advanceTimeBy(ms - frames.last().first)
            frames += ms to capture()
        }
        saveStrip(
            name = "live-voice-strip-end",
            shows = "8-frame strip of tapping End: bar collapses smoothly and mic/voice keys return with no blink.",
            frames = frames,
        )
    }

    @Test fun stripLifeStopsSpeaking() {
        rule.mainClock.autoAdvance = false
        var barState by mutableStateOf(
            LiveVoiceState(
                info = LiveVoiceInfo("gemini-live", "Gemini Live"),
                phase = LiveVoiceState.Phase.Active,
                speaker = LiveVoiceState.Speaker.Life,
                speaking = LiveVoiceState.Speaker.Life,
                words = "Yes, she can do Tuesday or Thursday.",
                level = 0.8f,
            ),
        )
        rule.setContent {
            LifeTheme(Design.builtIn, hasHaptics = { false }) {
                Box(Modifier.width(360.dp).background(Brand.current.page).padding(16.dp).testTag("strip")) {
                    Column(Modifier.fillMaxWidth().background(Brand.current.tint, RoundedCornerShape(Brand.panel))) {
                        LiveVoiceBar(state = barState, onToggleMute = {}, onEnd = {}, onOpenSettings = {})
                    }
                }
            }
        }
        rule.mainClock.advanceTimeBy(400L)
        rule.waitForIdle()

        val frames = mutableListOf<Pair<Long, Bitmap>>()
        frames += 0L to capture()
        rule.runOnIdle {
            barState = barState.copy(speaking = LiveVoiceState.Speaker.None, level = 0f)
        }
        for (ms in listOf(32L, 64L, 96L, 144L, 192L, 240L, 320L)) {
            rule.mainClock.advanceTimeBy(ms - frames.last().first)
            frames += ms to capture()
        }
        saveStrip(
            name = "live-voice-strip-stop-speaking",
            shows = "8-frame strip of Life stopping speech: level bars ease smoothly down to 4 dp rest without snapping.",
            frames = frames,
        )
    }

    /** A 1,200-character chunk of his after a short one, then Life's answer, growing: the end always in sight, no jump to the top. */
    @Test fun stripLongWordsBothWays() {
        rule.mainClock.autoAdvance = false
        val mine = "We could leave early and stop for lunch by the lake. ".repeat(23).trim()
        val answer = "The pass is open until six, so nine is a good time. ".repeat(40).trim()
        var barState by mutableStateOf(
            LiveVoiceState(
                info = LiveVoiceInfo("gemini-live", "Gemini Live"),
                phase = LiveVoiceState.Phase.Active,
                speaker = LiveVoiceState.Speaker.Owner,
                words = mine.take(52),
            ),
        )
        rule.setContent {
            LifeTheme(Design.builtIn, hasHaptics = { false }) {
                Box(Modifier.width(360.dp).background(Brand.current.page).padding(16.dp).testTag("strip")) {
                    Column(Modifier.fillMaxWidth().background(Brand.current.tint, RoundedCornerShape(Brand.panel))) {
                        LiveVoiceBar(state = barState, onToggleMute = {}, onEnd = {}, onOpenSettings = {})
                    }
                }
            }
        }
        rule.mainClock.advanceTimeBy(1_000L)
        rule.waitForIdle()

        fun strip(name: String, shows: String, change: LiveVoiceState) {
            val frames = mutableListOf<Pair<Long, Bitmap>>()
            frames += 0L to capture()
            rule.runOnIdle { barState = change }
            for (ms in listOf(32L, 96L, 160L, 256L, 352L, 480L, 720L)) {
                rule.mainClock.advanceTimeBy(ms - frames.last().first)
                frames += ms to capture()
            }
            saveStrip(name = name, shows = shows, frames = frames)
        }
        strip("live-voice-strip-long-mine", "One sentence of his, then 1,200 characters at once.", barState.copy(words = mine))
        strip("live-voice-strip-turn", "Life's answer takes the place of his words.", barState.copy(speaker = LiveVoiceState.Speaker.Life, words = answer.take(60)))
        strip("live-voice-strip-grows", "The answer grows by a line.", barState.copy(words = answer.take(104)))
        strip("live-voice-strip-long-answer", "The answer's other 1,900 characters at once.", barState.copy(words = answer))
    }

    private fun withPairedApp(events: List<String> = emptyList(), body: (App) -> Unit) {
        val life = MadeUpLife(
            says = mapOf("read_life_conversation" to MadeUpDay.thread),
            liveVoice = { request ->
                when (request.url.encodedPath) {
                    "/live-voice" -> MockResponse.Builder()
                        .code(200)
                        .addHeader("content-type", "application/json")
                        .body("""{"id":"gemini-live","name":"Gemini Live","appearance":{"symbol":"wave","accent":"#8AB4F8"}}""")
                        .build()
                    "/live-voice/conversation" -> {
                        val payload = events.joinToString("\n", postfix = "\n")
                        val keepalive = """{"kind":"alive"}""" + "\n"
                        MockResponse.Builder()
                            .code(200)
                            .addHeader("content-type", "application/x-ndjson")
                            .throttleBody(bytesPerPeriod = 512, period = 2, unit = TimeUnit.SECONDS)
                            .body(Buffer().writeUtf8(payload + keepalive.repeat(120)))
                            .build()
                    }
                    else -> MockResponse(code = 204)
                }
            },
        )
        life.use { paired ->
            val store = Store.of(context)
            store.pairing.save(paired.credentials)
            runBlocking { store.liveVoice.refreshAvailability() }
            val app = App(context.applicationContext as Application)
            app.draft("").edit { replace(0, length, "") }
            try {
                body(app)
            } finally {
                store.liveVoice.end(sendEnd = false)
            }
        }
    }

    private fun capture(): Bitmap = rule.onNodeWithTag("strip").captureToImage().asAndroidBitmap()

    private fun saveStrip(name: String, shows: String, frames: List<Pair<Long, Bitmap>>) {
        val maxH = frames.maxOf { it.second.height }
        val cellW = frames.maxOf { it.second.width }
        val headerH = 36
        val gap = 4
        val totalW = frames.size * cellW + (frames.size - 1) * gap
        val totalH = headerH + maxH
        val out = Bitmap.createBitmap(totalW, totalH, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        canvas.drawColor(Color.parseColor("#111114"))
        val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 22f
        }
        val dividerPaint = Paint().apply { color = Color.parseColor("#33333A") }
        frames.forEachIndexed { idx, (ms, bmp) ->
            val x = idx * (cellW + gap)
            if (idx > 0) {
                canvas.drawRect((x - gap).toFloat(), 0f, x.toFloat(), totalH.toFloat(), dividerPaint)
            }
            canvas.drawText("${ms}ms", x + 10f, 25f, labelPaint)
            // Anchor each frame to the bottom so upward pill growth is visually obvious.
            canvas.drawBitmap(bmp, x.toFloat(), (headerH + maxH - bmp.height).toFloat(), null)
        }
        File(folder, "$name.png").outputStream().use { out.compress(Bitmap.CompressFormat.PNG, 100, it) }
        val line = buildJsonObject {
            put("file", "$name.png")
            put("screen", "Live voice motion strip")
            put("shows", shows)
            put("look", "dark, 8-frame strip")
        }
        File(folder, "pictures.jsonl").appendText("$line\n")
    }
}
