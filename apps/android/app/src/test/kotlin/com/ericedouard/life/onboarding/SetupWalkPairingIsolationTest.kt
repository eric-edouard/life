package com.ericedouard.life.onboarding

import androidx.compose.runtime.Composable
import com.ericedouard.life.App
import com.ericedouard.life.FakePreferences
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.connector.LifeEndpoint
import com.ericedouard.life.connector.LifeTokens
import com.ericedouard.life.pairing.FlipSeal
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.IntegrationAppearance
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Verifies strict pairing isolation of Day walk cursor, computer switching, and wire decoding. */
class SetupWalkPairingIsolationTest {
    private class DummyStep(override val id: String) : SetupStep {
        override val title = id
        override val lead = ""
        override fun isDone(app: App) = false
        @Composable override fun Content(app: App, leave: () -> Unit) = Unit
    }

    private fun creds(id: String, origin: String = "https://home.example") = LifeCredentials(
        LifeEndpoint(origin, "client", "$origin/token", "$origin/mcp"),
        LifeTokens("access-$id", "refresh-$id", 1),
        id,
    )

    @Test fun switchingComputersResetsWalkWhileKeepingNoPendant() {
        val prefs = FakePreferences()
        val store = SetupStore(prefs)
        val setup = Setup(
            listOf(DummyStep("notifications")),
            { store.record }, { store.record = it }, { false },
            { store.cursor }, { store.cursor = it },
        )
        setup.begin(on = "MACKEY_ONE")
        setup.stands(SetupPage.Past)
        setup.leavePage(SetupPage.Backup)
        setup.setNoPendant(true)
        setup.completeFlow()
        assertTrue(store.record.hasCompletedFlow)
        assertFalse(store.record.isOpen)

        // Same computer re-pair does NOT reopen.
        setup.begin(on = "MACKEY_ONE")
        assertFalse(store.record.isOpen)

        // Different computer resets walk state and reopens, keeping hasNoPendant.
        setup.dayStage = DayStage.Moment(SetupPage.Chats)
        setup.dayVisited += SetupPage.Chats
        setup.hasStartedDay = true
        setup.begin(on = "MACKEY_TWO")
        assertTrue(store.record.isOpen)
        assertTrue(setup.isShowing)
        assertEquals(DayStage.Intro, setup.dayStage)
        assertTrue(setup.dayVisited.isEmpty())
        assertFalse(setup.hasStartedDay)
        assertFalse(store.record.hasCompletedFlow)
        assertTrue(store.record.hasNoPendant)
        assertNull(setup.resumePage)
        assertTrue(setup.laterSetupPages.isEmpty())
        assertEquals("MACKEY_TWO", store.record.computer)

        // Deferring marks isShowing false without closing the record.
        setup.isPutOff = true
        assertFalse(setup.isShowing)
        assertTrue(store.record.isOpen)
        setup.reopen() // already open, no-op
        setup.close()
        assertFalse(setup.isShowing)
        setup.reopen()
        assertTrue(setup.isShowing)
        assertEquals(DayStage.Intro, setup.dayStage)
    }

    @Test fun originVsMacLinkFormatDifferenceDoesNotReset() {
        val record = SetupRecord(isBegun = true, isOpen = false, hasCompletedFlow = true, computer = "https://home.example")
        val next = record.begun(on = "MACKEY_WITHOUT_SCHEME")
        assertFalse(next.isOpen)
        assertTrue(next.hasCompletedFlow)
    }

    @Test fun pairingStoreWipesSetupWalkCursorAtomicallyOnUnpairAndRepair() {
        val prefs = FakePreferences()
        val setupStore = SetupStore(prefs)
        val pairing = PairingStore(prefs, FlipSeal(), left = {})
        pairing.save(creds("pair-1"))
        setupStore.cursor = SetupWalkCursor(page = SetupPage.Chats.id, laterPages = listOf(SetupPage.Backup.id))
        assertEquals(SetupPage.Chats.id, setupStore.cursor.page)

        // Re-pair wipes cursor atomically.
        pairing.save(creds("pair-2", "https://other.example"))
        assertNull(setupStore.cursor.page)
        assertTrue(setupStore.cursor.laterPages.isEmpty())

        // Unpair wipes cursor atomically.
        setupStore.cursor = SetupWalkCursor(page = SetupPage.Past.id, laterPages = listOf(SetupPage.Awake.id))
        pairing.forget(Half.Life)
        assertNull(setupStore.cursor.page)
        assertTrue(setupStore.cursor.laterPages.isEmpty())
    }

    @Test fun decodesComputerSignInFixtureAndHowFarBackIntegration() {
        val fixture = File("../../../fixtures/wire/life/computer-sign-in.json").readText()
        val offer = LifeAPI.json.decodeFromString<ComputerSignInOffer>(fixture)
        assertEquals(listOf(ComputerSignInOffer.Account("codex", "Codex")), offer.accounts)
        assertEquals("ana@example.test", offer.googleAddress)

        val integrationJson = """
            {
              "id": "ai",
              "name": "AI",
              "group": "ai",
              "state": "working",
              "canAddFromPhone": true,
              "howFarBack": {
                "picked": "2026-09-01",
                "choices": [
                  {"from": "2026-11-25", "label": "The last month", "hours": 0.5},
                  {"from": "2026-09-01", "label": "The last 3 months", "hours": 4.0, "pick": true, "usd": 1.2}
                ]
              }
            }
        """.trimIndent()
        val decoded = LifeAPI.json.decodeFromString<Integration>(integrationJson)
        assertEquals(true, decoded.canAddFromPhone)
        assertEquals("2026-09-01", decoded.howFarBack?.picked)
        assertEquals(2, decoded.howFarBack?.choices?.size)
        assertEquals(true, decoded.howFarBack?.choices?.get(1)?.pick)
        assertEquals(1.2, decoded.howFarBack?.choices?.get(1)?.usd ?: -1.0, 0.0001)
        assertNull(decoded.appearance)

        val solidJson = """
            {"id":"source:obsidian","name":"Obsidian","group":"sources","state":"working","appearance":{"accent":"#7c3aed","symbol":"note.text"}}
        """.trimIndent()
        val solid = LifeAPI.json.decodeFromString<Integration>(solidJson)
        assertEquals(
            IntegrationAppearance(accent = IntegrationAppearance.Accent.Solid("#7c3aed"), symbol = "note.text"),
            solid.appearance,
        )

        val pairJson = """
            {"id":"source:obsidian","name":"Obsidian","group":"sources","state":"working","appearance":{"accent":{"light":"#112233","dark":"#aabbcc"},"symbol":"sparkles"}}
        """.trimIndent()
        val pair = LifeAPI.json.decodeFromString<Integration>(pairJson)
        assertEquals(
            IntegrationAppearance(
                accent = IntegrationAppearance.Accent.Pair(light = "#112233", dark = "#aabbcc"),
                symbol = "sparkles",
            ),
            pair.appearance,
        )
    }
}
