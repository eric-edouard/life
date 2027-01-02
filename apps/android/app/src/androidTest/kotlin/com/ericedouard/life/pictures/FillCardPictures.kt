package com.ericedouard.life.pictures

import android.graphics.Bitmap
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.Store
import com.ericedouard.life.answers.HostUnlock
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
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.signin.PaymentCard
import com.ericedouard.life.toasts.Toasts
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Design
import com.ericedouard.life.ui.LifeTheme
import java.io.File
import java.time.Instant
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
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
                                view, ComputerScreenHands(view), screen, {}, {}, card = paid,
                                fillCard = { ComputerScreenFillCard(fill, store.savedLogins, scope) {} },
                                isDoneNext = fill.step == ComputerScreenCardFill.Step.Filled, onRefocus = null, modifier = Modifier.padding(12.dp),
                            )
                        }
                    }
                }
            }
        }
        take("fill-card", "Fill card before, for a field Life can't tell, and filled.") { scale = it }
    }

    /** What leads back from a pairing the computer refuses, and from a screen he can only look at. */
    @Test fun wayBack() {
        val screen = ComputerScreen.Screen(1, listOf(ComputerScreen.Display(1, "Main")), 1200, 800, canControl = false, supportsPhoneScreen = false)
        var scale by mutableFloatStateOf(1f)
        rule.setContent {
            LifeTheme(Design.builtIn, hasHaptics = { false }) {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale)) {
                    Column(Modifier.width(380.dp).background(Brand.current.page).testTag("states")) {
                        for (phase in listOf(ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Revoked), ComputerScreenView.Phase.UnknownPhone)) {
                            Box(Modifier.height(260.dp)) {
                                ComputerScreenNoticeView(
                                    phase, canUnlock = false, unlockCaption = null, macStepId = null, onRefreshSettingsIfNeeded = {},
                                    onTurnOnScreenOnPhone = { null }, onUnlockHost = { HostUnlock.Outcome.Cancelled }, onOpen = {}, onPair = {},
                                    computerStepButton = {},
                                )
                            }
                        }
                        for (setUp in listOf<(() -> Unit)?>({}, null)) {
                            val view = remember { ComputerScreenView(MainScope(), watch = {}, give = { true }) }
                            ComputerScreenBottomBar(
                                view, ComputerScreenHands(view), screen, {}, {}, card = null, fillCard = null, isDoneNext = false,
                                onRefocus = null, modifier = Modifier.padding(12.dp), onSetUpControl = setUp,
                            )
                        }
                    }
                }
            }
        }
        take("screen-way-back", "No longer paired, not known right now, then Accessibility still to do and not.") { scale = it }
    }

    private fun take(called: String, shows: String, setScale: (Float) -> Unit) {
        val folder = File(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: error("Run it with Gradle"))
        folder.mkdirs()
        for ((size, name) in listOf(1f to called, 1.5f to "$called-large-text")) {
            setScale(size)
            rule.waitForIdle()
            File(folder, "$name.png").outputStream().use {
                rule.onNodeWithTag("states").captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it)
            }
            val line = buildJsonObject {
                put("file", "$name.png")
                put("screen", "See my computer")
                put("shows", shows)
                put("look", if (size == 1f) "as the phone is" else "larger text")
            }
            File(folder, "pictures.jsonl").appendText("$line\n")
        }
    }
}
