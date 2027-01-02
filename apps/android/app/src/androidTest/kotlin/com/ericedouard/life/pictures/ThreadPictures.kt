package com.ericedouard.life.pictures

import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.Store
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.RecordingState
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

/** The thread and its field, as he meets them. */
class ThreadPictures : Pictures() {
    @Test fun deferredAI() = picture(
        "thread-deferred-ai", "Life", "First conversation after choosing Set up later.", Light, Dark, LargeText,
        life = {
            val overview = Json.parseToJsonElement(
                """{"memory":{"provider":"Not set up"},"askLife":{"effective":"Off","setup":"needed"},"agents":{"effective":"Off"}}"""
            )
            val settings = checkNotNull(MadeUpLife.fixture("read_settings")).with("aiOverview" to overview)
            MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread(emptyList()), "read_settings" to settings))
        },
    ) {
        see("Set up AI to ask Life questions.")
        seeIcon("AI not set up")
    }

    @Test fun atWork() = picture(
        "thread-at-work", "Life", "Life works on his newest ask: the step it is at, Stop beside Send, Send off while the field is empty.", Light, Dark,
        life = {
            life(MadeUpDay.thread(listOf(
                BOILER,
                MadeUpDay.turn(3, "09:39", MadeUpDay.WORKING, answer = null) + mapOf("askKey" to JsonPrimitive("made-up-key"), "progress" to buildJsonObject {
                    put("verb", "Reading")
                    put("what", "reviews of three plumbers")
                    put("at", "2026-12-17T09:40:00.000Z")
                }),
            )))
        },
    ) {
        see("Reading reviews")
        seeIcon("Stop")
    }

    @Test fun reply() = picture(
        "thread-reply-header", "Life", "Words he sent from a draft's page: his bubble names the draft over them, with its state and the way to it.", Light, Dark, LargeText, Wide,
        life = {
            life(MadeUpDay.thread(listOf(BOILER, MadeUpDay.turn(3, "09:39", "About Send the garden plan to Nora: Send it to Sam instead", "Sam gets it instead.") + mapOf(
                "about" to buildJsonObject {
                    put("kind", "mail")
                    put("line", "Draft mail")
                    put("ref", "dec_000000000061")
                    put("title", "Send the garden plan to Nora")
                },
            ))))
        },
    ) {
        see("Send the garden plan to Nora")
        see("Send it to Sam instead")
        see("Sam gets it instead")
    }

    @Test fun markdown() = picture(
        "thread-answer-markdown", "Life", "An answer with a heading, lists numbered under bold lines, boxes, a quote with its source, code and a table.", Light, Dark, LargeText,
        life = {
            life(MadeUpDay.thread(listOf(MadeUpDay.turn(
                2, "08:31", "What’s left for the move?",
                "### Before Friday\n**Calls**\n1. Ask the *movers* for a time.\n2. Water, see [their page](https://water.example/move).\n**Papers**\n" +
                    "9. Sign the lease, both pages, and keep the copy.\n10. Send it back.\n    - By mail\n\n- [x] Boxes\n- [ ] Keys\n\n" +
                    "> The van fits in the yard.\n\n*Marta, WhatsApp, 14 Dec*\n\n| Day | What |\n|---|---|\n| Fri | Van at 9 |\n| Sat | Keys back |\n\nThe door code is `4417`.",
            ))))
        },
    ) { see("The door code") }

    @Test fun blocks() = picture(
        "thread-answer-blocks", "Life", "Life's blocks in an answer: a place and a question.", Light, Dark, LargeText,
        life = {
            fun block(kind: String, body: String) = "```life:$kind\n$body\n```\n"
            life(MadeUpDay.thread(listOf(MadeUpDay.turn(
                2, "08:31", "Where is the clinic?",
                "He drops you here:\n" +
                    block("place", """{"name":"Made Up Clinic","address":"1 Made Up Road, Testville"}""") +
                    block("question", """{"answers":["Yes, tell her","Not now"],"recommended":"Yes, tell her"}""") + block("newer", "{}"),
            ))))
        },
    ) { see("Not now") }

    @Test fun olderQuestion() = picture(
        "thread-question-waits", "Life", "Life's question still takes a tap once he went on talking.", Light, Dark,
        life = {
            life(MadeUpDay.thread(listOf(
                MadeUpDay.turn(2, "08:31", "Book the bike shop", "Both slots are free. Which one suits you?\n```life:question\n{\"answers\":[\"Friday\",\"Saturday\"]}\n```"),
                MadeUpDay.turn(3, "08:40", "What’s on today?", "A light day until lunch."),
            )))
        },
    ) {
        see("A light day")
        scrollUp()
        see("Saturday")
    }

    @Test fun list() = picture(
        "thread-answer-list", "Life", "Cards and matters Life lists, then a record opened under the words that link to it.", Light, Dark, LargeText,
        life = {
            MadeUpLife(mapOf(
                "read_life_conversation" to MadeUpDay.thread(listOf(MadeUpDay.turn(
                    2, "08:31", "What is left for the party?",
                    "Two things:\n```life:items\n[\"life:matter_aaaaaaaaaaaa\",\"life:matter_bbbbbbbbbbbb\"]\n```\n[What Inês wrote](life:note:party-room)",
                ))),
                "read_matter" to """{"id":"matter_aaaaaaaaaaaa","name":"Theo’s birthday party","status":"moving"}""",
                "fetch note:party-room" to "Inês, Note, 14 Dec\nThe room is *4*4*1#, second floor.",
            ))
        },
    ) {
        see("Theo’s birthday party")
        tap("What Inês wrote")
        see("second floor")
    }

    @Test fun failed() = picture("thread-failed", "Life", "An ask that failed: why, and Try again.", Light, Dark, life = {
        life(MadeUpDay.thread(listOf(
            BOILER, MadeUpDay.turn(3, "09:20", MadeUpDay.WORKING, answer = null) + ("error" to JsonPrimitive("The search did not finish. Nothing was booked.")),
        )))
    }) { see("Try again") }

    @Test fun waiting() = picture("thread-waiting", "Life", "Words written while the computer cannot be reached: they wait, and can be let go.", Light, Dark, life = {
        life(MadeUpDay.thread(listOf(BOILER)))
    }) {
        see("Marta Lindqvist")
        loseTheComputer()
        // OkHttp looks whether a kept connection still lives once it stood 10 seconds: before, his words may have gone.
        Thread.sleep(11_000)
        write("Remind me to take the car to the pool")
        tapIcon("Send")
        // The toast lies over his newest message, once a read failed too: the thread uncovered reads at once.
        tap("Messaging")
        tap("Life")
        swipeAway("Your computer isn’t answering")
        see("Don’t send")
        see("Remind me to take the car to the pool")
    }

    @Test fun suggestion() = picture(
        "thread-suggestion", "Life", "What Life thinks he may say next, as a chip over the empty field.", Light, Dark, LargeText, life = { suggesting() },
    ) { see(SUGGESTION) }

    @Test fun suggestionTaken() = picture("thread-suggestion-tapped-twice", "Life", "The chip tapped twice: its words are in the field, not sent.", life = { suggesting() }) {
        see("Marta Lindqvist")
        tapTwice(SUGGESTION)
        see(SUGGESTION)
        seeIcon("Send")
    }

    @Test fun shared() = picture(
        "thread-shared", "Life", "A page shared from the browser: its link is in the field, not sent.", Light, Dark, shared = "https://example.com/boilers",
    ) {
        see("https://example.com/boilers")
        seeIcon("Send")
    }

    /** 70,000 letters: stays under Android's oneway Binder limit (~512 KB with Intent overhead) while scrolling deeply. */
    @Test fun sharedLong() = picture("thread-shared-long", "Life", "A very long text shared: the field scrolls, and he can still send or change it.", shared = "Boiler notes. ".repeat(5_000)) {
        seeIcon("Send")
    }

    @Test fun sharedNotPaired() = picture(
        "shared-not-paired", "Life", "A link shared to a phone paired with nothing yet: it waits, and he is told.", life = { null }, shared = "https://example.com/boilers",
    ) { see("What you shared waits") }

    /** He is at the very top as older messages come in over it: what he reads does not move. */
    @Test fun long() = picture("thread-long", "Life", "A long thread, scrolled up while older messages came in: the button back to the newest words.", Light, Wide, life = {
        life(MadeUpDay.thread(day(11..22, "08")).with("nextEntries" to buildJsonObject {
            put("before", "2026-12-17T08:11:00.000Z")
            put("beforeId", 11)
        }), older = MadeUpDay.thread(day(1..10, "07")))
    }) {
        see("Errand 22")
        repeat(8) {
            if (hasIcon("Reading earlier messages")) return@repeat
            scrollUp()
        }
        seeIcon("Reading earlier messages")
        val before = heightOf("Errand 11")
        waitUntilGone("Reading earlier messages")
        assertEquals("what he reads moved as older messages came in", before, heightOf("Errand 11"))
        // Reading back never opens it.
        seeNoKeyboard()
    }

    @Test fun answerRoomOneLineThinking() = picture(
        "answer-room-one-line-thinking", "Life", "One-line owner bubble with thinking indicator inside answer room.", Dark,
        life = {
            life(MadeUpDay.thread(day(1..8, "08") + listOf(
                MadeUpDay.turn(9, "09:39", "Quick check on Tuesday?", answer = null) + mapOf(
                    "askKey" to JsonPrimitive("ar-1"),
                    "progress" to buildJsonObject {
                        put("verb", "Reading")
                        put("what", "your calendar")
                        put("at", "2026-12-17T09:40:00.000Z")
                    },
                ),
            )))
        },
    ) {
        see("Quick check on Tuesday?")
        see("Reading your calendar")
    }

    @Test fun answerRoomTenLineThinking() = picture(
        "answer-room-ten-line-thinking", "Life", "Ten-line owner bubble whose end rests at the same y as a one-line bubble.", Dark,
        life = {
            life(MadeUpDay.thread(day(1..8, "08") + listOf(
                MadeUpDay.turn(9, "09:39", TEN_LINES, answer = null) + mapOf(
                    "askKey" to JsonPrimitive("ar-10"),
                    "progress" to buildJsonObject {
                        put("verb", "Reading")
                        put("what", "your calendar")
                        put("at", "2026-12-17T09:40:00.000Z")
                    },
                ),
            )))
        },
    ) {
        see("Reading your calendar")
    }

    @Test fun answerRoomShortSettled() = picture(
        "answer-room-short-settled", "Life", "Short settled answer keeps answer room below the last owner bubble.", Dark,
        life = {
            life(MadeUpDay.thread(day(1..8, "08") + listOf(
                MadeUpDay.turn(9, "09:39", "Quick check on Tuesday?", "Tuesday is free after two. The rest of the week is light."),
            )))
        },
    ) {
        see("Tuesday is free after two")
    }

    @Test fun answerRoomScrollBack() = picture(
        "answer-room-scroll-back", "Life", "After scrolling up and back to bottom, answer room persists.", Dark,
        life = {
            life(MadeUpDay.thread(day(1..20, "08") + listOf(
                MadeUpDay.turn(21, "09:39", "Quick check on Tuesday?", "Tuesday is free after two. The rest of the week is light."),
            )))
        },
    ) {
        see("Tuesday is free after two")
        repeat(8) { scrollUp() }
        tapIcon("Scroll to bottom")
        see("Tuesday is free after two")
    }

    @Test fun answerRoomLongAnswer() = picture(
        "answer-room-long-answer", "Life", "Long answer fills the screen so answer room shrinks to zero.", Dark,
        life = {
            life(MadeUpDay.thread(day(1..8, "08") + listOf(
                MadeUpDay.turn(9, "09:39", "Plan the whole week for me?", LONG_ANSWER),
            )))
        },
    ) {
        see("move the paperwork")
    }

    @Test fun pillsFadedOverCallCard() = picture(
        "pills-faded", "Life", "Floating pills fade out while an open call card's answers sit in the bottom strip.", Light, Dark,
        life = { pillsLife() },
    ) {
        placeCallCardAnswersInStrip()
        see("Call North Pier Bikes")
        see("No answer")
        waitUntilGone("Scroll to bottom")
    }

    @Test fun pillsReturnedAboveCallCard() = picture(
        "pills-returned", "Life", "Floating pills return once the open call card's answers scroll clear of the bottom strip.", Light, Dark,
        life = { pillsLife() },
    ) {
        val stripTopY = placeCallCardAnswersInStrip()
        val ui = androidx.test.uiautomator.UiDevice.getInstance(
            androidx.test.platform.app.InstrumentationRegistry.getInstrumentation(),
        )
        val cx = ui.displayWidth / 2
        val h = ui.displayHeight
        repeat(4) {
            val btn = ui.findObject(androidx.test.uiautomator.By.text("No answer"))
            if (btn != null && btn.visibleBounds.bottom < stripTopY - 40) return@repeat
            ui.swipe(cx, (h * 0.65f).toInt(), cx, (h * 0.38f).toInt(), 30)
            ui.waitForIdle()
        }
        seeIcon("Scroll to bottom")
    }

    private fun placeCallCardAnswersInStrip(): Int {
        val ui = androidx.test.uiautomator.UiDevice.getInstance(
            androidx.test.platform.app.InstrumentationRegistry.getInstrumentation(),
        )
        val field = ui.wait(androidx.test.uiautomator.Until.findObject(androidx.test.uiautomator.By.clazz("android.widget.EditText")), 15_000L)
            ?: error("Ask field not found")
        val stripBottomY = field.visibleBounds.top
        val stripTopY = stripBottomY - ui.displayWidth / 5
        val targetMidY = (stripTopY + stripBottomY) / 2
        val cx = ui.displayWidth / 2
        val h = ui.displayHeight
        repeat(20) {
            val btn = ui.findObject(androidx.test.uiautomator.By.text("No answer"))
            if (btn != null) {
                val midY = btn.visibleBounds.centerY()
                if (midY in stripTopY..stripBottomY) return stripTopY
                if (midY < stripTopY) {
                    val delta = ((targetMidY - midY) * 0.65f).toInt().coerceIn(50, (h * 0.25f).toInt())
                    ui.swipe(cx, (h * 0.35f).toInt(), cx, (h * 0.35f).toInt() + delta, 25)
                } else {
                    val delta = ((midY - targetMidY) * 0.65f).toInt().coerceIn(50, (h * 0.25f).toInt())
                    ui.swipe(cx, (h * 0.60f).toInt(), cx, (h * 0.60f).toInt() - delta, 25)
                }
            } else {
                ui.swipe(cx, (h * 0.30f).toInt(), cx, (h * 0.72f).toInt(), 25)
            }
            ui.waitForIdle()
        }
        return stripTopY
    }

    private fun pillsLife(): MadeUpLife {
        val callCard = MadeUpDay.card(
            ref = "dec_call_bikes",
            at = "08:20",
            title = "Call North Pier Bikes",
            question = "Confirm the rear wheel is ready before Friday?",
            context = "Nora dropped off the touring bike on Tuesday and asked whether the rear wheel is trued and ready.\n\n" +
                "Second paragraph stays on the request page.",
            options = listOf(MadeUpDay.option("called", "Called"), MadeUpDay.option("no_answer", "No answer")),
            recommended = "called",
            more = buildJsonObject {
                put("group", JsonPrimitive("agent question"))
                put(
                    "needs",
                    kotlinx.serialization.json.JsonArray(
                        listOf(
                            buildJsonObject {
                                put("kind", JsonPrimitive("call"))
                                put("line", JsonPrimitive("Call North Pier Bikes at +33 1 42 68 53 00"))
                                put("label", JsonPrimitive("North Pier Bikes"))
                                put("number", JsonPrimitive("+33 1 42 68 53 00"))
                            },
                        ),
                    ),
                )
            },
        )
        return MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread(day(1..3, "08") + listOf(callCard) + day(4..15, "09")),
            ),
        )
    }

    @After fun clearPressFixture() {
        val store = Store.of(InstrumentationRegistry.getInstrumentation().targetContext)
        store.presses.pending.value = emptyList()
        store.pendant.recorder = null
    }

    @Test fun pressJustMade() = picture(
        "thread-press-just-made", "Life", "Pendant button just pressed locally: press line and Processing your request before host entry arrives.", Light, Dark,
        life = { life(MadeUpDay.thread(listOf(BOILER))) },
    ) {
        val store = Store.of(InstrumentationRegistry.getInstrumentation().targetContext)
        store.presses.pending.value = listOf(
            com.ericedouard.life.press.PendingPress(
                com.ericedouard.life.press.Press("press-just-made", "android-limitless", 1_767_007_020_000L),
                com.ericedouard.life.press.PressMode.Recording,
            ),
        )
        see("Pendant button pressed")
        see("Processing your request")
    }

    @Test fun pressWorking() = picture(
        "thread-press-working", "Life", "Pendant button pressed: right-aligned press line and Life working on the request.", Light, Dark,
        life = {
            life(MadeUpDay.thread(listOf(
                BOILER,
                MadeUpDay.turn(3, "11:17", "", answer = null) + mapOf(
                    "pressId" to JsonPrimitive("press-working"),
                    "progress" to buildJsonObject {
                        put("verb", "Reading")
                        put("what", "your calendar")
                        put("at", "2026-12-29T11:17:02.000Z")
                    },
                ),
            )))
        },
    ) {
        val store = Store.of(InstrumentationRegistry.getInstrumentation().targetContext)
        store.presses.pending.value = listOf(
            com.ericedouard.life.press.PendingPress(
                com.ericedouard.life.press.Press("press-working", "android-limitless", 1_767_007_020_000L),
                com.ericedouard.life.press.PressMode.Recording,
            ),
        )
        see("Pendant button pressed")
        see("Reading your calendar")
    }

    @Test fun pressAnswered() = picture(
        "thread-press-answered", "Life", "Pendant button pressed in history: press line above owner bubble and Life's answer.", Light, Dark,
        life = {
            life(MadeUpDay.thread(listOf(
                BOILER,
                MadeUpDay.turn(3, "11:17", "What time is it?", "It’s 11:17.") + mapOf(
                    "pressId" to JsonPrimitive("press-answered"),
                ),
            )))
        },
    ) {
        see("Pendant button pressed")
        see("What time is it?")
        see("It’s 11:17.")
    }

    @Test fun pressPaused() = picture(
        "thread-press-paused", "Life", "Pendant button pressed while paused: press line, paused sentence once, and Resume recording pill.", Light, Dark,
        life = {
            life(MadeUpDay.thread(listOf(
                BOILER,
                MadeUpDay.turn(3, "11:17", "", "Your pendant is paused, so Life didn’t hear you.") + mapOf(
                    "pressId" to JsonPrimitive("press-paused"),
                    "isPendantPaused" to JsonPrimitive(true),
                ),
            )))
        },
    ) {
        val store = Store.of(InstrumentationRegistry.getInstrumentation().targetContext)
        store.pendant.kind = PendantKind.Limitless
        store.pendant.recorder = "AA:BB:CC:DD:EE:FF"
        store.pendant.change { it.copy(link = PendantLink.Held, recording = RecordingState.Paused) }
        see("Pendant button pressed")
        see("Your pendant is paused, so Life didn’t hear you.")
        see("Resume recording")
    }

    private fun suggesting() = MadeUpLife(mapOf(
        "read_life_conversation" to MadeUpDay.thread(listOf(BOILER)).with("promptSuggestion" to buildJsonObject {
            put("entry", 2)
            put("text", SUGGESTION)
        }),
        "read_settings" to MadeUpLife.settings(MadeUpLife.READY_AI),
    ))

    private fun life(thread: String, older: String? = null) = MadeUpLife(mapOf("read_life_conversation" to thread), older = older)

    private fun day(ids: IntRange, hour: String) = ids.map {
        MadeUpDay.turn(it, "$hour:${it.toString().padStart(2, '0')}", "Errand $it: is it done?", "Yes, number $it is done. The shop kept the receipt, and nothing is left to pay.")
    }

    private operator fun JsonObject.plus(more: Map<String, JsonElement>) = JsonObject(toMap() + more)
    private operator fun JsonObject.plus(more: Pair<String, JsonElement>) = JsonObject(toMap() + more)
    private fun String.with(more: Pair<String, JsonElement>) = (Json.parseToJsonElement(this).jsonObject + more).toString()

    private companion object {
        const val SUGGESTION = "Tell her I’ll be home"
        const val TEN_LINES =
            "Here is a longer note about the trip next week so the bubble wraps to many lines. " +
                "First, check whether the early train on Tuesday still has quiet-car seats. " +
                "Second, confirm the luggage locker hours near the south exit of the station. " +
                "Third, remind me to bring the charger, the folding umbrella, and the printed pass. " +
                "Fourth, see if the corner bakery opens before seven so we can grab coffee on the way. " +
                "Fifth, compare the two return trains on Friday evening and pick the calmer one."
        const val LONG_ANSWER =
            "Here is the full plan for the week.\n\n" +
                "Monday starts with the morning standup and a quiet afternoon to wrap up the notes from last week.\n\n" +
                "Tuesday has the dentist at ten and lunch with Morgan, so keep the evening open and move the errands to Wednesday.\n\n" +
                "Wednesday is the long day at the shop. Pack something to eat the night before and leave early.\n\n" +
                "Thursday is wide open for the paperwork and the call to the bank that has waited since the start of the month.\n\n" +
                "Friday ends with the train at six. The tickets are booked and the bag still needs packing.\n\n" +
                "Saturday is the walk by the lake, about three hours in total, with dry weather expected until evening.\n\n" +
                "If the week fills up, move the paperwork to next Tuesday."
        val BOILER = MadeUpDay.turn(
            2, "08:31", "Did the landlord answer about the boiler?",
            "Yes, last night. Marta Lindqvist is sending someone on Friday between 9 and 11, and she asks if you’ll be home.",
        )
    }
}
