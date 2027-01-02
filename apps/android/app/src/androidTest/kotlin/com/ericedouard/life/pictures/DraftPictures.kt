package com.ericedouard.life.pictures

import android.text.format.DateFormat
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Test
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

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
        "draft-guessed", "Life only guesses who it goes to: ~ before the name, no Send, why, and Check who.", "Check who", Light, Dark, LargeText,
        draft = GUESSED, more = """"confirm":[${MadeUpDay.guess}]""",
    )

    /** Regression case `guessed-recipient-has-a-way`. */
    @Test fun guessedThenConfirmed() = picture(
        "draft-guessed-confirmed", "A card", "He said who it is and came back: the same draft, its Send ready to tap, and nothing sent.", Light,
        life = { guessedLife() },
    ) {
        sayWho(networkSays = "Ben")
        scrollTo("Send it")
        see("See you at eight")
        seeNo("Pair again")
        check(answers.size == 1 && "person:inf_kit" in answers.single()) { "More than who it is was answered: $answers" }
    }

    /** The same case: a held Send looks there but takes no tap, so only a tap that leaves the phone proves it is free. */
    @Test fun guessedThenSent() = picture(
        "draft-guessed-sending", "A card", "He said who it is, then tapped Send: it spins in place. Only that tap sent the draft.", Light,
        life = { guessedLife() },
    ) {
        sayWho(networkSays = "Ben")
        scrollTo("Send it")
        check(answers.size == 1) { "Something went before his tap on Send: $answers" }
        tap("Send it")
        waitFor("his Send") { answers.size == 2 }
        check("dec_made_up_draft" in answers.last() && "\"send\"" in answers.last()) { "Not the draft's Send: $answers" }
    }

    /** Who it goes to comes before the network's sign-in: one way out at a time. */
    @Test fun guessedBeforeSignIn() = picture(
        "draft-guessed-signed-out", "A card", "He said who it is, and WhatsApp is signed out: why, and Reconnect beside it, came only then. Send waits, and nothing sent.", Light,
        life = {
            guessedLife(
                "read_chat_list" to PAIRED_TO_SEND.replace("\"state\": \"ready\"", "\"state\": \"signed_out\", \"why\": \"WhatsApp signed this computer out\""),
                "read_integrations" to """[{"id":"network:whatsapp","name":"WhatsApp","group":"messaging","requirements":[],"state":"waiting_on_user","setup":"sign_in_again","needsSignIn":true,"canReconnectFromPhone":true}]""",
            )
        },
    ) {
        // Messaging offers Reconnect: the phone knows both the sign-out and its way back before the card opens.
        sayWho(networkSays = "Reconnect") {
            seeNo("WhatsApp signed this computer out.")
            seeNo("Reconnect")
        }
        scrollTo("WhatsApp signed this computer out.")
        see("Reconnect")
        check(!has("Check who")) { "The question stands after his answer" }
        check(answers.size == 1 && "person:inf_kit" in answers.single()) { "More than who it is was answered: $answers" }
    }

    /** Opens the draft once Messaging said `networkSays`, so what it knows of the network is read, and answers who it is. */
    private fun Walk.sayWho(networkSays: String, whileGuessed: Walk.() -> Unit = {}) {
        tap("Messaging")
        see(networkSays)
        tap("Life")
        expandDraft()
        scrollTo("Check who")
        check(!has("Send it")) { "Send stands while Life guesses" }
        whileGuessed()
        tap("Check who")
        see("Is +33600000001 the watchmaker?")
        tap("Yes")
    }

    private fun guessedLife(vararg says: Pair<String, String>): MadeUpLife {
        val isConfirmed = AtomicBoolean()
        return MadeUpLife(
            mapOf("read_chat_list" to PAIRED_TO_SEND) + says,
            onRead = { guessedThread(isConfirmed.get()) },
            onTool = { tool, body ->
                if (tool == "answer_request_for_owner" && "person:inf_kit" in body) MadeUpDay.GUESS_ANSWERED.also { isConfirmed.set(true) } to false
                else null
            },
            // The draft's Send stays on its way for its picture.
            holds = { tool, body -> tool == "answer_request_for_owner" && "person:inf_kit" !in body },
        )
    }

    private fun guessedThread(isConfirmed: Boolean): String {
        fun item(ref: String, more: String) = MadeUpDay.card(
            ref, "09:30", TITLE, "Send this?", "Asked for an answer today.", options = null, recommended = "send",
            draft = Json.parseToJsonElement(GUESSED).jsonObject, more = Json.parseToJsonElement(more).jsonObject,
        )
        return MadeUpDay.thread(
            if (isConfirmed) listOf(item("dec_made_up_draft", "{}"))
            else listOf(item("person:inf_kit", MadeUpDay.guess.toString()), item("dec_made_up_draft", """{"confirm":[${MadeUpDay.guess}]}""")),
        )
    }

    @Test fun stoppedPartway() = drawn(
        "draft-stopped", "The first message went, the two others did not: only the first lost its dashes, why, and no more answers here.", "1 of 3 sent", Light, Dark, LargeText,
        draft = THREE, answer = "stopped",
    )

    @Test fun notSent() = drawn(
        "draft-not-sent", "Nothing went: still a draft, why, and Try again in Send’s place.", "Try again", Light, LargeText,
        draft = THREE, answer = "not_sent",
    )

    @Test fun googleRefused() = picture(
        "draft-google-refused", "A card", "Google refused the account this mail goes from: why, Sign in beside it, and Try again still there.", Light, Dark, LargeText,
        life = { googleRefusedLife() },
    ) {
        refuseSend()
        see("Try again")
    }

    @Test fun googleRefusedSignIn() = picture(
        "draft-google-sign-in", "A card", "Sign in tapped: Google's sign-in for that very account. Nothing more was sent.", Light,
        life = { googleRefusedLife() },
    ) {
        refuseSend()
        tap("Sign in")
        see("Finish at my computer")
        see("me@example.test")
        seeNo("Your Google address")
        check(answers.size == 1) { "Sign in sent something: $answers" }
    }

    @Test fun googleRefusedAtComputer() = picture(
        "draft-google-at-computer", "A card", "Google's sign-in open at the computer: Back to the draft leads, Open it again under it.", Light, Dark, LargeText,
        life = { googleRefusedLife() },
    ) { finishAtComputer() }

    @Test fun googleSignedInAtComputer() = picture(
        "draft-google-signed-in", "A card", "The computer's Google step went from needed to done: both buttons are where they were.", Light,
        life = { googleRefusedLife() },
    ) {
        finishAtComputer()
        val places = { topOf("Back to the draft") to topOf("Open it again") }
        var before = places()
        waitFor("the sheet standing still") { places().let { now -> (now == before).also { before = now } } }
        google.set("done")
        see("Google works again")
        waitFor("both buttons where they were") { places() == before }
    }

    @Test fun googleRefusedReturn() = picture(
        "draft-google-return", "A card", "Back to the draft tapped: the draft as it was, with Sign in and Try again. Nothing more was sent.", Light, Dark,
        life = { googleRefusedLife() },
    ) {
        finishAtComputer()
        tap("Back to the draft")
        waitUntilUnsaid("Back to the draft")
        see("Google refused access")
        see("Sign in")
        see("Try again")
        check(answers.size == 1) { "The way back sent something: $answers" }
    }

    private fun Walk.finishAtComputer() {
        refuseSend()
        tap("Sign in")
        scrollTo("Finish at my computer")
        tap("Finish at my computer")
        seeSpoken("Sign in to me@example.test")
        scrollTo("Open it again")
        see("Back to the draft")
    }

    @Test fun automationRefused() = picture(
        "draft-automation-refused", "A card", "macOS won't let Life use Messages: why, Allow beside it, and Try again still there.", Light, Dark, LargeText,
        life = { automationRefusedLife() },
    ) {
        refuseForMessages()
        see("Try again")
    }

    @Test fun automationAtComputer() = picture(
        "draft-automation-at-computer", "A card", "Automation open at the computer: what to turn on there, Back to your message first.", Light, Dark, LargeText,
        life = { automationRefusedLife() },
    ) {
        openAutomation()
        check(opened.get() == listOf("permission:automation")) { "Opened ${opened.get()}" }
    }

    @Test fun automationReturn() = picture(
        "draft-automation-return", "A card", "Back to your message tapped: the draft as it was, with Allow and Try again. Nothing more was sent.", Light,
        life = { automationRefusedLife() },
    ) {
        openAutomation()
        tap("Back to your message")
        waitUntilUnsaid("Back to your message")
        see("Life isn’t allowed to use Messages")
        see("Allow")
        see("Try again")
        check(answers.size == 1) { "The way back sent something: $answers" }
    }

    private fun Walk.refuseForMessages() {
        expandDraft()
        scrollTo("Send it")
        tap("Send it")
        scrollTo("Life isn’t allowed to use Messages")
        see("Allow")
    }

    private fun Walk.openAutomation() {
        refuseForMessages()
        tap("Allow")
        see("Allow Life to use Messages")
        check(opened.get().isEmpty()) { "Opened before he asked: ${opened.get()}" }
        scrollTo("Open it on my computer")
        tap("Open it on my computer")
        seeSpoken("In Automation, turn on Messages under Life")
        scrollTo("Open it again")
        see("Back to your message")
    }

    /** The steps the phone opened at the computer. */
    private val opened = AtomicReference(emptyList<String>())

    private fun automationRefusedLife(): MadeUpLife {
        opened.set(emptyList())
        return withDraft(
            """{"channel":"imessage","to":"Kit Moreau","text":"On my way"}""", null, "not_sent",
            onTool = { tool, body ->
                if (tool != "open_mac_setup_step") null
                else {
                    opened.updateAndGet { it + if ("permission:automation" in body) "permission:automation" else body }
                    """{"id":"permission:automation","status":"waiting"}""" to false
                }
            },
        ) {
            it.replace("someone wrote in Kit Moreau since this draft was written", "Life isn’t allowed to use Messages on your computer")
                .replace("\"wrote\": null", "\"wrote\": null, \"automationTarget\": \"messages\"")
        }
    }

    /** What the computer says of its Google step; opening it there makes it wait. */
    private val google = AtomicReference("needed")

    private fun googleStep(tool: String): Pair<String, Boolean>? = when (tool) {
        "open_mac_setup_step" -> {
            google.set("waiting")
            """{"id":"google","status":"waiting"}""" to false
        }
        "read_settings" -> {
            val read = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
            val steps = read.getValue("macSteps").jsonArray.map {
                if (it.jsonObject["id"] == JsonPrimitive("google")) JsonObject(it.jsonObject + ("status" to JsonPrimitive(google.get()))) else it
            }
            JsonObject(read + ("macSteps" to JsonArray(steps))).toString() to false
        }
        else -> null
    }

    private fun Walk.refuseSend() {
        expandDraft()
        scrollTo("Send it")
        tap("Send it")
        scrollTo("Google refused access")
        see("Sign in")
    }

    /** The computer's own read suggests another account, which the draft's must win over. */
    private fun googleRefusedLife(): MadeUpLife {
        google.set("needed")
        return withDraft(
            """{"channel":"gmail","from":"me@example.test","to":"helene@example.test","subject":"Re: Lease","text":"Signed copy attached tomorrow."}""",
            null, "not_sent", plain = mapOf("/computer-sign-in" to MadeUpLife.fixture("computer-sign-in")!!),
            onTool = { tool, _ -> googleStep(tool) },
        ) {
            it.replace("someone wrote in Kit Moreau since this draft was written", "Google refused access")
                .replace("\"wrote\": null", "\"wrote\": null, \"googleAddress\": \"me@example.test\"")
        }
    }

    @Test fun notSentEarlier() = drawn(
        "draft-not-sent-earlier", "His Send failed before the app started again: why, and Try again, from Life's own record.", "Try again", Light, Dark, LargeText,
        draft = THREE,
        more = """"deadline":"2026-12-18T10:00:00.000Z","notSent":{"at":"2026-12-17T09:40:00Z","canRetry":true,"reason":"WhatsApp isn't connected right now","wrote":null}""",
    )

    @Test fun blocked() = drawn(
        "draft-blocked", "Someone wrote before his Send: who and what, Update draft, and Send anyway.", "Send anyway", Light, Dark, LargeText,
        draft = THREE, more = """"blockedBy":{"at":"2026-12-17T09:40:00Z","by":"Kit Moreau","text":"Actually, can we make it nine?"}""",
    )

    @Test fun answers() = drawn(
        "draft-answers", "What he can do with a draft: Send, its other answers, Later with when it comes back, and three quick changes.", "Warmer", Light, Dark, LargeText,
        draft = THREE, more = """"askAgainAt":"2026-12-18T09:00:00Z","edits":["Shorter","Warmer","Ask when"]""",
    )

    /** As the phone's own clock setting writes it. */
    private val nineOnHisClock
        get() = if (DateFormat.is24HourFormat(InstrumentationRegistry.getInstrumentation().targetContext)) "09:00" else "9:00 AM"

    @Test fun toSchedule() = drawn(
        "draft-to-schedule", "A draft that asks to go tomorrow: the day over its answers, and the time on Send.", "Send it at $nineOnHisClock", Light, Dark, LargeText,
        draft = THREE, more = """"sendAt":"2026-12-18T09:00:00.000Z"""",
    )

    @Test fun scheduled() = picture(
        "draft-scheduled", "A card", "He approved it: when it goes, Cancel, and Send now.", Light, Dark, LargeText,
        life = { withDraft(THREE, """"scheduledFor":"2026-12-18T09:00:00.000Z"""", null, state = "scheduled") },
    ) {
        tap(TITLE)
        scrollTo("Send now")
    }

    @Test fun changing() = drawn(
        "draft-changing", "Life changes it on his words: the old draft stands, Send waits, and Stop.", "Stop", Light, LargeText,
        draft = THREE, more = """"revision":{"at":"2026-12-17T09:40:00Z","words":"Shorter","state":"redoing"}""",
    )

    @Test fun discarded() = picture(
        "draft-discarded", "A draft he discarded", "Its page closes at once, its row says it is discarded, and a toast offers Undo for five seconds.", Light, Dark,
        life = { withDraft(THREE, null, null) },
    ) {
        expandDraft()
        scrollTo("Discard")
        tap("Discard")
        see("Undo")
    }

    /** `answer`: he sends it, and Life answers with that fixture. */
    private fun drawn(name: String, shows: String, sees: String, vararg looks: Look, draft: String, more: String? = null, answer: String? = null) =
        picture(name, "A card", shows, *looks, life = { withDraft(draft, more, answer) }) {
            expandDraft()
            if (answer != null) {
                scrollTo("Send it")
                tap("Send it")
            }
            scrollTo(sees)
        }

    /** Draft cards render inline or behind a compact Review/Show full draft gate depending on state. */
    private fun Walk.expandDraft() {
        waitFor("the draft card") { has("Review") || has("Show full draft") || has("Hide") }
        when {
            has("Review") -> tap("Review")
            has("Show full draft") -> tap("Show full draft")
        }
    }

    private fun withDraft(
        draft: String, more: String?, answer: String?, state: String? = null, plain: Map<String, String> = emptyMap(),
        onTool: ((tool: String, body: String) -> Pair<String, Boolean>?)? = null,
        said: (String) -> String = { it },
    ): MadeUpLife {
        val card = MadeUpDay.card(
            "dec_made_up_draft", "09:30", TITLE, "Send this?", "Asked for an answer today.", options = null, recommended = "send",
            draft = Json.parseToJsonElement(draft).jsonObject, more = Json.parseToJsonElement("{${more.orEmpty()}}").jsonObject,
        ).let { if (state == null) it else JsonObject(it + ("state" to JsonPrimitive(state))) }
        val answered = answer?.let { MadeUpLife.fixture("answer_request_for_owner_$it")!!.replace("dec_000000000001", "dec_made_up_draft").let(said) }
        return MadeUpLife(
            mapOf("read_life_conversation" to MadeUpDay.thread(listOf(card)), "read_chat_list" to PAIRED_TO_SEND) +
                listOfNotNull(answered?.let { "answer_request_for_owner" to it }),
            plain = plain,
            onTool = onTool,
        )
    }

    private companion object {
        const val TITLE = "Answer them today"

        /** His chats from a phone that may send, WhatsApp ready. The default list's phone may not, which holds every Send. */
        val PAIRED_TO_SEND = MadeUpLife.fixture("read_chat_list_draft_send")!!
        const val GUESSED = """{"channel":"whatsapp","to":"Kit Moreau","text":"See you at eight"}"""
        const val THREE = """{"channel":"whatsapp","to":"Kit Moreau","bubbles":["On my way","Ten minutes","Want anything from the bakery?"]}"""

        fun message(name: String, ref: String, text: String, at: String) =
            """{"at":"$at:00.000Z","timeZone":"UTC","sender":{"kind":"person","name":"$name","ref":"person:$ref"},"text":"$text"}"""
    }
}
