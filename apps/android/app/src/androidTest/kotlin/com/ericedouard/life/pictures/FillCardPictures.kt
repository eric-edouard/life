package com.ericedouard.life.pictures

import android.graphics.Bitmap
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.rememberCoroutineScope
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
import com.ericedouard.life.screen.ComputerScreen
import com.ericedouard.life.screen.ComputerScreen.CardPart.Kind
import com.ericedouard.life.screen.ComputerScreenBottomBar
import com.ericedouard.life.screen.ComputerScreenCardFill
import com.ericedouard.life.screen.ComputerScreenFillCard
import com.ericedouard.life.screen.ComputerScreenHands
import com.ericedouard.life.screen.ComputerScreenView
import com.ericedouard.life.signin.PaymentCard
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Design
import com.ericedouard.life.ui.LifeTheme
import java.io.File
import java.time.Instant
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Rule
import org.junit.Test

/** The keys under his computer's screen while a shop's page is in his hands: a made-up screen sends no video here. */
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
        rule.setContent {
            LifeTheme(Design.builtIn, hasHaptics = { false }) {
                Column(Modifier.width(380.dp).background(Brand.current.page).testTag("states"), Arrangement.spacedBy(32.dp)) {
                    val density = LocalDensity.current
                    for (scale in listOf(1f, 1.5f)) CompositionLocalProvider(LocalDensity provides Density(density.density, scale)) {
                        for (fill in states) {
                            val scope = rememberCoroutineScope()
                            val view = ComputerScreenView(MainScope(), watch = {}, give = { true })
                            ComputerScreenBottomBar(
                                view, ComputerScreenHands(view), screen, {}, {}, card = null,
                                fillCard = { ComputerScreenFillCard(fill, Store.of(instrumentation.targetContext).savedLogins, scope) {} },
                                isDoneNext = false, onRefocus = null, modifier = Modifier.padding(12.dp),
                            )
                        }
                    }
                }
            }
        }
        val folder = File(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: error("Run it with Gradle"))
        folder.mkdirs()
        File(folder, "fill-card.png").outputStream().use {
            rule.onNodeWithTag("states").captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it)
        }
        File(folder, "pictures.jsonl").appendText(
            buildJsonObject {
                put("file", "fill-card.png")
                put("screen", "See my computer")
                put("shows", "Fill card before, for a field Life can't tell, and filled; then the same in larger text.")
                put("look", "as the phone is")
            }.toString() + "\n",
        )
    }
}
