package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import java.time.Instant
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Test

/** The session pill with his agents in it: closed on two rows, open on one list, few and many. */
class SessionPillPictures : Pictures() {
    @Test fun closed() = picture(
        "session-pill-closed", "Life", "The top pill while three agents work: the model, and a quiet second row.", Light, Dark, LargeText, life = { working(3) },
    ) { seeSpoken("3 agents working") }

    @Test fun one() = picture(
        "session-pill-one", "Life", "The top pill while one agent works: what it is on.", Light, Dark, life = { working(1) },
    ) { seeSpoken("Reading the third quote") }

    @Test fun open() = picture(
        "session-pill-open", "Life", "The open pill: Life with inline controls, three agents, and one finished.", Light, Dark, LargeText, Wide,
        life = { working(3, isFinished = true) },
    ) {
        tapSpoken("Claude, $MODEL")
        see("Compare broadband quotes")
        see("Gym membership")
    }

    @Test fun pluginBlock() = picture(
        "session-pill-block", "Life", "A plugin shows a timer below the work list.", Light, Dark, LargeText, Wide,
        life = { working(1, hasBlock = true) },
    ) {
        tapSpoken("Claude, $MODEL")
        see("18:24")
        see("Focus timer, second round")
    }

    @Test fun many() = picture(
        "session-pill-many", "Life", "The open pill with seven agents: they scroll, Life stays on top.", Light, Dark, life = { working(7) },
    ) {
        tapSpoken("Claude, $MODEL")
        see("Sort the holiday photos")
    }

    @Test fun fromALink() = picture(
        "session-pill-link", "Life", "The widget's link to his agents: the thread, its pill open.", life = { working(3) }, link = "life://open?screen=agent-work",
    ) { see("Compare broadband quotes") }

    private fun working(count: Int, isFinished: Boolean = false, hasBlock: Boolean = false): MadeUpLife {
        val now = Instant.now()
        val thread = JsonObject(
            Json.parseToJsonElement(MadeUpDay.thread).jsonObject + ("mainSession" to Json.parseToJsonElement(
                """{"provider":"claudeAgent","providerName":"Claude","model":"$MODEL","effort":"High","context":{"usedTokens":48000,"maxTokens":200000},"cache":{"state":"warm"}}""",
            )),
        ).toString()
        val running = AGENTS.take(count).mapIndexed { at, (title, doing, driver) ->
            """{"turn":${at + 1},"title":"$title","doing":"$doing","steps":{"done":${at % 4},"total":5},"since":"${now.minusSeconds(90L * (at + 1))}",
               "matter":${if (at == 2) null else "\"matter_aaaaaaaaaaa$at\""},"runsOn":{"driver":"$driver","label":"${if (driver == "codex") "Codex" else "Claude"}"}}"""
        }
        val finished = """{"turn":99,"title":"Find a plumber for the boiler","since":"${now.minusSeconds(900)}","matter":"matter_bbbbbbbbbbbb",
            "runsOn":{"driver":"claudeAgent","label":"Claude"},"endedAt":"${now.minusSeconds(240)}","outcome":"finished"}""".takeIf { isFinished }.orEmpty()
        val block = """{"pluginId":"timer","headline":"18:24","detail":"Focus timer, second round","accent":"ok","progress":0.5}"""
            .takeIf { hasBlock }.orEmpty()
        return MadeUpLife(
            mapOf("read_life_conversation" to thread, "read_settings" to MadeUpLife.settings(MadeUpLife.READY_AI), "read_agent_work" to """{"version":"p","running":[${running.joinToString()}],"finished":[$finished],"pillBlocks":[$block]}"""),
        )
    }

    private companion object {
        const val MODEL = "Opus 5.6"
        val AGENTS = listOf(
            Triple("Compare broadband quotes", "Reading the third quote", "claudeAgent"),
            Triple("Book a table for Saturday", "Checking times at Café Lune", "codex"),
            Triple("Sort the holiday photos", "Grouping by day", "claudeAgent"),
            Triple("Draft the lease questions", "Reading the lease", "claudeAgent"),
            Triple("Check the train strike", "Reading the timetable", "codex"),
            Triple("Find a birthday present for Nora that arrives before the weekend", "Comparing three shops", "claudeAgent"),
            Triple("Renew the parking permit", "Filling in the form", "codex"),
        )
    }
}
