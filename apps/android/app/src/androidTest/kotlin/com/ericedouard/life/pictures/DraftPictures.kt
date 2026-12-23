package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Test

/** A card's draft, drawn as it would go. */
class DraftPictures : Pictures() {
    @Test fun group() = drawn(
        "draft-group", "A group's last messages, then the two messages he would send, the first with a mention, each with its translation.", "Table is at 8", Light, Dark, LargeText, Wide,
        draft = """{"channel":"whatsapp","to":"Climbing Friday","people":4,"bubbles":["@Kit perfect, I’ll book for four","Table is at 8"],
            "mentions":[{"name":"Kit","sender":"kit"}],"translations":["Kit, parfait, je réserve pour quatre","La table est à 20 h"],
            "recent":[${message("Kit Moreau", "kit", "Dinner after the wall?", "2026-12-16T18:02")},${message("Nora Lind", "nora", "Yes! Four of us", "2026-12-16T18:10")},
            ${message("me", "me", "I can book", "2026-12-17T07:40")}]}""",
    )

    @Test fun reply() = drawn(
        "draft-reply", "A reply in his own words, over the message it answers.", "Tuesday works", Light, LargeText,
        draft = """{"channel":"imessage","to":"Kit Moreau","text":"Tuesday works. I’ll bring the drill.","onMessage":"m1",
            "quoted":{"sender":"Kit","text":"Tuesday or Wednesday for the shelves?"}}""", more = """"handEditedAt":"2026-12-17T08:00:00Z"""",
    )

    @Test fun mail() = drawn(
        "draft-mail", "A mail: the message it answers, then every field that goes and its words.", "Signed copy attached", Light, Dark, LargeText,
        draft = """{"channel":"gmail","from":"me@example.test","to":"helene@example.test","cc":"nora@example.test","subject":"Re: Lease",
            "text":"Hello Helene,\n\nSigned copy attached tomorrow morning.\n\nBest","onMessage":"m1",
            "quoted":{"sender":"Helene Aubry","subject":"Lease","text":"Can you send the signed lease back this week?"},
            "recent":[${message("Helene Aubry", "helene", "Can you send the signed lease back this week?", "2026-12-15T09:15")}]}""",
    )

    @Test fun toCopy() = drawn(
        "draft-to-copy", "Life can’t send it: why, and each message with its copy button. No Send.", "isn’t connected", Light, LargeText,
        draft = """{"channel":"line","to":"Kit Moreau","bubbles":["On my way","Ten minutes"],"sendBlocked":"LINE isn’t connected to Life."}""",
    )

    @Test fun guessed() = drawn(
        "draft-guessed", "Life only guesses who it goes to: ~ before the name, no Send, and why.", "isn’t sure who", Light,
        draft = """{"channel":"whatsapp","to":"Kit Moreau","text":"See you at eight"}""",
        more = """"confirm":[{"ref":"guess_1","cardVersion":"0000000000000000","group":"guessed person","title":"Who","question":"Who?","asker":"life","options":[],"clips":[],"likelyPeople":[],"links":[]}]""",
    )

    private fun drawn(name: String, shows: String, sees: String, vararg looks: Look, draft: String, more: String? = null) =
        picture(name, "A card", shows, *looks, life = { withDraft(draft, more) }) {
            tap(TITLE)
            scrollTo(sees)
        }

    private fun withDraft(draft: String, more: String?): MadeUpLife {
        val card = MadeUpDay.card(
            "dec_made_up_draft", "09:30", TITLE, "Send this?", "Asked for an answer today.", options = null, recommended = "send",
            draft = Json.parseToJsonElement(draft).jsonObject, more = Json.parseToJsonElement("{${more.orEmpty()}}").jsonObject,
        )
        return MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread(listOf(card))))
    }

    private companion object {
        const val TITLE = "Answer them today"

        fun message(name: String, ref: String, text: String, at: String) =
            """{"at":"$at:00.000Z","timeZone":"UTC","sender":{"kind":"person","name":"$name","ref":"person:$ref"},"text":"$text"}"""
    }
}
