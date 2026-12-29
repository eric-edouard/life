package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Test

/** Made-up matters matching `docs/design/2026-12-25-matter-page-levels/index.html`. Nothing here happened. */
class MatterPictures : Pictures() {
    @Test fun severalPiecesWithTwoRequests() = picture(
        "matter-pieces", "Matter (several pieces)", "Several open pieces with two requests: first expanded, second folded, days on the left.",
        Light, Dark, LargeText,
        life = { life(PIANO_MATTER, PIANO_NAME, listOf(MOVERS_CARD, LIFT_TIMES_CARD)) },
    ) {
        openIt(PIANO_NAME)
        see("Needs you")
        scrollTo("Also open")
    }

    @Test fun nothingForHimToDo() = picture(
        "matter-still-open", "Matter (nothing for him to do)", "Headline and Still open pieces, no Needs you section.",
        Light, Dark,
        life = { life(AWNING_MATTER, AWNING_NAME) },
    ) {
        openIt(AWNING_NAME)
        see("Still open")
    }

    @Test fun oneThing() = picture(
        "matter-one-thing", "Matter (one thing)", "One sentence headline, no pieces, History below.",
        Light, Dark,
        life = { life(BOOK_MATTER, BOOK_NAME) },
    ) {
        openIt(BOOK_NAME)
        see("It is ordered and should arrive by 29 December.")
    }

    @Test fun noTextYet() = picture(
        "matter-no-text", "Matter (no text yet)", "No briefing yet: name takes the headline slot, quiet line says You’re handling this, live request below.",
        Light, Dark,
        life = { life(PERMIT_MATTER, PERMIT_NAME, listOf(PERMIT_CARD)) },
    ) {
        openIt(PERMIT_NAME)
        see("You’re handling this")
        see("Needs you")
    }

    @Test fun closing() = picture(
        "matter-closing", "Matter (closing)", "Life thinks this is done with no open request: one full-width Mark as done button.",
        Light, Dark,
        life = { life(CLOSING_MATTER, PHONE_NAME) },
    ) {
        openIt(PHONE_NAME)
        see("Life thinks this is done")
        see("Mark as done")
    }

    @Test fun closed() = picture(
        "matter-closed", "Matter (closed)", "Closed matter: name, Done · 24 December, History.",
        Light, Dark,
        life = { life(CLOSED_MATTER, PHONE_NAME) },
    ) {
        openIt(PHONE_NAME)
        see("Done · 24 December")
    }

    @Test fun history() = picture(
        "matter-history", "Matter History", "Unified newest-first History page: steps, his words, evidence with quote, days on the left.",
        Light, Dark,
        life = { life(PIANO_MATTER, PIANO_NAME, listOf(MOVERS_CARD, LIFT_TIMES_CARD)) },
    ) {
        openIt(PIANO_NAME)
        scrollTo("History")
        tap("History")
        see("Lift booked")
    }

    @Test fun requestWithMatterRow() = picture(
        "matter-request-row", "Request with matter row", "A request page with one quiet row for its matter under the answers, and no matter link at the top.",
        Light, Dark,
        life = { life(PIANO_MATTER, PIANO_NAME, listOf(MOVERS_CARD)) },
    ) {
        openIt(PIANO_NAME)
        scrollTo("View request")
        tap("View request")
        see("Tell the agent…")
        scrollTo(PIANO_NAME)
    }

    private fun Walk.openIt(matterName: String) {
        tapIcon("Avery Lind")
        tap(matterName)
    }

    private fun life(matterJson: String, matterName: String, cards: List<JsonObject> = emptyList()) = MadeUpLife(
        mapOf(
            "read_life_conversation" to MadeUpDay.thread(
                listOf(
                    MadeUpDay.turn(2, "08:31", "Who helps with this?", "Them:\n```life:pictures\n[\"life:person:avery\"]\n```"),
                ) + cards,
            ),
            "fetch person:avery/now" to """{"ref":"person:avery","name":"Avery Lind","kind":"person","line":"your friend, in Lisbon",
                "open":[{"id":"matter_aaaaaaaaaaaa","name":"$matterName"}]}""",
            "read_matter" to matterJson,
        ),
    )

    private companion object {
        const val PIANO_NAME = "Move Rowan’s piano to the new flat"
        const val AWNING_NAME = "Repair the terrace awning"
        const val BOOK_NAME = "Buy Rowan a birthday book"
        const val PERMIT_NAME = "Renew the parking permit"
        const val PHONE_NAME = "Cancel the old phone plan"

        val MOVERS_CARD: JsonObject = MadeUpDay.card(
            ref = "dec_movers",
            at = "08:10",
            title = "Call the movers before noon",
            question = "Their online form is full until 15 January.",
            context = "Ask for the van with the tail lift.",
            options = listOf(
                MadeUpDay.option("call", "Call the movers"),
                MadeUpDay.option("called", "I called"),
                MadeUpDay.option("drop", "Drop"),
            ),
            recommended = "call",
            more = buildJsonObject {
                put("deadline", JsonPrimitive("2026-12-28T11:00:00.000Z"))
                putJsonObject("matter") {
                    put("id", "matter_aaaaaaaaaaaa")
                    put("name", PIANO_NAME)
                }
            },
        )

        val LIFT_TIMES_CARD: JsonObject = MadeUpDay.card(
            ref = "dec_lift_times",
            at = "08:15",
            title = "Send Avery the lift times",
            question = "Send Avery the booked lift window for 30 December?",
            context = "",
            options = null,
            recommended = "send",
            draft = buildJsonObject {
                put("channel", "whatsapp")
                put("to", "Avery Lind")
                put("text", "Hi Avery, the lift is booked for us on 30 December until 6 pm.")
            },
            more = buildJsonObject {
                put("deadline", JsonPrimitive("2026-12-29T10:00:00.000Z"))
                putJsonObject("matter") {
                    put("id", "matter_aaaaaaaaaaaa")
                    put("name", PIANO_NAME)
                }
            },
        )

        val PERMIT_CARD: JsonObject = MadeUpDay.card(
            ref = "dec_permit_zone",
            at = "08:20",
            title = "Pick the resident zone",
            question = "Which zone should go on the renewal form?",
            context = "",
            options = listOf(MadeUpDay.option("b", "Zone B"), MadeUpDay.option("c", "Zone C")),
            recommended = "b",
            more = buildJsonObject {
                putJsonObject("matter") {
                    put("id", "matter_aaaaaaaaaaaa")
                    put("name", PERMIT_NAME)
                }
            },
        )

        const val PIANO_MATTER = """{"id":"matter_aaaaaaaaaaaa","name":"Move Rowan’s piano to the new flat","status":"moving",
            "matterBriefing":{"headline":"One call and one yes, before the lift closes on 30 December.","parts":[
              {"title":"Lift booking","text":"The building holds it for you until that evening.","date":"2026-12-30"},
              {"title":"Tuning","text":"Avery has not said which week suits.","date":null},
              {"title":"Old flat’s deposit","text":"The agency has not confirmed it received the photos.","date":null}
            ]},
            "requestsForOwner":[
              {"ref":"dec_movers","title":"Call the movers before noon"},
              {"ref":"dec_lift_times","title":"Send Avery the lift times"}
            ],
            "steps":[
              {"ref":"obs_000000000001","day":"2026-12-24","text":"Lift booked","ending":{"at":"2026-12-24T14:00:00.000Z"}},
              {"ref":"obs_000000000002","day":"2026-12-21","text":"Email sent to the movers","quote":"Only an automatic reply so far."}
            ],
            "sources":[
              {"at":"2026-12-24T13:30:00.000Z","ref":"msg:whatsapp|1","channel":"whatsapp","quote":"The lift is yours on the 30th until 6 pm"}
            ],
            "told":[
              {"at":"2026-12-21T09:15:00.000Z","kind":"ask","words":"You asked Life to sort it out"}
            ]}"""

        const val AWNING_MATTER = """{"id":"matter_aaaaaaaaaaaa","name":"Repair the terrace awning","status":"waiting_on_someone",
            "matterBriefing":{"headline":"The fitter comes on 31 December, unless it rains.","parts":[
              {"title":"Fitter’s visit","text":"Booked for the morning.","date":"2026-12-31"},
              {"title":"Fabric sample","text":"Avery has not chosen the colour.","date":null}
            ]},
            "requestsForOwner":[]}"""

        const val BOOK_MATTER = """{"id":"matter_aaaaaaaaaaaa","name":"Buy Rowan a birthday book","status":"moving",
            "matterBriefing":{"headline":"It is ordered and should arrive by 29 December.","parts":[]},
            "requestsForOwner":[]}"""

        const val PERMIT_MATTER = """{"id":"matter_aaaaaaaaaaaa","name":"Renew the parking permit","status":"moving","control":"owner",
            "requestsForOwner":[{"ref":"dec_permit_zone","title":"Pick the resident zone"}]}"""

        const val CLOSING_MATTER = """{"id":"matter_aaaaaaaaaaaa","name":"Cancel the old phone plan","status":"closing","lifecycle":"closing",
            "requestsForOwner":[]}"""

        const val CLOSED_MATTER = """{"id":"matter_aaaaaaaaaaaa","name":"Cancel the old phone plan","status":"done","lifecycle":"closed",
            "closed":{"at":"2026-12-24T18:00:00.000Z","ending":"done","proof":"model","refs":[{"ref":"msg:whatsapp|2"}]},
            "requestsForOwner":[]}"""
    }
}
