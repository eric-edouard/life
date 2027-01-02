package com.ericedouard.life.settings.privacy

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.OwnerCheck
import com.ericedouard.life.answers.passed
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.connector.LifeTokens
import com.ericedouard.life.maclink.MacLinkAddress
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.PairingStore
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The rows of a saved key, as the phone is paired with another computer under them. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BackupKeyRowsTest {
    @get:Rule val rule = createComposeRule()

    private val pairing = PairingStore(FakePreferences(), FlipSeal(), left = {})
    private val keys = BackupKeys(FakePreferences(), FlipSeal()).apply { check(keep(SAMPLE, "Cloud Drive")) }

    private fun pair(id: String, mac: String) = pairing.save(
        LifeCredentials(
            LifeEndpoint(ORIGIN, "client", "$ORIGIN/token", "$ORIGIN/mcp", MacLinkAddress(mac.repeat(52), "https://relay.example")),
            LifeTokens("access", "refresh", 1), id,
        ),
    )

    private fun show(check: suspend (String) -> OwnerCheck.Outcome) {
        pair("one", "a")
        rule.setContent { BackupKeyRows(pairing, keys, check, keysKept = 0) }
        rule.onNodeWithText(ROW, useUnmergedTree = true).performClick()
        rule.waitForIdle()
    }

    private fun seeHidden() {
        rule.onNodeWithText(SAMPLE, useUnmergedTree = true).assertDoesNotExist()
        rule.onNodeWithText(ROW, useUnmergedTree = true).assertExists()
    }

    /** Both are encrypted links, which read the same. */
    @Test fun aRevealedKeyGoesWithItsPairing() {
        show { passed() }
        rule.onNodeWithText(SAMPLE, useUnmergedTree = true).assertExists()
        val words = pairing.status.value.life
        rule.runOnIdle { pair("two", "b") }
        assertEquals(words, pairing.status.value.life)
        seeHidden()
    }

    @Test fun aCheckPassedForTheLastPairingRevealsNothing() {
        val prompt = CompletableDeferred<OwnerCheck.Outcome>()
        show { prompt.await() }
        rule.runOnIdle { pair("two", "b") }
        rule.waitForIdle()
        rule.runOnIdle { prompt.complete(passed()) }
        seeHidden()
    }

    private companion object {
        const val ORIGIN = "http://127.0.0.1:1"
        const val SAMPLE = "synthetic-key-sample"
        const val ROW = "Show backup key"
    }
}
