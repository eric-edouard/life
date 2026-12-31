package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.ReducedMotion
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Test

/** OpenRouter model picker, retention picture, pause banner and unknown state. */
class OpenRouterPickerPictures : Pictures() {
    @Test fun list() = at(
        "openrouter-list",
        "OpenRouter model picker",
        "What you send isn’t normally stored. Some models are marked “May keep a copy”. Zero-retention first in each group, copy mark on retaining models.",
        "engine",
        Light,
        Dark,
        life = { withOpenRouter() },
    ) {
        scrollTo("Model")
        tap("Model")
        see("What you send isn’t normally stored. Some models are marked “May keep a copy”.")
        see("May keep a copy")
    }

    @Test fun uncheckedDefault() = at(
        "openrouter-default",
        "Default model with unknown retention",
        "The default keeps its price label and shows the warning without an endorsement.",
        "engine",
        Light,
        LargeText,
        life = { withOpenRouter(defaultRetention = "unknown") },
    ) {
        scrollTo("Model")
        tap("Model")
        see("Default")
        see("Best value")
        see("Couldn’t check")
        seeNo("Recommended")
    }

    @Test fun unmarked() = at(
        "openrouter-unmarked",
        "OpenRouter model page (reports no routine storage)",
        "Faded after-answer picture, Not normally stored, price, For memory and agents, primary Use button.",
        "engine",
        Light,
        Dark,
        life = { withOpenRouter() },
    ) {
        scrollTo("Model")
        tap("Model")
        tap("Claude Sonnet 5.6")
        see("Not normally stored")
        see("Prompts and replies aren’t normally stored after processing. Content flagged as possible child sexual abuse material may be kept for review, reporting or legal obligations.")
        see("Used for")
        see("Memory and agents")
        seeSpoken("While it works, your words are there. After it answers, they aren’t normally stored.")
    }

    @Test fun marked() = at(
        "openrouter-marked",
        "OpenRouter model page (may keep a copy)",
        "Solid after-answer picture, May keep a copy, reason, Also strong suggestion with no routine storage, Use button.",
        "engine",
        Light,
        Dark,
        LargeText,
        ReducedMotion,
        life = { withOpenRouter() },
    ) {
        scrollTo("Model")
        tap("Model")
        scrollTo("Claude Opus 5.6")
        tap("Claude Opus 5.6")
        see("May keep a copy")
        see("The company running it can hold on to what Life sends.")
        see("About 200× DeepSeek V4.1 Flash")
        seeSpoken("While it works, your words are there. After it answers, a copy may stay.")
    }

    @Test fun paused() = at(
        "openrouter-paused",
        "Memory AI, paused OpenRouter model",
        "Pause banner naming the model with Keep using it and Choose another.",
        "engine",
        Light,
        Dark,
        life = { withOpenRouter(paused = true) },
    ) {
        see("Claude Opus 5.6 may now keep a copy. Life stopped using it.")
        see("Keep using it")
        see("Choose another")
    }

    @Test fun unknown() = at(
        "openrouter-unknown",
        "OpenRouter model page (couldn't check)",
        "Couldn't check with no retention promise and no picture claim.",
        "engine",
        Light,
        Dark,
        life = { withOpenRouter() },
    ) {
        scrollTo("Model")
        tap("Model")
        scrollTo("Unchecked Model")
        tap("Unchecked Model")
        see("Couldn’t check")
        seeNo("While it works")
    }

    private fun withOpenRouter(paused: Boolean = false, defaultRetention: String = "nothing"): MadeUpLife {
        val base = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val modelsJson = """
            [
              {"id":"deepseek/flash","name":"DeepSeek V4.1 Flash","maker":"DeepSeek","tier":"tested","isRecommended":true,"contextLength":128000,"hostCount":2,"hosts":["Host A","Host B"],"inputPerM":0.1,"outputPerM":0.2,"priceMultiple":1.0,"retention":"$defaultRetention","isAccepted":false},
              {"id":"anthropic/sonnet","name":"Claude Sonnet 5.6","maker":"Anthropic","tier":"strong","isRecommended":false,"contextLength":200000,"hostCount":2,"hosts":["Host A","Host C"],"inputPerM":3.0,"outputPerM":15.0,"priceMultiple":100.0,"retention":"nothing","isAccepted":false},
              {"id":"z-ai/glm","name":"GLM 5.4","maker":"Z.ai","tier":"strong","isRecommended":false,"contextLength":128000,"hostCount":2,"hosts":["Host A"],"inputPerM":1.5,"outputPerM":8.0,"priceMultiple":54.0,"retention":"nothing","isAccepted":false},
              {"id":"anthropic/opus","name":"Claude Opus 5.6","maker":"Anthropic","tier":"strong","isRecommended":false,"contextLength":200000,"hostCount":1,"hosts":["Anthropic"],"inputPerM":5.0,"outputPerM":25.0,"priceMultiple":200.0,"retention":"noPromise","isAccepted":false},
              {"id":"google/neon","name":"Gemini 4 Neon","maker":"Google","tier":"strong","isRecommended":false,"contextLength":1000000,"hostCount":1,"hosts":["Google"],"inputPerM":2.5,"outputPerM":18.0,"priceMultiple":150.0,"retention":"flagged","isAccepted":false},
              {"id":"other/unchecked","name":"Unchecked Model","maker":"Other","tier":"good","isRecommended":false,"contextLength":64000,"hostCount":0,"hosts":[],"inputPerM":0.5,"outputPerM":2.0,"priceMultiple":12.0,"retention":"unknown","isAccepted":false}
            ]
        """
        val pausesJson = if (paused) {
            """[{"use":"memory","model":"anthropic/opus","name":"Claude Opus 5.6","reason":"retention"}]"""
        } else {
            "[]"
        }
        val engineRow = Json.parseToJsonElement(
            """{"key":"engine","label":"Memory AI","section":"ai","control":{"kind":"pills"},"default":"openrouter","value":"openrouter","isChanged":false,
                "choices":[{"label":"OpenRouter","value":"openrouter"},{"label":"Claude","value":"claude"}]}""",
        )
        val modelRow = Json.parseToJsonElement(
            """{"key":"openrouter.model","label":"Model","section":"ai","control":{"kind":"text"},"default":null,"value":${if (paused) "\"anthropic/opus\"" else "null"},"isChanged":$paused}""",
        )
        val updatedSettings = base.getValue("settings").jsonArray
            .filter { it.jsonObject["key"] != JsonPrimitive("engine") && it.jsonObject["key"] != JsonPrimitive("openrouter.model") } +
            listOf(engineRow, modelRow)
        val merged = JsonObject(
            base + mapOf(
                "settings" to JsonArray(updatedSettings),
                "openRouterModels" to Json.parseToJsonElement(modelsJson),
                "openRouterPauses" to Json.parseToJsonElement(pausesJson),
            ),
        )
        return MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_settings" to merged.toString(),
            ),
        )
    }
}
