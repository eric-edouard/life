package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.Light
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import mockwebserver3.MockResponse
import okio.Buffer
import org.junit.Test
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** A1 + A2 after-a-tap states on Android: still working, green, failed, 2 of 4 confirmed, and stopped after 2. */
class AfterTapPictures : Pictures() {
    @Test fun stillWorking() = picture(
        "after-tap-still-working", "Plain request",
        "After 5 s with no news, the tapped button keeps its place and shows Still working beside the spinner.",
        Light, Dark,
        life = {
            MadeUpLife(
                mapOf("read_life_conversation" to plainThread()),
                onAnswer = { req -> sseHold(req, listOf("""{"plan":["recorded"],"limitSeconds":45}"""), holdSeconds = 12) },
            )
        },
    ) {
        tap("Confirm Friday 14:30")
        see("Still working")
    }

    @Test fun failed() = picture(
        "after-tap-failed", "Plain request",
        "After a failure, both original labels return in place with the reason underneath.",
        Light, Dark,
        life = {
            MadeUpLife(
                mapOf("read_life_conversation" to plainThread()),
                onAnswer = {
                    MockResponse.Builder()
                        .addHeader("content-type", "application/json")
                        .body("""{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"Not done: could not reach the calendar."}],"isError":true}}""")
                        .build()
                },
            )
        },
    ) {
        tap("Keep Thursday")
        see("could not reach the calendar")
    }

    @Test fun green() = picture(
        "after-tap-green", "Plain request",
        "Confirmed: the tapped button turns calm sage with a tick before returning.",
        Light, Dark,
        life = {
            val step = AtomicInteger(0)
            MadeUpLife(
                onRead = { if (step.get() == 0) plainThread() else plainThread(closed = true) },
                onAnswer = {
                    step.incrementAndGet()
                    val reply = """{"asker":{"name":"owner","told":"recorded"},"changed":{"options":["confirm"],"requestForOwner":"dec_after_tap_plain","state":"answered"},"done":[],"doneSeen":null,"kind":"agent question","ref":"dec_after_tap_plain","send":null,"start":null}"""
                    val escaped = reply.replace("\\", "\\\\").replace("\"", "\\\"")
                    MockResponse.Builder()
                        .addHeader("content-type", "application/json")
                        .body("""{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"$escaped"}]}}""")
                        .build()
                },
            )
        },
    ) {
        tap("Confirm Friday 14:30")
        see("Settled")
    }

    @Test fun twoOfFourConfirmed() = picture(
        "after-tap-2-of-4-confirmed", "Four-message draft",
        "Two messages confirmed turn solid while the remaining two stay dashed.",
        Light, Dark,
        life = {
            MadeUpLife(
                mapOf("read_life_conversation" to fourBubbleThread()),
                onAnswer = { req ->
                    sseHold(
                        req,
                        listOf(
                            """{"plan":["recorded","handed","confirmed"],"limitSeconds":45}""",
                            """{"step":"handed"}""",
                            """{"step":"confirmed","part":1,"of":4}""",
                            """{"step":"handed"}""",
                            """{"step":"confirmed","part":2,"of":4}""",
                            """{"step":"handed"}""",
                        ),
                        holdSeconds = 12,
                    )
                },
            )
        },
    ) {
        tap("Show full draft")
        scrollTo("Send it")
        tap("Send it")
        Thread.sleep(1_200)
    }

    @Test fun stoppedAfterTwo() = picture(
        "after-tap-stopped-after-2", "Four-message draft",
        "Stopped after two: first two stay solid, remaining two dashed, with reason underneath.",
        Light, Dark,
        life = {
            val step = AtomicInteger(0)
            MadeUpLife(
                onRead = { if (step.get() == 0) fourBubbleThread() else stoppedAfterTwoThread("dec_after_tap_rem") },
                onAnswer = {
                    step.incrementAndGet()
                    val reply = """{"asker":{"name":"owner","told":"recorded"},"changed":{"options":["send"],"requestForOwner":"dec_after_tap_draft","state":"answered"},"done":[],"doneSeen":null,"kind":"agent question","ref":"dec_after_tap_draft","send":{"at":"2026-11-18T10:00:05.000Z","canRetry":false,"reason":"2 of 4 sent. Lena wrote since.","state":"may_have_gone"},"stopped":{"of":4,"remainder":"dec_after_tap_rem","remainderCardVersion":"0000000000000002","sent":2,"why":"Lena wrote since"},"start":null}"""
                    val escaped = reply.replace("\\", "\\\\").replace("\"", "\\\"")
                    MockResponse.Builder()
                        .addHeader("content-type", "application/json")
                        .body("""{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"$escaped"}]}}""")
                        .build()
                },
            )
        },
    ) {
        tap("Show full draft")
        scrollTo("Send it")
        tap("Send it")
        see("2 of 4 sent. Lena wrote since.")
    }

    @Test fun remainderSecondStopAndGreen() {
        val seenRefs = mutableListOf<Pair<String, String>>()
        val stop1 = """{"asker":{"name":"owner","told":"recorded"},"changed":{"options":["send"],"requestForOwner":"dec_after_tap_draft","state":"answered"},"done":[],"doneSeen":null,"kind":"agent question","ref":"dec_after_tap_draft","send":{"at":"2026-11-18T10:00:05.000Z","canRetry":false,"reason":"2 of 4 sent. Lena wrote since.","state":"may_have_gone"},"stopped":{"of":4,"remainder":"dec_after_tap_rem1","remainderCardVersion":"0000000000000002","sent":2,"why":"Lena wrote since"},"start":null}"""
        val stop2 = """{"asker":{"name":"owner","told":"recorded"},"changed":{"options":["send"],"requestForOwner":"dec_after_tap_rem1","state":"answered"},"done":[],"doneSeen":null,"kind":"agent question","ref":"dec_after_tap_rem1","send":{"at":"2026-11-18T10:00:08.000Z","canRetry":false,"reason":"1 of 2 sent. Lena wrote again.","state":"may_have_gone"},"stopped":{"of":2,"remainder":"dec_after_tap_rem2","remainderCardVersion":"0000000000000003","sent":1,"why":"Lena wrote again"},"start":null}"""
        val allSent = """{"asker":{"name":"owner","told":"recorded"},"changed":{"options":["send"],"requestForOwner":"dec_after_tap_rem2","state":"answered"},"done":[],"doneSeen":null,"kind":"agent question","ref":"dec_after_tap_rem2","send":{"at":"2026-11-18T10:00:11.000Z","canRetry":false,"reason":null,"state":"sent"},"start":null}"""
        fun makeLife(): MadeUpLife {
            val step = AtomicInteger(0)
            return MadeUpLife(
                onRead = {
                    when (step.get()) {
                        0 -> fourBubbleThread()
                        1 -> stoppedAfterTwoThread("dec_after_tap_rem1")
                        2 -> stoppedAfterThreeThread()
                        else -> allSentThread()
                    }
                },
                onAnswer = { req ->
                    val body = req.body?.utf8().orEmpty()
                    val ref = Regex(""""ref"\s*:\s*"([^"]+)"""").find(body)?.groupValues?.get(1).orEmpty()
                    val ver = Regex(""""cardVersion"\s*:\s*"([^"]+)"""").find(body)?.groupValues?.get(1).orEmpty()
                    seenRefs += (ref to ver)
                    val reply = when (step.incrementAndGet()) {
                        1 -> stop1
                        2 -> stop2
                        else -> allSent
                    }
                    val escaped = reply.replace("\\", "\\\\").replace("\"", "\\\"")
                    MockResponse.Builder()
                        .addHeader("content-type", "application/json")
                        .body("""{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"$escaped"}]}}""")
                        .build()
                },
            )
        }
        picture(
            "after-tap-rem-stop3", "Four-message draft",
            "Second stop inside remainder shows 3 of 4 sent, then tapping Send sends the final bubble.",
            Light,
            life = { makeLife() },
        ) {
            tap("Show full draft")
            scrollTo("Send it")
            tap("Send it")
            see("2 of 4 sent. Lena wrote since.")
            tap("Send it")
            see("3 of 4 sent. Lena wrote again.")
            org.junit.Assert.assertEquals(
                listOf("dec_after_tap_draft", "dec_after_tap_rem1"),
                seenRefs.map { it.first },
            )
            org.junit.Assert.assertEquals("0000000000000002", seenRefs[1].second)
        }
        seenRefs.clear()
        picture(
            "after-tap-rem-green", "Four-message draft",
            "After second stop, tapping Send sends the 4th bubble and turns green.",
            Light,
            life = { makeLife() },
        ) {
            tap("Show full draft")
            scrollTo("Send it")
            tap("Send it")
            see("2 of 4 sent. Lena wrote since.")
            tap("Send it")
            see("3 of 4 sent. Lena wrote again.")
            tap("Send it")
            see("Sent")
            org.junit.Assert.assertEquals(
                listOf("dec_after_tap_draft", "dec_after_tap_rem1", "dec_after_tap_rem2"),
                seenRefs.map { it.first },
            )
            org.junit.Assert.assertEquals("0000000000000003", seenRefs[2].second)
        }
    }

    @Test fun onePlaceToTypeCardAtRest() {
        picture(
            "one-place-card-at-rest", "One place to type",
            "An agent question at rest: Something else button, no text field inside the card.",
            Light, Dark,
            life = { MadeUpLife(mapOf("read_life_conversation" to plainThread())) },
        ) {
            see("Confirm Friday 14:30")
            see("Something else")
        }
    }

    @Test fun onePlaceToTypeAgentQuestionBar() {
        picture(
            "one-place-agent-question-bar", "One place to type",
            "Tapping Something else opens the bar above the composer with What should Life know?.",
            Light, Dark,
            life = { MadeUpLife(mapOf("read_life_conversation" to plainThread())) },
        ) {
            tap("Something else")
            seeIcon("Back to the answers")
            seeKeyboard()
        }
    }

    @Test fun onePlaceToTypeCallCardBar() {
        val callCard = MadeUpDay.card(
            "dec_after_tap_call", "10:01", "Call the bike shop",
            "Call Atelier Vélo about the rear wheel?",
            "Ask whether the rear wheel is ready for pickup before Friday.",
            options = Json.parseToJsonElement(
                """[{"id":"called","label":"I called","takes":"note"},{"id":"no_answer","label":"No answer"}]""",
            ).jsonArray.map { it.jsonObject },
            recommended = "called",
        )
        picture(
            "one-place-call-card-bar", "One place to type",
            "Tapping I called opens the composer bar naming I called and Call the bike shop.",
            Light, Dark,
            life = { MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread(listOf(callCard)))) },
        ) {
            tap("I called")
            seeIcon("Back to the answers")
            seeKeyboard()
        }
    }

    private fun closedItem(item: JsonObject, extra: Map<String, kotlinx.serialization.json.JsonElement>): JsonObject {
        val inner = JsonObject(item.getValue("requestForOwner").jsonObject + extra)
        return JsonObject(
            item + mapOf(
                "isOpen" to JsonPrimitive(false),
                "state" to JsonPrimitive("settled"),
                "requestForOwner" to inner,
            ),
        )
    }

    private fun plainThread(closed: Boolean = false): String {
        val card = MadeUpDay.card(
            "dec_after_tap_plain", "09:55", "Move Thursday’s dentist",
            "Move Thursday’s dentist to Friday at 14:30?",
            "Dr. Moreau’s clinic offered Friday at 14:30 instead of Thursday morning. Your calendar is open then.",
            options = Json.parseToJsonElement(
                """[{"id":"confirm","label":"Confirm Friday 14:30","doneLabel":"Confirmed"},{"id":"decline","label":"Keep Thursday"}]""",
            ).jsonArray.map { it.jsonObject },
            recommended = "confirm",
        )
        val item = if (closed) {
            closedItem(card, mapOf("answer" to Json.parseToJsonElement("""{"at":"2026-11-18T09:56:00.000Z","note":null,"options":["confirm"]}""")))
        } else card
        return MadeUpDay.thread(listOf(item))
    }

    private fun rootDraftCard(): JsonObject = MadeUpDay.card(
        "dec_after_tap_draft", "09:59", "Reply to Lena about Sunday",
        "Send Lena the message?", "", options = null, recommended = "send",
        draft = Json.parseToJsonElement(
            """{"channel":"whatsapp","to":"Lena","bubbles":["Hey! It was so good to see you on Sunday.","I’ll send the lake photos tonight.","Are you free next Saturday for dinner?","We could try the new place by the canal."]}""",
        ).jsonObject,
    )

    private fun rem1DraftCard(ref: String): JsonObject = MadeUpDay.card(
        ref, "10:00", "Reply to Lena about Sunday",
        "Send Lena the message?", "", options = null, recommended = "send",
        draft = Json.parseToJsonElement(
            """{"channel":"whatsapp","to":"Lena","bubbles":["Are you free next Saturday for dinner?","We could try the new place by the canal."]}""",
        ).jsonObject,
        more = Json.parseToJsonElement("""{"cardVersion":"0000000000000002","remainderOf":"dec_after_tap_draft"}""").jsonObject,
    )

    private fun rem2DraftCard(): JsonObject = MadeUpDay.card(
        "dec_after_tap_rem2", "10:01", "Reply to Lena about Sunday",
        "Send Lena the message?", "", options = null, recommended = "send",
        draft = Json.parseToJsonElement(
            """{"channel":"whatsapp","to":"Lena","text":"We could try the new place by the canal."}""",
        ).jsonObject,
        more = Json.parseToJsonElement("""{"cardVersion":"0000000000000003","remainderOf":"dec_after_tap_rem1"}""").jsonObject,
    )

    private fun fourBubbleThread(): String = MadeUpDay.thread(listOf(rootDraftCard()))

    private fun stoppedAfterTwoThread(remRef: String): String = MadeUpDay.thread(
        listOf(
            closedItem(
                rootDraftCard(),
                mapOf(
                    "answer" to Json.parseToJsonElement("""{"at":"2026-11-18T10:00:05.000Z","note":null,"options":["send"]}"""),
                    "stopped" to Json.parseToJsonElement("""{"of":4,"sent":2,"why":"Lena wrote since"}"""),
                ),
            ),
            rem1DraftCard(remRef),
        ),
    )

    private fun stoppedAfterThreeThread(): String = MadeUpDay.thread(
        listOf(
            closedItem(
                rootDraftCard(),
                mapOf(
                    "answer" to Json.parseToJsonElement("""{"at":"2026-11-18T10:00:05.000Z","note":null,"options":["send"]}"""),
                    "stopped" to Json.parseToJsonElement("""{"of":4,"sent":2,"why":"Lena wrote since"}"""),
                ),
            ),
            closedItem(
                rem1DraftCard("dec_after_tap_rem1"),
                mapOf(
                    "answer" to Json.parseToJsonElement("""{"at":"2026-11-18T10:00:08.000Z","note":null,"options":["send"]}"""),
                    "stopped" to Json.parseToJsonElement("""{"of":2,"sent":1,"why":"Lena wrote again"}"""),
                ),
            ),
            rem2DraftCard(),
        ),
    )

    private fun allSentThread(): String = MadeUpDay.thread(
        listOf(
            closedItem(
                rootDraftCard(),
                mapOf(
                    "answer" to Json.parseToJsonElement("""{"at":"2026-11-18T10:00:05.000Z","note":null,"options":["send"]}"""),
                    "stopped" to Json.parseToJsonElement("""{"of":4,"sent":2,"why":"Lena wrote since"}"""),
                ),
            ),
            closedItem(
                rem1DraftCard("dec_after_tap_rem1"),
                mapOf(
                    "answer" to Json.parseToJsonElement("""{"at":"2026-11-18T10:00:08.000Z","note":null,"options":["send"]}"""),
                    "stopped" to Json.parseToJsonElement("""{"of":2,"sent":1,"why":"Lena wrote again"}"""),
                ),
            ),
            closedItem(
                rem2DraftCard(),
                mapOf(
                    "answer" to Json.parseToJsonElement("""{"at":"2026-11-18T10:00:11.000Z","note":null,"options":["send"]}"""),
                    "sent" to Json.parseToJsonElement("""{"at":"2026-11-18T10:00:11.000Z"}"""),
                ),
            ),
        ),
    )

    private fun sseHold(request: mockwebserver3.RecordedRequest, messages: List<String>, holdSeconds: Long): MockResponse {
        val raw = request.body?.utf8().orEmpty()
        val token = Regex(""""progressToken"\s*:\s*"([^"]+)"""").find(raw)?.groupValues?.get(1) ?: "p1"
        val first = buildString {
            for (msg in messages) {
                val escaped = msg.replace("\\", "\\\\").replace("\"", "\\\"")
                append("""data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"$token","progress":1,"message":"$escaped"}}""")
                append("\n\n")
            }
        }
        val firstBytes = first.toByteArray()
        val body = Buffer().write(firstBytes).writeUtf8(": keepalive\n\n")
        return MockResponse.Builder()
            .addHeader("content-type", "text/event-stream")
            .body(body)
            .throttleBody(firstBytes.size.toLong(), holdSeconds, TimeUnit.SECONDS)
            .build()
    }
}
