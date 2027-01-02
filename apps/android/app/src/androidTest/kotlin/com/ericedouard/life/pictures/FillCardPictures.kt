package com.ericedouard.life.pictures

import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.R
import com.ericedouard.life.Store
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.screen.ComputerScreen
import com.ericedouard.life.screen.ComputerScreen.CardPart.Kind
import com.ericedouard.life.screen.ComputerScreenBottomBar
import com.ericedouard.life.screen.ComputerScreenCard
import com.ericedouard.life.screen.ComputerScreenCardFill
import com.ericedouard.life.screen.ComputerScreenCardHost
import com.ericedouard.life.screen.ComputerScreenFillCard
import com.ericedouard.life.screen.ComputerScreenHands
import com.ericedouard.life.screen.ComputerScreenLaunch
import com.ericedouard.life.screen.ComputerScreenNoticeView
import com.ericedouard.life.screen.ComputerScreenView
import com.ericedouard.life.screen.ScreenIconButton
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.signin.PaymentCard
import com.ericedouard.life.toasts.Toasts
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Design
import com.ericedouard.life.ui.LifeTheme
import com.ericedouard.life.ui.Pill
import java.io.File
import java.time.Instant
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Rule
import org.junit.Test

/** What stands over and under his computer's screen: a made-up screen sends no video here. */
class FillCardPictures {
    @get:Rule val rule = createComposeRule()

    init {
        check(Build.HARDWARE == "ranchu") { "Pictures are taken on an emulator only." }
    }

    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val card = PaymentCard.of("4242424242424242", "Ines Made-Up", "2039-08", "123", Instant.parse("2026-12-31T12:00:00Z"))!!

    private fun filled(vararg kinds: Kind) = ComputerScreenCardFill { _, _ -> ComputerScreenView.CardFillOutcome.Filled(kinds.toSet()) }

    @Test fun fillCard() {
        val states = listOf(filled(), filled(Kind.Number, Kind.Expiry), filled(Kind.Number, Kind.Expiry, Kind.Code))
        runBlocking { states.drop(1).forEach { it.fill { card } } }
        val screen = ComputerScreen.Screen(1, listOf(ComputerScreen.Display(1, "Main")), 1200, 800, canControl = true, supportsPhoneScreen = true)
        val store = Store.of(instrumentation.targetContext)
        val host = ComputerScreenCardHost(store.answers, TabbedPages(), Toasts(), { null }, { null }, {}, { Job() })
        val paid = ComputerScreenCard(
            host, ComputerScreenLaunch("dec_000000000001", "0", "Buy the ticket", doneOptionId = "paid", doneButtonLabel = "I paid"),
            mutableStateOf(emptyMap()),
        )
        var scale by mutableFloatStateOf(1f)
        rule.setContent {
            LifeTheme(Design.builtIn, hasHaptics = { false }) {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale)) {
                    Column(Modifier.width(380.dp).background(Brand.current.page).testTag("states"), Arrangement.spacedBy(24.dp)) {
                        val scope = rememberCoroutineScope()
                        for (fill in states) {
                            val view = remember { ComputerScreenView(MainScope(), watch = {}, give = { true }) }
                            ComputerScreenBottomBar(
                                view, ComputerScreenHands(view), screen, {}, {}, {}, card = paid,
                                fillCard = { ComputerScreenFillCard(fill, store.savedLogins, scope) {} },
                                isDoneNext = fill.step == ComputerScreenCardFill.Step.Filled, onRefocus = null, modifier = Modifier.padding(12.dp),
                            )
                        }
                    }
                }
            }
        }
        for ((size, name) in listOf(1f to "fill-card", 1.5f to "fill-card-large-text")) {
            scale = size
            keep(name, "Fill card before, for a field Life can't tell, and filled.", if (size == 1f) "as the phone is" else "larger text")
        }
    }

    /** What leads back from a pairing the computer refuses, and from a screen he can only look at: each on a whole page. */
    @Test fun wayBack() {
        val ended = ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Revoked)
        val pages = listOf<Triple<String, String, @Composable () -> Unit>>(
            Triple("revoked", "No longer paired: Pair again.") { Notice(ended) },
            Triple("unknown", "Not known right now: Pair again, then Try again.") { Notice(ComputerScreenView.Phase.UnknownPhone) },
            Triple("older", "An older computer: Open Updates, then Try again.") {
                Notice(ComputerScreenView.Phase.NeedsUpdate("Update Life on your computer to see it from here."))
            },
            Triple("older-clipboard", "An older computer can't share its clipboard: Open Updates over the keys.") { OlderClipboard() },
            Triple("set-up", "Look only, Accessibility still to do: Set up.") { LookOnly {} },
            Triple("look-only", "Look only, nothing left to set up: Try again.") { LookOnly(null) },
        )
        var page by mutableStateOf<@Composable () -> Unit>(pages.first().third)
        var look by mutableStateOf(1f to false)
        var isShort by mutableStateOf(false)
        rule.setContent {
            val (scale, isDark) = look
            val night = if (isDark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
            val configuration = Configuration(LocalConfiguration.current).apply {
                uiMode = uiMode and Configuration.UI_MODE_NIGHT_MASK.inv() or night
            }
            CompositionLocalProvider(
                LocalConfiguration provides configuration, LocalDensity provides Density(LocalDensity.current.density, scale),
            ) {
                LifeTheme(Design.builtIn, hasHaptics = { false }) {
                    val size = if (isShort) Modifier.fillMaxWidth().height(SHORT_WINDOW) else Modifier.fillMaxSize()
                    Box(size.background(Brand.current.page).testTag("states")) {
                        key(page) { page() }
                        // Where ComputerScreenPage has it.
                        Box(Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(horizontal = 16.dp, vertical = 12.dp)) {
                            ScreenIconButton(R.drawable.ic_close, "Close") {}
                        }
                    }
                }
            }
        }
        for ((name, shows, content) in pages) {
            page = content
            for ((suffix, scale, isDark) in listOf(
                Triple("", 1f, false), Triple("-dark", 1f, true), Triple("-large-text", 2f, false), Triple("-large-text-dark", 2f, true),
            )) {
                look = scale to isDark
                keep("screen-$name$suffix", shows, "${if (isDark) "dark" else "light"}, ${if (scale == 1f) "usual" else "200%"} text")
            }
        }
        // The most words and buttons a notice has, in the least room.
        look = 2f to false
        isShort = true
        page = { Notice(ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Permission), stepId = "computer_screen") }
        keep("screen-short-top", "Screen Recording still to allow, as it opens in a short window.", "light, 200% text, short window")
        rule.onNodeWithText("Try again").performScrollTo()
        keep("screen-short-end", "The same, scrolled to Try again.", "light, 200% text, short window")
    }

    @Composable private fun Notice(phase: ComputerScreenView.Phase, stepId: String? = null) = ComputerScreenNoticeView(
        phase, canUnlock = false, unlockCaption = null, macStepId = stepId, onRefreshSettingsIfNeeded = {},
        onTurnOnScreenOnPhone = { null }, onUnlockHost = { HostUnlock.Outcome.Cancelled }, onOpen = {}, onPair = {}, onOpenUpdates = {},
        computerStepButton = { Pill("Set up on your computer", primary = true) {} },
    )

    @Composable private fun LookOnly(onSetUp: (() -> Unit)?) {
        val screen = ComputerScreen.Screen(1, listOf(ComputerScreen.Display(1, "Main")), 1200, 800, canControl = false, supportsPhoneScreen = false)
        val view = remember { ComputerScreenView(MainScope(), watch = {}, give = { true }) }
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
            ComputerScreenBottomBar(
                view, ComputerScreenHands(view), screen, {}, {}, {}, card = null, fillCard = null, isDoneNext = false, onRefocus = null,
                modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp), onSetUpControl = onSetUp,
            )
        }
    }

    @Composable private fun OlderClipboard() {
        val screen = ComputerScreen.Screen(1, listOf(ComputerScreen.Display(1, "Main")), 1200, 800, canControl = true, supportsPhoneScreen = true)
        val scope = rememberCoroutineScope()
        val view = remember {
            ComputerScreenView(
                scope,
                watch = { hear ->
                    hear(ComputerScreen.Heard.Opened("made-up"))
                    hear(ComputerScreen.Heard.Shown(screen))
                    hear(ComputerScreen.Heard.Picture(1, isKey = true, data = byteArrayOf(1)))
                    awaitCancellation()
                },
                give = { true },
                readClipboard = { throw LifeError.Failed("Update Life on your computer to share the clipboard.", 404, needsUpdate = true) },
            )
        }
        LaunchedEffect(view) {
            view.open()
            snapshotFlow { view.phase }.first { it == ComputerScreenView.Phase.Live }
            view.copyFromComputer()
        }
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
            ComputerScreenBottomBar(
                view, ComputerScreenHands(view), screen, {}, {}, {}, card = null, fillCard = null, isDoneNext = false, onRefocus = null,
                modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp),
            )
        }
    }

    private fun keep(name: String, shows: String, look: String) {
        val folder = File(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: error("Run it with Gradle"))
        folder.mkdirs()
        rule.waitForIdle()
        File(folder, "$name.png").outputStream().use {
            rule.onNodeWithTag("states").captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it)
        }
        val line = buildJsonObject {
            put("file", "$name.png")
            put("screen", "See my computer")
            put("shows", shows)
            put("look", look)
        }
        File(folder, "pictures.jsonl").appendText("$line\n")
    }

    private companion object {
        /** A phone on its side, or half of one. */
        val SHORT_WINDOW = 411.dp
    }
}
