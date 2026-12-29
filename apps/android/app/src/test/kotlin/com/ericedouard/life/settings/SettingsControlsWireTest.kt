package com.ericedouard.life.settings

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.settings.networks.HistoryEstimate
import com.ericedouard.life.settings.networks.NetworkRemoveReply
import com.ericedouard.life.settings.phone.speechSizeLabel
import com.ericedouard.life.settings.privacy.historyRangeWords
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SettingsControlsWireTest {
    @Test fun historyEstimateFormatsSmallAndLargeWithoutZero() {
        val tiny = HistoryEstimate(
            from = "2026-10-01", hours = 0.2, tokens = 1200, usd = 0.002,
            engine = "openrouter", engineLabel = "OpenRouter", isBilled = true,
        )
        assertEquals("Takes under" to "1 hour", tiny.durationDisplay())
        assertEquals(Triple("Costs about", "< $0.01", "On OpenRouter"), tiny.costDisplay())

        val medium = HistoryEstimate(
            from = "2025-12-29", hours = 3.2, tokens = 6_400_000, usd = 4.2,
            engine = "openrouter", engineLabel = "OpenRouter", isBilled = true,
        )
        assertEquals("Takes about" to "3 hours", medium.durationDisplay())
        assertEquals(Triple("Costs about", "$4.20", "On OpenRouter"), medium.costDisplay())

        val sub = HistoryEstimate(
            from = "2025-12-29", hours = 14.4, tokens = 28_800_000, usd = null,
            engine = "claude", engineLabel = "Claude", isBilled = false,
        )
        assertEquals("Takes about" to "14 hours", sub.durationDisplay())
        assertEquals(Triple("Costs", "No extra", "In your Claude plan"), sub.costDisplay())

        assertEquals("1 month back", historyRangeWords(1))
        assertEquals("6 months back", historyRangeWords(6))
        assertEquals("1 year back", historyRangeWords(12))
        assertEquals("2 years back", historyRangeWords(24))
    }

    @Test fun speechModelsAndNetworkRemoveDecode() {
        val view = SettingsView.of(
            LifeAPI.json.parseToJsonElement(
                """{"sections":[],"settings":[],"speechModels":{"state":"needs_consent","mode":"full","downloadBytes":1783311295,"requiredFreeGb":6}}""",
            ).jsonObject,
        )
        assertEquals("needs_consent", view.speechModels?.state)
        assertEquals("full", view.speechModels?.mode)
        assertEquals(6, view.speechModels?.requiredFreeGb)
        assertEquals("1.2 of 1.8 GB", speechSizeLabel("Downloading speech models… 1.2 of 1.8 GB (67%)"))

        val reply = LifeAPI.json.decodeFromString<NetworkRemoveReply>(
            """{"network":"whatsapp","label":"WhatsApp","removed":true,"logoutWarning":"timeout"}""",
        )
        assertTrue(reply.removed)
        assertEquals("timeout", reply.logoutWarning)
    }
}
