package com.ericedouard.life.settings

import com.ericedouard.life.settings.hub.SETTINGS_HOME_PREFERENCES_CARD

import com.ericedouard.life.settings.ai.OneAIPick
import com.ericedouard.life.settings.ai.countCustomAgentScopes
import com.ericedouard.life.settings.ai.differentAiSummary
import com.ericedouard.life.settings.ai.hasOpenRouterAccount

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.settings.ai.AiAccountAct
import com.ericedouard.life.settings.ai.AiAccountActs
import com.ericedouard.life.settings.ai.changeAiAccount
import com.ericedouard.life.settings.phone.shouldShowPendantLightOff
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure JVM tests for Amendment Order A-S3a (#5465, #5469, #5477, #5486):
 * OneAIPick account/model switching, real model & effort formatting (no Fast/Normal/Deep),
 * AiAccountAct.TurnOn wire payload & unsure wording, pendant light off visibility (isDeveloper || isOff),
 * Developer mode moved to Preferences, and Settings Home Preferences card.
 */
class OneAiAndPreferencesTest {
    private val life = FakeLife()
    private val store = FakeLife.Memory(life.pair())
    private val client = MCPClient(store)
    private val api = { store.held?.let { LifeAPI(client, it.pairingId) } }

    @After fun stop() = life.close()

    private fun agentChoice(
        account: String,
        instanceId: String,
        model: String,
        modelId: String,
        effort: String? = null,
    ): Setting.Choice {
        val value = JsonObject(
            buildMap {
                put("instanceId", JsonPrimitive(instanceId))
                put("model", JsonPrimitive(modelId))
                if (effort != null) put("effort", JsonPrimitive(effort))
            },
        )
        return Setting.Choice(
            value = value,
            label = "$account, $model",
            agent = Setting.AgentOption(
                account = account,
                instanceId = instanceId,
                model = model,
                modelId = modelId,
                effort = effort,
            ),
        )
    }

    private val choices = listOf(
        agentChoice("Claude", "claude", "Opus 4", "claude-opus-4", "medium"),
        agentChoice("Claude", "claude", "Opus 4", "claude-opus-4", "high"),
        agentChoice("Claude", "claude", "Sonnet 4", "claude-sonnet-4", "medium"),
        agentChoice("Codex", "codex", "GPT-5", "gpt-5", "low"),
        agentChoice("Codex", "codex", "GPT-5", "gpt-5", "high"),
        agentChoice("Codex", "codex", "GPT-5 Mini", "gpt-5-mini", "medium"),
    )

    // --- 1. OneAIPick account switch & model switch ---

    @Test fun oneAiPickMovesAccountsKeepingEffortOrUsingAccountDefault() {
        val current = choices[1].value // claude-opus-4, high
        val pick = OneAIPick(choices, current, JsonNull, running = null)
        assertEquals("claude", pick.instanceId)

        // Switching to Codex keeps "high" effort on Codex's first model.
        val toCodex = pick.valueForAccount("codex")
        assertEquals(choices[4].value, toCodex)

        // Account default overrides first-model fallback.
        val defaults = Json.parseToJsonElement("""{"codex":{"model":"gpt-5-mini","effort":"medium"}}""")
        val withDefault = OneAIPick(choices, current, defaults, running = null)
        assertEquals(
            Json.parseToJsonElement("""{"instanceId":"codex","model":"gpt-5-mini","effort":"medium"}"""),
            withDefault.valueForAccount("codex"),
        )

        // Unknown account falls back to bare instanceId selection.
        assertEquals(AISelection.account("unknown-acct"), pick.valueForAccount("unknown-acct"))

        // Fallback to `running` when stored value lacks instanceId.
        val fallback = OneAIPick(choices, JsonNull, JsonNull, running = "codex")
        assertEquals("codex", fallback.instanceId)
    }

    @Test fun oneAiPickModelSwitchAndRealEffortFormattingExcludePresets() {
        val current = choices[1].value // claude-opus-4, high
        val pick = OneAIPick(choices, current, JsonNull, running = null)

        // Sonnet 4 only has "medium" (no "high"), so it falls back to "medium".
        assertEquals(choices[2].value, pick.valueForModel("claude-sonnet-4"))

        // Real model + effort words (never Fast / Normal / Deep).
        val fullWords = AISelection.of(current)!!.words(choices, withAccount = true)
        val modelWords = AISelection.of(current)!!.words(choices, withAccount = false)
        assertEquals("Claude, Opus 4, high effort", fullWords)
        assertEquals("Opus 4, high effort", modelWords)
        for (banned in listOf("Fast", "Normal", "Deep")) {
            assertFalse("unexpected preset word '$banned' in '$fullWords'", fullWords.contains(banned))
            assertFalse("unexpected preset word '$banned' in '$modelWords'", modelWords.contains(banned))
        }
    }

    // --- 2. OpenRouter detection & scope summary ---

    @Test fun openRouterDetectionAndDifferentAiSummary() {
        assertFalse(hasOpenRouterAccount(choices))
        val withPi = choices + agentChoice("OpenRouter", "pi", "Sonnet", "anthropic/claude-sonnet", "medium")
        assertTrue(hasOpenRouterAccount(withPi))

        assertEquals("None", differentAiSummary(null, 0))
        assertEquals("1 project", differentAiSummary(null, 1))
        assertEquals("3 projects", differentAiSummary(null, 3))
        assertEquals("Ask Life: Opus 4, high effort, 2 projects", differentAiSummary("Opus 4, high effort", 2))

        val scopes = Json.parseToJsonElement(
            """{"project:a":{"selection":{"instanceId":"codex"}},"project:b":{"allowed":["claude"]},"area:work":{"instanceId":"claude"}}""",
        )
        assertEquals(2, countCustomAgentScopes(scopes))
        assertEquals(0, countCustomAgentScopes(JsonNull))
    }

    // --- 3. AiAccountAct.TurnOn wire payload & unsure wording ---

    @Test fun turnOnOpenRouterWirePayloadAndUnsureWording() = runBlocking {
        assertEquals("turn_on", AiAccountAct.TurnOn.wire)
        assertEquals("pi", AiAccountAct.OPEN_ROUTER)
        assertEquals(
            "OpenRouter may be on now. Check this account before trying again.",
            AiAccountAct.TurnOn.unsure,
        )

        life.answer = { tool ->
            assertEquals("change_ai_account", tool)
            """{"result":"done"}"""
        }
        val changed = api()!!.changeAiAccount(AiAccountAct.OPEN_ROUTER, AiAccountAct.TurnOn)
        assertTrue(changed.isDone)
        val seenBody = Json.parseToJsonElement(life.bodies.last()).jsonObject["params"]!!.jsonObject["arguments"]!!.jsonObject
        assertEquals("turn_on", seenBody["act"]!!.jsonPrimitive.content)
        assertEquals("pi", seenBody["instanceId"]!!.jsonPrimitive.content)
        assertTrue(seenBody["confirmed"]!!.jsonPrimitive.boolean)
        assertNull(seenBody["savedCount"])
        assertNull(seenBody["creditId"])

        // Unsure answer preserves the exact note, blocks duplicate attempts, clears after a fresh read, and respects pairing isolation.
        var changeCalls = 0
        var clock = java.time.Instant.parse("2026-12-25T00:00:00Z")
        life.answer = { tool ->
            if (tool == "change_ai_account") {
                changeCalls++
                """{"result":"unsure"}"""
            } else {
                """{"sections":[],"settings":[]}"""
            }
        }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val settingsModel = SettingsModel(api, scope)
            val acts = AiAccountActs(api, settingsModel, scope, now = { clock })
            val pairedId = store.held!!.pairingId

            // Mismatched pairing sends nothing.
            acts.turnOnOpenRouter("stale-pairing")
            assertEquals(0, changeCalls)

            acts.turnOnOpenRouter(pairedId)
            withTimeout(2_000) { while (acts.busy != null) delay(5) }
            assertEquals(1, changeCalls)
            assertNotNull(acts.unsure(AiAccountAct.OPEN_ROUTER))
            assertEquals(AiAccountAct.TurnOn.unsure, acts.unsure(AiAccountAct.OPEN_ROUTER))

            // Second attempt before a fresh read after `unsure.at` is blocked.
            acts.turnOnOpenRouter(pairedId, checkedAt = clock)
            withTimeout(2_000) { while (acts.busy != null) delay(5) }
            assertEquals(1, changeCalls)

            // Fresh read after `unsure.at` clears the block and allows retry.
            val afterRefresh = clock.plusSeconds(5)
            assertNull(acts.unsure(AiAccountAct.OPEN_ROUTER, checkedAt = afterRefresh))
            acts.turnOnOpenRouter(pairedId, checkedAt = afterRefresh)
            withTimeout(2_000) { while (acts.busy != null) delay(5) }
            assertEquals(2, changeCalls)

            // Re-pairing clears `unsure` from the old pairing.
            val other = life.pair()
            store.held = other
            assertNull(acts.unsure(AiAccountAct.OPEN_ROUTER))
        } finally {
            scope.cancel()
        }
    }

    // --- 4. Pendant light Off visibility (#5486) ---

    @Test fun pendantLightOffShowsOnlyWhenDeveloperOrAlreadyOff() {
        assertFalse(shouldShowPendantLightOff(isDeveloper = false, isOff = false))
        assertTrue(shouldShowPendantLightOff(isDeveloper = true, isOff = false))
        assertTrue(shouldShowPendantLightOff(isDeveloper = false, isOff = true))
        assertTrue(shouldShowPendantLightOff(isDeveloper = true, isOff = true))
    }

    // --- 5. Settings Home Preferences card & Developer mode moved out of DeveloperRows ---

    @Test fun settingsHomeIncludesPreferencesCardAndDeveloperModeMovedToPreferences() {
        assertEquals("Preferences", SETTINGS_HOME_PREFERENCES_CARD.title)
        assertEquals("Personality and replies", SETTINGS_HOME_PREFERENCES_CARD.subtitle)
        assertEquals(SettingsPath.Preferences, SETTINGS_HOME_PREFERENCES_CARD.path)
        assertTrue(SETTINGS_HOME_PREFERENCES_CARD.path.isBuilt)
        assertTrue(SettingsPath.AiScopes.isBuilt)

        val settingsPagesSrc = File("src/main/kotlin/com/ericedouard/life/settings/hub/SettingsPages.kt").readText()
        val preferencesPagesSrc = File("src/main/kotlin/com/ericedouard/life/settings/hub/PreferencesPages.kt").readText()
        assertTrue(preferencesPagesSrc.contains("SwitchRow(\"Developer mode\""))
        assertFalse(settingsPagesSrc.contains("SwitchRow(\"Developer mode\""))
        assertFalse(settingsPagesSrc.contains("SwitchRow(\"Show Developer\""))

        val oneAiSrc = File("src/main/kotlin/com/ericedouard/life/settings/ai/OneAIPick.kt").readText()
        for (banned in listOf("\"Fast\"", "\"Normal\"", "\"Deep\"")) {
            assertFalse("OneAIPick must not contain $banned preset (#5477)", oneAiSrc.contains(banned))
        }
    }
}
