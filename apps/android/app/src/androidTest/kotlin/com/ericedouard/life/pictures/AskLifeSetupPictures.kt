package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import java.util.concurrent.atomic.AtomicReference
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Test

/** Ask Life with no AI set up, paused, or with no account: what an empty chat and a refused ask say, and where each leads. */
class AskLifeSetupPictures : Pictures() {
    private val askLife = AtomicReference(NEEDED)

    @Test fun emptyNeedsSetup() = picture(
        "ask-life-empty-needs-setup", "Life", "No AI was ever set up.", Light, Dark, LargeText, life = { life(NEEDED) },
    ) { see("Set up AI on your computer") }

    @Test fun emptyPaused() = picture(
        "ask-life-empty-paused", "Life", "He paused Ask Life: no setup is offered.", life = { life(PAUSED) },
    ) {
        see("Settings › Automation")
        seeNo("Set up AI on your computer")
    }

    @Test fun refusedSetUpSince() = picture(
        "ask-life-refused-set-up-since", "Life", "Set up since: it says so in place of why, and the same ask waits for his Try again.", Light, LargeText,
        life = { life(NEEDED, "error" to REFUSED, "failureAction" to "set_up_ai") },
    ) {
        see(REFUSED)
        val step = topOf("Set up AI on your computer")
        askLife.set(READY)
        tapIcon("Settings")
        see("Settings")
        // The chat reads again only once it has left the screen.
        waitUntilUnsaid("Set up AI on your computer")
        back()
        see("Try again")
        see("AI is set up now. You can ask again.")
        seeNo(REFUSED)
        check(topOf("Try again") == step) { "the button moved" }
        see(WORDS)
    }

    @Test fun refusedPausedSince() = picture(
        "ask-life-refused-paused-since", "Life", "Set up, then paused: the pause in place of both, and Automation.", Light, LargeText,
        life = { life(NEEDED, "error" to REFUSED, "failureAction" to "set_up_ai") },
    ) {
        see(REFUSED)
        val step = topOf("Set up AI on your computer")
        for ((now, before, after) in listOf(
            Triple(READY, "Set up AI on your computer", "Try again"), Triple(PAUSED, "Try again", "Settings › Automation"),
        )) {
            askLife.set(now)
            tapIcon("Settings")
            see("Settings")
            // The chat reads again only once it has left the screen.
            waitUntilUnsaid(before)
            back()
            see(after)
            check(topOf(after) == step) { "the button moved" }
        }
        see("Automatic work is off, so Life can’t answer.")
        seeNo("AI is set up now. You can ask again.")
        seeNo(REFUSED)
        seeNo("Try again")
        see(WORDS)
    }

    @Test fun refusedNoAccount() = picture(
        "ask-life-refused-no-account", "Life", "On, with no account chosen: AI usage.", Light, LargeText,
        life = { life(NO_ACCOUNT, "error" to "Choose an AI account for Ask Life.", "failureAction" to "open_agents_settings") },
    ) {
        see("Settings › AI usage")
        seeNo("Try again")
    }

    private fun life(now: String, vararg failed: Pair<String, String>): MadeUpLife {
        askLife.set(now)
        val turns = if (failed.isEmpty()) emptyList() else listOf(
            JsonObject(MadeUpDay.turn(3, "09:23", WORDS, answer = null) + failed.associate { (key, value) -> key to JsonPrimitive(value) }),
        )
        return MadeUpLife(
            mapOf("read_life_conversation" to MadeUpDay.thread(turns)),
            onTool = { tool, _ -> if (tool == "read_settings") settings() to false else null },
        )
    }

    private fun settings(): String {
        val read = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val overview = Json.parseToJsonElement("""{"memory":{"provider":"Claude"},"askLife":${askLife.get()},"agents":{"effective":"Claude"}}""")
        val step = Json.parseToJsonElement("""{"id":"agents","label":"AI accounts","section":"agents","canOpen":true,"status":"done"}""")
        val steps = read.getValue("macSteps").jsonArray.filter { it.jsonObject["id"] != JsonPrimitive("agents") } + step
        return JsonObject(read + mapOf("aiOverview" to overview, "macSteps" to JsonArray(steps))).toString()
    }

    private companion object {
        const val REFUSED = "Set up AI to ask Life questions."
        const val WORDS = "What is left for the party?"
        const val NEEDED = """{"effective":"Off","setup":"needed"}"""
        const val PAUSED = """{"effective":"Off","setup":"paused"}"""
        const val NO_ACCOUNT = """{"effective":"No account","hasNoAccount":true}"""
        const val READY = """{"effective":"Claude","instanceId":"claude"}"""
    }
}
