package com.ericedouard.life.pictures

import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.answers.Purchase
import com.ericedouard.life.answers.PurchaseStep
import com.ericedouard.life.cards.PurchaseView
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Design
import com.ericedouard.life.ui.LifeTheme
import java.io.File
import org.junit.Rule
import org.junit.Test

class PurchasePictures {
    @get:Rule val rule = createComposeRule()

    @Test fun states() {
        check(Build.HARDWARE == "ranchu")
        val folder = File(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: error("Run with Gradle"))
        folder.mkdirs()
        val shop = Purchase.Checkout("harbour.example", "https://harbour.example", "Winter Concert", "")
        val ticket = Purchase("browser", "ticket to Winter Concert", "1", "Sat 9 Jan, 20:00. Fees included.", "€24.50", 2450, "EUR", shop)
        var mode by mutableStateOf("asking")
        var dark by mutableStateOf(false)
        var large by mutableStateOf(false)
        rule.setContent {
            val configuration = Configuration(LocalConfiguration.current)
            configuration.uiMode = (configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                (if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
            CompositionLocalProvider(
                LocalConfiguration provides configuration,
                LocalDensity provides Density(LocalDensity.current.density, if (large) 1.5f else 1f),
            ) {
                LifeTheme(Design.builtIn, hasHaptics = { false }) {
                    Box(Modifier.width(390.dp).background(Brand.current.page).testTag("purchase").padding(16.dp)) {
                        PurchaseView(
                            when (mode) {
                                "price" -> ticket.copy(total = "€27.00", amount = 2700, checkout = shop.copy(earlierTotal = ticket.total))
                                "same" -> ticket.copy(checkout = shop.copy(earlierTotal = ticket.total))
                                else -> ticket
                            },
                            PurchaseStep.entries.firstOrNull { it.name == mode }, "Visa ending 4242".takeUnless { mode == "empty" },
                            "Expires 08/29", "Paid at 15:04 with Visa ending 4242", true, {}, {}, {}, {}, {}, {}, {}, {},
                        )
                    }
                }
            }
        }
        for (night in listOf(false, true)) for (big in listOf(false, true)) {
            for (state in listOf("asking", "empty", "price", "same") + PurchaseStep.entries.map { it.name }) {
                rule.runOnIdle { dark = night; large = big; mode = state }
                rule.waitForIdle()
                when (state) {
                    "Checking", "Paying" -> {
                        rule.onNodeWithText("Visa ending 4242").assertExists()
                        rule.onNodeWithText("See the checkout").assertExists()
                        rule.onNodeWithText("Later").assertIsNotEnabled()
                        rule.onNodeWithText("Drop it").assertIsNotEnabled()
                        rule.onNodeWithText(if (state == "Checking") "Confirm it's you." else "Life is checking the total again.").assertExists()
                    }
                    "Hand" -> rule.onNodeWithText("Finish this on your computer").assertExists()
                    "Refused" -> rule.onNodeWithText("Nothing was paid.").assertExists()
                    "Unknown" -> rule.onNodeWithText("1 ticket to Winter Concert · €24.50 to harbour.example").assertExists()
                    "price" -> rule.onNodeWithText("The price changed, so Life paid nothing").assertExists()
                    "same" -> rule.onNodeWithText("Pay €24.50 to harbour.example for 1 ticket to Winter Concert?").assertExists()
                    "Changed" -> {
                        rule.onNodeWithText("The checkout changed, so Life paid nothing").assertExists()
                        rule.onNodeWithText("Life is looking at it again.").assertExists()
                        rule.onNodeWithText("Pay €24.50").assertDoesNotExist()
                    }
                }
                val look = (if (night) "dark" else "light") + (if (big) "-large" else "")
                val name = "purchase-$state-$look.png"
                File(folder, name).outputStream().use {
                    rule.onNodeWithTag("purchase").captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it)
                }
                File(folder, "pictures.jsonl").appendText("""{"file":"$name","screen":"Purchase","shows":"$state","look":"$look"}""" + "\n")
            }
        }
    }
}
