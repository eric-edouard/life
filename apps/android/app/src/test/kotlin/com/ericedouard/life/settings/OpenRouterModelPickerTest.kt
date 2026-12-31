package com.ericedouard.life.settings

import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.connector.FakeLife.Companion.answer
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.settings.ai.AiCatalog
import com.ericedouard.life.settings.ai.AiOverview
import com.ericedouard.life.settings.ai.acceptsRetentionFor
import com.ericedouard.life.settings.ai.agentOpenRouterOptions
import com.ericedouard.life.settings.ai.currentModelSummary
import com.ericedouard.life.settings.ai.defaultHeading
import com.ericedouard.life.settings.ai.detailPriceLine
import com.ericedouard.life.settings.ai.memoryChoices
import com.ericedouard.life.settings.ai.orderNoRetentionFirst
import com.ericedouard.life.settings.ai.priceLine
import com.ericedouard.life.settings.ai.retentionCopy
import com.ericedouard.life.settings.ai.retentionPictureSpoken
import com.ericedouard.life.settings.ai.rowMark
import com.ericedouard.life.settings.ai.suggestedAlternative
import com.ericedouard.life.settings.privacy.DataRecipient
import java.util.Collections
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.ConnectionPool
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OpenRouterModelPickerTest {
    private fun model(
        id: String,
        name: String,
        maker: String,
        tier: String = "strong",
        priceMultiple: Double? = 100.0,
        retention: OpenRouterRetention = OpenRouterRetention.Nothing,
        isRecommended: Boolean = false,
    ) = OpenRouterCatalogModel(
        contextLength = 128000,
        hostCount = 2,
        hosts = listOf("Host A", "Host B"),
        id = id,
        inputPerM = 1.0,
        isRecommended = isRecommended,
        maker = maker,
        name = name,
        outputPerM = 5.0,
        priceMultiple = priceMultiple,
        tier = tier,
        retention = retention,
    )

    @Test fun decodesRetentionPausesAndMissingFieldsSafely() {
        val view = settingsOf(
            """
            {
              "sections": [],
              "settings": [
                {
                  "key": "agentService.defaultSelection",
                  "label": "AI models",
                  "section": "ai",
                  "control": {"kind": "pills"},
                  "default": null,
                  "value": {"instanceId": "pi", "model": "pi/opus"},
                  "isChanged": true,
                  "choices": [
                    {
                      "label": "OpenRouter, Opus",
                      "value": {"instanceId": "pi", "model": "pi/opus"},
                      "agent": {
                        "account": "OpenRouter",
                        "instanceId": "pi",
                        "model": "Claude Opus 5.6",
                        "modelId": "pi/opus",
                        "openRouterModel": "anthropic/claude-opus-5-6",
                        "retention": "noPromise",
                        "isAccepted": true
                      }
                    },
                    {
                      "label": "OpenRouter, Legacy",
                      "value": {"instanceId": "pi", "model": "pi/legacy"},
                      "agent": {
                        "account": "OpenRouter",
                        "instanceId": "pi",
                        "model": "Legacy",
                        "modelId": "pi/legacy"
                      }
                    }
                  ]
                }
              ],
              "openRouterModels": [
                {"id":"deepseek/flash","name":"DeepSeek V4.1 Flash","maker":"DeepSeek","tier":"tested","isRecommended":true,"contextLength":128000,"hostCount":2,"inputPerM":0.1,"outputPerM":0.2,"retention":"nothing","isAccepted":false},
                {"id":"google/neon","name":"Gemini 4 Neon","maker":"Google","tier":"strong","contextLength":128000,"hostCount":1,"inputPerM":2.0,"outputPerM":8.0,"retention":"flagged"},
                {"id":"anthropic/opus","name":"Claude Opus 5.6","maker":"Anthropic","tier":"strong","contextLength":200000,"hostCount":1,"inputPerM":5.0,"outputPerM":25.0,"retention":"noPromise","isAccepted":true},
                {"id":"future/model","name":"Future","maker":"Future","tier":"good","contextLength":64000,"hostCount":0,"inputPerM":1.0,"outputPerM":2.0,"retention":"someFutureValue"},
                {"id":"older/server","name":"Older","maker":"Older","tier":"good","contextLength":64000,"hostCount":0,"inputPerM":1.0,"outputPerM":2.0}
              ],
              "openRouterPauses": [
                {"use":"memory","model":"anthropic/opus","name":"Claude Opus 5.6","reason":"retention"},
                {"use":"agents","model":"google/neon","name":"Gemini 4 Neon","reason":"unchecked"}
              ]
            }
            """,
        )

        assertEquals(
            listOf(
                OpenRouterRetention.Nothing,
                OpenRouterRetention.Flagged,
                OpenRouterRetention.NoPromise,
                OpenRouterRetention.Unknown,
                OpenRouterRetention.Unknown,
            ),
            view.openRouterModels.map { it.retention },
        )
        assertEquals(listOf(false, false, true, false, false), view.openRouterModels.map { it.isAccepted })

        val memoryPause = view.openRouterPause("memory")!!
        assertEquals("anthropic/opus", memoryPause.model)
        assertTrue(memoryPause.isRetention)
        assertFalse(memoryPause.isUnchecked)

        val agentsPause = view.openRouterPause("agents")!!
        assertEquals("google/neon", agentsPause.model)
        assertTrue(agentsPause.isUnchecked)
        assertFalse(agentsPause.isRetention)

        val agentChoices = view.setting("agentService.defaultSelection")!!.choices!!
        assertEquals("anthropic/claude-opus-5-6", agentChoices[0].agent!!.openRouterModel)
        assertEquals(OpenRouterRetention.NoPromise, agentChoices[0].agent!!.retention)
        assertTrue(agentChoices[0].agent!!.isAccepted)
        assertNull(agentChoices[1].agent!!.openRouterModel)
        assertEquals(OpenRouterRetention.Unknown, agentChoices[1].agent!!.retention)
        assertFalse(agentChoices[1].agent!!.isAccepted)
    }

    @Test fun noRetentionModelsComeFirstAndSuggestedAlternativePicksSameMakerThenNearestPrice() {
        val flash = model("deepseek/flash", "DeepSeek V4.1 Flash", "DeepSeek", tier = "tested", priceMultiple = 1.0, retention = OpenRouterRetention.Nothing, isRecommended = true)
        val sonnet = model("anthropic/sonnet", "Claude Sonnet 5.6", "Anthropic", tier = "strong", priceMultiple = 100.0, retention = OpenRouterRetention.Nothing)
        val glm = model("z-ai/glm", "GLM 5.4", "Z.ai", tier = "strong", priceMultiple = 54.0, retention = OpenRouterRetention.Nothing)
        val opus = model("anthropic/opus", "Claude Opus 5.6", "Anthropic", tier = "strong", priceMultiple = 200.0, retention = OpenRouterRetention.NoPromise)
        val neon = model("google/neon", "Gemini 4 Neon", "Google", tier = "strong", priceMultiple = 150.0, retention = OpenRouterRetention.Flagged)
        val qwen = model("qwen/max", "Qwen4 Max", "Qwen", tier = "strong", priceMultiple = 53.0, retention = OpenRouterRetention.NoPromise)
        val mystery = model("other/mystery", "Mystery", "Other", tier = "strong", priceMultiple = 60.0, retention = OpenRouterRetention.Unknown)
        val lightMarked = model("other/light", "Light Marked", "Other", tier = "light", priceMultiple = 2.0, retention = OpenRouterRetention.Flagged)

        val all = listOf(opus, neon, sonnet, qwen, glm, mystery, flash, lightMarked)

        // Ordering: nothing models come first, preserving relative order.
        val ordered = orderNoRetentionFirst(listOf(opus, sonnet, neon, glm, mystery))
        assertEquals(listOf("anthropic/sonnet", "z-ai/glm", "anthropic/opus", "google/neon", "other/mystery"), ordered.map { it.id })

        // Opus -> same maker (Anthropic) Sonnet
        assertEquals("anthropic/sonnet", suggestedAlternative(opus, all)?.id)
        // Neon (Google, 150x) -> no Google nothing model, nearest price in strong tier is Sonnet (100x vs GLM 54x)
        assertEquals("anthropic/sonnet", suggestedAlternative(neon, all)?.id)
        // Qwen (53x) -> nearest price in strong tier is GLM (54x)
        assertEquals("z-ai/glm", suggestedAlternative(qwen, all)?.id)
        // Unmarked and unknown models get no alternative
        assertNull(suggestedAlternative(sonnet, all))
        assertNull(suggestedAlternative(mystery, all))
        // No same-tier nothing model -> null
        assertNull(suggestedAlternative(lightMarked, all))
    }

    @Test fun agentOptionsNeverInventSlugsAndMissingSavedModelNeverShowsFlash() {
        val flash = model("deepseek/flash", "DeepSeek V4.1 Flash", "DeepSeek", tier = "tested", isRecommended = true, retention = OpenRouterRetention.Nothing)
        val opus = model("anthropic/opus", "Claude Opus 5.6", "Anthropic", tier = "strong", retention = OpenRouterRetention.NoPromise)
        val catalog = listOf(flash, opus)

        val piChoices = listOf(
            Setting.AgentOption("OpenRouter", "pi", "Claude Opus 5.6", "custom-pi-slug/opus", openRouterModel = "anthropic/opus", retention = OpenRouterRetention.NoPromise),
        )
        val options = agentOpenRouterOptions(piChoices, catalog)
        // Only models in piChoices are offered (Flash is NOT offered if Pi didn't list it).
        assertEquals(listOf("custom-pi-slug/opus"), options.map { it.modelId })
        assertEquals("anthropic/opus", options.single().catalog.id)
        assertEquals(OpenRouterRetention.NoPromise, options.single().catalog.retention)

        // Missing saved model keeps its own name with "Couldn’t check", never Flash.
        assertEquals("removed/model-x · Couldn’t check", currentModelSummary("removed/model-x", catalog, "DeepSeek V4.1 Flash"))
        assertEquals("DeepSeek V4.1 Flash", currentModelSummary(null, catalog, "DeepSeek V4.1 Flash"))
    }

    @Test fun copyTalkBackAndAcceptsRetentionFollowContract() {
        assertEquals("Not normally stored" to "Prompts and replies aren’t normally stored after processing. Content flagged as possible child sexual abuse material may be kept for review, reporting or legal obligations.", retentionCopy(OpenRouterRetention.Nothing))
        assertEquals("May keep a copy" to "The company running it may keep any message to check for abuse.", retentionCopy(OpenRouterRetention.Flagged))
        assertEquals("May keep a copy" to "The company running it can hold on to what Life sends.", retentionCopy(OpenRouterRetention.NoPromise))
        assertEquals("Couldn’t check", retentionCopy(OpenRouterRetention.Unknown).first)

        assertNotNull(retentionPictureSpoken(OpenRouterRetention.Nothing))
        assertNotNull(retentionPictureSpoken(OpenRouterRetention.Flagged))
        assertNotNull(retentionPictureSpoken(OpenRouterRetention.NoPromise))
        assertNull("unknown shows no picture claim", retentionPictureSpoken(OpenRouterRetention.Unknown))

        assertNull(rowMark(OpenRouterRetention.Nothing))
        assertEquals("May keep a copy", rowMark(OpenRouterRetention.Flagged))
        assertEquals("May keep a copy", rowMark(OpenRouterRetention.NoPromise))
        assertEquals("Couldn’t check", rowMark(OpenRouterRetention.Unknown))

        assertNull(acceptsRetentionFor(model("a/b", "A", "M", retention = OpenRouterRetention.Nothing)))
        assertNull(acceptsRetentionFor(model("a/b", "A", "M", retention = OpenRouterRetention.Unknown)))
        assertEquals("a/b", acceptsRetentionFor(model("a/b", "A", "M", retention = OpenRouterRetention.Flagged)))
        assertEquals("a/b", acceptsRetentionFor(model("a/b", "A", "M", retention = OpenRouterRetention.NoPromise)))

        val opus = model("anthropic/opus", "Claude Opus 5.6", "Anthropic", priceMultiple = 200.0)
        assertEquals("About 200× the price", priceLine(opus))
        assertEquals("About 200× DeepSeek V4.1 Flash", detailPriceLine(opus, "DeepSeek V4.1 Flash"))
    }

    @Test fun onlyVerifiedDefaultsAreRecommended() {
        assertEquals("Recommended", defaultHeading(OpenRouterRetention.Nothing))
        for (state in listOf(OpenRouterRetention.Flagged, OpenRouterRetention.NoPromise, OpenRouterRetention.Unknown)) {
            assertEquals("Default", defaultHeading(state))
        }
        for ((ratio, words) in listOf(0.9 to "Cheaper than default", 0.95 to "Same price as default", 1.05 to "Same price as default")) {
            val other = model("a/b", "A", "M", priceMultiple = ratio)
            assertEquals(words, priceLine(other))
            assertEquals(words, detailPriceLine(other))
        }
    }

    @Test fun retentionClaimsFollowChosenOpenRouterModel() {
        val setting = settingOf(
            """{"key":"engine","label":"Memory AI","section":"ai","control":{"kind":"pills"},"default":"openrouter","value":"openrouter","isChanged":false,
                "choices":[{"label":"OpenRouter","value":"openrouter"},{"label":"Claude","value":"claude"}]}""",
        )
        assertEquals("Recommended. Not normally stored. Pay as you go.", memoryChoices(setting, OpenRouterRetention.Nothing, isRecommendedModel = true).first().terms)
        assertEquals("May keep a copy. Pay as you go.", memoryChoices(setting, OpenRouterRetention.NoPromise, isRecommendedModel = false).first().terms)
        assertEquals("Couldn’t check what it keeps. Pay as you go.", memoryChoices(setting, OpenRouterRetention.Unknown, isRecommendedModel = false).first().terms)
        assertEquals("Depends on the model. Pay as you go.", memoryChoices(setting, null).first().terms)
        for (state in OpenRouterRetention.entries) {
            val terms = AiCatalog.termsOf("openrouter", state)
            assertEquals(terms, memoryChoices(setting, state, isRecommendedModel = false).first().terms)
            val prefix = if (state == OpenRouterRetention.Nothing) "Recommended. " else ""
            assertEquals(prefix + terms, memoryChoices(setting, state, isRecommendedModel = true).first().terms)
        }

        val view = settingsOf(
            """
            {
              "sections": [],
              "settings": [
                {"key":"openrouter.model","label":"Model","section":"ai","control":{"kind":"text"},"default":null,"value":"anthropic/opus","isChanged":true}
              ],
              "openRouterModels": [
                {"id":"anthropic/opus","name":"Claude Opus 5.6","maker":"Anthropic","tier":"strong","contextLength":200000,"hostCount":1,"inputPerM":5.0,"outputPerM":25.0,"retention":"noPromise"}
              ]
            }
            """,
        ).copy(
            aiOverview = AiOverview(
                AiOverview.Memory("OpenRouter", "openrouter"),
                AiOverview.User("Claude", "a"),
                AiOverview.User("Claude", "a"),
            ),
        )
        val openRouterRecipient = DataRecipient.all(view, null) { it.value }.recipients.first { it.id == "memory" }
        assertEquals("May keep a copy", DataRecipient.dataKept(openRouterRecipient, view) { it.value })
        assertEquals("Depends on the model", AiCatalog.dataKeptOf("openrouter"))
        assertEquals("Not normally stored", AiCatalog.dataKeptOf("openrouter", OpenRouterRetention.Nothing))
    }

    private val life = FakeLife()
    private val store = FakeLife.Memory()
    private val sentArguments: MutableList<String> = Collections.synchronizedList(mutableListOf())

    @After fun stop() = life.close()

    @Test fun keepUsingAcceptsTheModelAloneSoAChoiceMadeElsewhereStands() = runBlocking<Unit> {
        var heldModel: JsonElement = JsonPrimitive("anthropic/opus")
        life.mcp = { exchange, body ->
            val params = Json.parseToJsonElement(body).jsonObject["params"]!!.jsonObject
            val name = params["name"]!!.jsonPrimitive.content
            val text = if (name == "change_setting") {
                val args = params["arguments"]!!.jsonObject
                sentArguments += args.toString()
                args["changes"]!!.jsonArray.singleOrNull()?.let { heldModel = it.jsonObject["value"]!! }
                "[]"
            } else {
                """{"sections":[],"settings":[{"key":"openrouter.model","label":"Model","section":"ai","control":{"kind":"text"},"default":null,"value":$heldModel,"isChanged":true,"rules":[]}]}"""
            }
            exchange.answer(200, """{"jsonrpc":"2.0","id":1,"result":{"isError":false,"content":[{"type":"text","text":${Json.encodeToString(text)}}]}}""")
        }

        store.held = life.pair()
        val http = LifeOAuth.defaultHttp.newBuilder().connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build()
        val client = MCPClient(store, http = { http })
        val model = SettingsModel({ store.held?.let { LifeAPI(client, it.pairingId) } }, this)
        assertNotNull(model.refresh())

        // Another device switches model while the pause card still shows Opus.
        val setting = model.view!!.setting("openrouter.model")!!
        heldModel = JsonPrimitive("example/other")
        SettingSwitch(model, this, "openrouter.model").keepUsing("anthropic/opus", "Opus", 1)
        coroutineContext.job.children.forEach { it.join() }
        assertEquals(JsonPrimitive("example/other"), model.view!!.setting("openrouter.model")!!.value)

        assertEquals(1, sentArguments.size)
        val firstArgs = Json.parseToJsonElement(sentArguments.single()).jsonObject
        assertEquals("anthropic/opus", firstArgs["acceptsRetention"]?.jsonPrimitive?.content)
        assertEquals(0, firstArgs["changes"]!!.jsonArray.size)

        // "Use <model>" sends the choice and its acceptance together.
        model.change(setting, JsonPrimitive("anthropic/opus"), isConfirmed = true, acceptsRetention = "anthropic/opus")
        coroutineContext.job.children.forEach { it.join() }
        val useArgs = Json.parseToJsonElement(sentArguments.last()).jsonObject
        assertEquals("anthropic/opus", useArgs["acceptsRetention"]?.jsonPrimitive?.content)
        assertEquals("openrouter.model", useArgs["changes"]!!.jsonArray.single().jsonObject["key"]!!.jsonPrimitive.content)

        // Switching to a zero-retention model sends no acceptsRetention.
        model.change(model.view!!.setting("openrouter.model")!!, JsonPrimitive("deepseek/flash"), isConfirmed = false, acceptsRetention = null)
        coroutineContext.job.children.forEach { it.join() }

        assertEquals(3, sentArguments.size)
        val secondArgs = Json.parseToJsonElement(sentArguments.last()).jsonObject
        assertNull(secondArgs["acceptsRetention"])
    }
}
