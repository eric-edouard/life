package com.ericedouard.life.pictures

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.os.SystemClock
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference

class MessagingPictures : Pictures() {
    @Test fun chats() = picture(
        "chats", "Messaging", "His chats, pinned first: pictures, a group, two networks on one person, a draft, muted and unread ones, and what is wrong with a network.",
        Light, Dark, LargeText, Wide, life = ::withChats,
    ) {
        tap("Messaging")
        see("Inês Carvalho")
    }

    @Test fun filtered() = picture(
        "chats-filtered", "Messaging, one network picked", "Telegram picked over the list: its chats alone, whichever network a person wrote on last.",
        Light, LargeText, life = ::withChats,
    ) {
        tap("Messaging")
        see("Inês Carvalho")
        tap("Telegram")
        see("Building 12, second staircase and garage")
    }

    @Test fun nothingOnThatNetwork() = picture("chats-filtered-none", "Messaging, one network picked", "No chat on the network he picked.", life = { life(MadeUpChats.oneChat) }) {
        tap("Messaging")
        see("Marta Lindqvist")
        tap("Telegram")
        see("No chats on Telegram yet")
    }

    @Test fun typing() = picture(
        "chats-typing", "Messaging", "Two of them are typing: by name in a group, without one alone.",
        life = { withChats(MadeUpLife.CHAT_CHANGES to MadeUpChats.typing) },
    ) {
        tap("Messaging")
        see("Rui is typing")
    }

    @Test fun olderChats() = picture("chats-older", "Messaging, scrolled down", "Older chats, a bare number, and the way to the archived ones.", life = ::withChats) {
        tap("Messaging")
        see("Inês Carvalho")
        scrollTo("Archived (1)")
    }

    @Test fun archived() = picture("chats-archived", "Messaging, archived chats", "The chats he archived in Life, on their own page.", life = ::withChats) {
        tap("Messaging")
        see("Inês Carvalho")
        scrollTo("Archived (1)")
        tap("Archived (1)")
        see("Padel on Sundays")
    }

    @Test fun noNetwork() = picture("chats-no-network", "Messaging", "No network connected yet.", Light, Dark, LargeText, life = { life(MadeUpLife.fixture("read_chat_list_no_source")!!) }) {
        tap("Messaging")
        see("Choose an app")
    }

    @Test fun connectFirst() = picture(
        "chats-connect-first", "Messaging, connecting the first app", "From the empty list to the app's own page: what Connect does and how long it takes, said above it.", Light, Dark, LargeText,
        life = { life(MadeUpLife.fixture("read_chat_list_no_source")!!, "read_integrations" to OFFERED) },
    ) {
        tap("Messaging")
        tap("Choose an app")
        tap("LINE")
        see("Life can then read your LINE chats, and send what you approve. Your computer installs what messaging needs first.")
        see("Connect")
        seeNo("Set up")
    }

    @Test fun connectAtComputer() = picture(
        "chats-connect-at-computer", "Messaging, an app only the computer can add", "Its keys are missing: the computer's own step, and no Connect.",
        life = { life(MadeUpLife.fixture("read_chat_list_no_source")!!, "read_integrations" to NEEDS_KEYS) },
    ) {
        tap("Messaging")
        tap("Choose an app")
        tap("LINE")
        see("Set up")
        seeNo("Connect")
    }

    @Test fun connectStarting() = picture(
        "chats-connect-starting", "Messaging, the first app starting", "The install line stays while the computer gets ready.", Light, LargeText,
        life = {
            MadeUpLife(
                mapOf("read_life_conversation" to MadeUpDay.thread, "read_chat_list" to MadeUpLife.fixture("read_chat_list_no_source")!!, "read_integrations" to OFFERED),
                holds = { tool, _ -> tool == "reconnect_messaging_network" },
            )
        },
    ) {
        tap("Messaging")
        tap("Choose an app")
        tap("LINE")
        tap("Connect")
        see("Starting LINE sign-in")
        see("Your computer installs what messaging needs first.")
    }

    @Test fun outOfReach() = picture("chats-out-of-reach", "Messaging", "The computer went out of reach: the chats read last stay.", life = ::withChats) {
        tap("Messaging")
        see("Inês Carvalho")
        loseTheComputer()
        see("Your computer isn’t answering")
        see("Inês Carvalho")
    }

    @Test fun accessMissing() = picture(
        "chats-access-missing", "Messaging", "iMessage can’t be read: what is missing, and the way to allow it.", Light, Dark, LargeText, life = ::withoutAccess,
    ) {
        tap("Messaging")
        see("iMessage needs access")
        see("Allow access")
    }

    @Test fun allowingAccess() = picture(
        "chats-allow-access", "Messaging, allowing access", "The permission’s own step, over his chats. Nothing opens on the computer before he taps.", Light, life = ::withoutAccess,
    ) {
        tap("Messaging")
        tap("Allow access")
        see("Open it on my computer")
    }

    @Test fun chat() = picture(
        "chat", "A chat", "Two people on one chat: a quoted reply, an edit, a deleted message, reactions, a link, a call, days and what is new.",
        Light, Dark, LargeText, Wide, life = { withChats(PAGE to MadeUpChats.martas) },
    ) {
        tap("Messaging")
        tapRow("Marta Lindqvist")
        see("Friday it is")
    }

    @Test fun olderMessages() = picture("chat-start", "A chat, scrolled up", "The first message Life has, and since when.", life = { withChats(PAGE to MadeUpChats.martas) }) {
        tap("Messaging")
        tapRow("Marta Lindqvist")
        scrollUp()
        scrollUp()
        scrollUp()
        see("Start of your iMessage history")
    }

    @Test fun groupChat() = picture("chat-group", "A group", "Faces and names over what each wrote in a row.", Light, Dark, life = { withChats(PAGE to MadeUpChats.familia) }) {
        tap("Messaging")
        tapRow("Família")
        see("And there is no bus back")
    }

    @Test fun addressInAMessage() = picture(
        "chat-address", "A chat with an address", "A street address and a phone number are underlined in his bubble and in hers, the rest of the words are not.",
        Light, Dark, life = { withChats(PAGE to MadeUpChats.withAddress) },
    ) {
        tap("Messaging")
        tapRow("Marta Lindqvist")
        see("Rua das Flores 12")
    }

    @Test fun mergedChat() = picture(
        "chat-person", "One person's chats as one", "WhatsApp and Telegram read as one, with a mark where it changes network.",
        life = { withChats(PAGE to MadeUpChats.inesOnTwo) },
    ) {
        tap("Messaging")
        tapRow("Inês Carvalho")
        see("Did you see the forecast?")
    }

    @Test fun editedMessage() = picture(
        "chat-edited", "An edited message", "Every text it had, and when.",
        life = { withChats(PAGE to MadeUpChats.martas, "read_message_versions" to MadeUpChats.versions) },
    ) {
        tap("Messaging")
        tapRow("Marta Lindqvist")
        tap("Edited")
        see("Version 1")
    }

    @Test fun chatMenu() = picture(
        "chats-menu", "Messaging, a chat held", "What he can do to a chat: read, pin, mute, archive, and how its drafts notify.", Light, Dark, LargeText, life = ::withChats,
    ) {
        tap("Messaging")
        holdRow("Marta Lindqvist")
        see("Only in Life")
    }

    @Test fun chatNotSaved() = picture(
        "chats-not-saved", "Messaging, a mark refused", "He picked how a chat notifies and Life kept the earlier choice: the chat says so.",
        life = { withChats("change_local_chat_state" to """{"marks":[{"scope":"chat:imessage|Marta Lindqvist"}]}""") },
    ) {
        tap("Messaging")
        holdRow("Marta Lindqvist")
        tap("Notifications…")
        tap("Quiet")
        see("Not saved")
    }

    @Test fun chatInfo() = picture(
        "chat-info", "A chat's info", "What Life alone keeps about a chat, for it and for its person.", Light, Dark, LargeText,
        life = { withChats(PAGE to MadeUpChats.martas) },
    ) {
        tap("Messaging")
        tapRow("Marta Lindqvist")
        see("Friday it is")
        tap("iMessage")
        tap("Chat settings")
        see("Notifications for this chat")
    }

    @Test fun hiddenMessages() = picture(
        "chat-hidden", "A chat, hidden messages shown", "A message he hid in Life, dimmed, while he asks to see them.", life = { withChats(PAGE to MadeUpChats.withHidden) },
    ) {
        tap("Messaging")
        tapRow("Marta Lindqvist")
        see("Tuesday then")
        tap("iMessage")
        tap("Chat settings")
        scrollTo("Show hidden messages")
        tap("Show hidden messages")
        back()
        back()
        see("Hidden in Life")
    }

    @Test fun chatOutOfReach() = picture("chat-out-of-reach", "A chat never read", "The computer is out of reach: the last message known, and when the chat opens.", life = ::withChats) {
        tap("Messaging")
        see("Marta Lindqvist")
        loseTheComputer()
        see("Your computer isn’t answering")
        // Beyond the first 6 chats prefetched when Messaging opened.
        scrollTo("Nadia Okafor")
        tapRow("Nadia Okafor")
        see("This chat opens when your computer answers")
    }

    @Test fun aSetWithNoneLanded() = lands(0)

    @Test fun aSetWithOneLanded() = lands(1)

    @Test fun aSetWithTwoLanded() = lands(2)

    @Test fun aSetWithAllLanded() = lands(3)

    /** Case `set-says-sent-once`: Life's own reads of a three-message draft as it sends, up to `count` of them landed. */
    private fun lands(count: Int) {
        val pages = listOf("draft_bubbles", "draft_sending_1", "draft_sending_2", "draft_sent").map { name ->
            // Its messages went just now, as his phone would have them.
            MadeUpLife.fixture("read_messaging_chat_page_$name")!!
                .replace("\"state\": \"unknown\"", "\"state\": \"ready\"")
                .replace(Regex("2026-12-09T12:00:0(\\d)\\.000Z")) { Instant.now().plusSeconds(it.groupValues[1].toLong()).toString() }
                .replace("2026-12-09T11:40:00.000Z", Instant.now().minusSeconds(600).toString())
        }
        val says = ConcurrentHashMap(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_chat_list" to MadeUpLife.fixture("read_chat_list_draft_send")!!,
                PAGE to pages[0],
                "answer_request_for_owner" to MadeUpLife.fixture("answer_request_for_owner_sent")!!,
            ),
        )
        picture(
            "chat-set-$count-of-3-landed", "A three-message draft, sent",
            "$count of 3 landed: every bubble where it stood, and one “Sent”, under the last.",
            Light, Dark, life = { says[PAGE] = pages[0]; MadeUpLife(says) },
        ) {
            tap("Messaging")
            tapRow("Ben")
            tap("Send")
            see("Sent")
            SystemClock.sleep(1_000)
            fun tops() = listOf(topOf("Dinner at 8 tonight?"), topOf("Sent"))
            val stood = tops()
            for (step in 1..count) {
                says[PAGE] = pages[step]
                tell(MadeUpLife.fixture("events_poll_chat_changed_reread")!!)
                SystemClock.sleep(1_500)
                check(countOf("Sent") == 1) { "$step landed: more than one “Sent”" }
                check(tops() == stood) { "$step landed: moved from $stood to ${tops()}" }
            }
        }
    }

    @Test fun draftWaits() = withDraft("waits", "A draft waits: “Message Ben” under it, nothing dashed, the draft's own Send in its row.") { see("Send") }

    @Test fun draftUnderHisOwnWords() = withDraft("own", "He writes his own: the draft fades, its Send is gone, the row says his removes it, and nothing moved.") {
        write("Running ten minutes late")
        see("Sending yours removes this draft")
    }

    @Test fun ownMessageGoing() = overDraft("going", "His own message on its way on a slow connection: it stands in the draft's place, the draft and its row gone.", slowBy = 8_000) {
        waitUntilUnsaid("I'll bring the wine")
    }

    @Test fun ownMessageGoingInTheList() = overDraft("going-list", "Back in Messaging while his own message is on its way: no draft on the chat's row.", slowBy = 8_000) {
        back()
        see("Dinner at 8 tonight?")
        seeNo("Draft")
    }

    @Test fun ownMessageNotSent() = overDraft("not-sent", "His own message did not go: “Not sent” and Try again, and the draft back with its Send.") {
        see("Try again")
        see("I'll bring the wine")
        see("Send")
    }

    @Test fun ownMessageOnItsCard() = picture(
        "chat-draft-own-card", "A draft's card, once his own message took its place", "You answered Kit: his own words, no draft and nothing left to answer.", Light, Dark, LargeText,
        life = { MadeUpLife(mapOf("read_life_conversation" to MadeUpLife.fixture("read_life_conversation_own_message")!!)) },
    ) {
        tap("Ask Kit")
        see("Can’t do Friday")
    }

    @Test fun ownMessageAutomationRefused() = overDraft(
        "automation", "macOS won't let Life use Messages for his own message: why, Allow beside it, Delete and Try again under it.",
        answer = {
            it.replace("someone wrote in Kit Moreau since this draft was written", "Life isn’t allowed to use Messages on your computer")
                .replace("\"wrote\": null", "\"wrote\": null, \"automationTarget\": \"messages\"")
        },
    ) {
        see("Allow")
        see("Try again")
    }

    private fun overDraft(name: String, shows: String, slowBy: Long = 0, answer: (String) -> String = { it }, walk: Walk.() -> Unit) = picture(
        "chat-draft-own-$name", "His own message over a draft", shows, Light, Dark,
        life = {
            MadeUpLife(
                mapOf(
                    "read_life_conversation" to MadeUpDay.thread,
                    "read_chat_list" to MadeUpLife.fixture("read_chat_list_draft_send")!!,
                    "submit_request_for_owner" to MadeUpLife.fixture("submit_request_for_owner_typed")!!,
                    "answer_request_for_owner" to answer(MadeUpLife.fixture("answer_request_for_owner_not_sent")!!),
                    PAGE to MadeUpLife.fixture("read_messaging_chat_page_draft_quick_edits")!!.replace("2026-12-09T11:40:00.000Z", "2026-12-17T09:20:00.000Z"),
                ),
                onTool = { tool, _ -> if (tool == "answer_request_for_owner") SystemClock.sleep(slowBy); null },
            )
        },
    ) {
        tap("Messaging")
        tapRow("Ben")
        see("Perfect, see you there")
        write("Running ten minutes late")
        see("Sending yours removes this draft")
        tapIcon("Send")
        walk()
    }

    @Test fun draftByHandOverHisOwnWords() = withDraft("pencil-over-own", "He was writing his own and tapped a faded message: it is in the dashed composer, his own words waiting.") {
        write("Running ten minutes late")
        see("Sending yours removes this draft")
        tap("I'll bring the wine")
        see("Editing message 2 of 3")
        tapIcon("Stop editing")
        see("Running ten minutes late")
        tap("I'll bring the wine")
        see("Editing message 2 of 3")
    }

    @Test fun draftByHand() = withDraft("pencil", "The pencil: the composer is dashed, holds one message of the draft, a tick and ✕, no send arrow.") {
        tapIcon("Edit draft")
        seeIcon("Save draft")
        seeIcon("Stop editing")
    }

    @Test fun draftByWords() = withDraft("sparkle", "The sparkle: dashed, what Life should change, a sparkle for its key and ✕, no send arrow.") {
        tapIcon("Ask Life to change it")
        seeIcon("Stop editing")
        write("Say I bring dessert too")
        see("Life changes the draft")
    }

    @Test fun draftGuessed() = guessed("", "Life only guesses who the draft goes to: why, Check who, and Send held until he says.", Light, Dark, LargeText) {
        see("Check who")
    }

    /** Regression case `guessed-recipient-has-a-way`: no chat change tells of his answer, so the chat reads again as he comes back. */
    @Test fun draftGuessedThenConfirmed() = guessed("-confirmed", "He said who it is and came back: the draft as it was, Send there, and nothing sent.", Light) {
        answerWho("Yes", "this-is")
        see("Send")
    }

    /** The same case, his answer "I don't care": Life still guesses and asks no more, so Send names the guess. */
    @Test fun draftGuessedThenDeclined() = guessed("-declined", "He doesn't care who it is: no question left, Send names the guess, and nothing sent.", Light, Dark, LargeText) {
        answerWho("I don't care", "not-relevant")
        see("Send to ~ ")
    }

    private fun Walk.answerWho(words: String, option: String) {
        tap("Check who")
        see("Is +33600000001 the watchmaker?")
        tap(words)
        see("Perfect, see you there")
        waitUntilUnsaid("Check who")
        check(answers.size == 1 && "person:inf_kit" in answers.single() && option in answers.single()) { "More than who it is was answered: $answers" }
    }

    private fun guessed(name: String, shows: String, vararg looks: Look, walk: Walk.() -> Unit) = picture(
        "chat-draft-guessed$name", "A chat, a draft in it", shows, *looks, life = { guessedChat() },
    ) {
        tap("Messaging")
        tapRow("Ben")
        walk()
    }

    private fun guessedChat(): MadeUpLife {
        val page = MadeUpLife.fixture("read_messaging_chat_page_draft_quick_edits")!!.replace("2026-12-09T11:40:00.000Z", "2026-12-17T09:20:00.000Z")
        val answer = AtomicReference<String?>()
        fun item(ref: String, more: JsonObject) = MadeUpDay.card(
            ref, "09:30", "Reply to Ben", "Send this?", "Reply to Ben", options = null, recommended = "send", more = more,
        )
        fun draft(vararg confirm: JsonObject) = item("dec_000000000001", buildJsonObject { putJsonArray("confirm") { confirm.forEach { add(it) } } })
        return MadeUpLife(
            mapOf("read_chat_list" to MadeUpLife.fixture("read_chat_list_draft_send")!!),
            onRead = { MadeUpDay.thread(if (answer.get() == null) listOf(item("person:inf_kit", MadeUpDay.guess), draft(MadeUpDay.guess)) else listOf(draft())) },
            onTool = { tool, body ->
                when (tool) {
                    PAGE -> (if (answer.get() == "this-is") page else page.replace("\"isRecipientGuessed\": false", "\"isRecipientGuessed\": true")) to false
                    "answer_request_for_owner" -> {
                        val said = if ("not-relevant" in body) "not-relevant" else "this-is"
                        answer.set(said)
                        MadeUpDay.GUESS_ANSWERED.replace("this-is", said) to false
                    }
                    else -> null
                }
            },
        )
    }

    private fun withDraft(name: String, shows: String, walk: Walk.() -> Unit) = picture(
        "chat-draft-$name", "A chat, a draft in it", shows, Light, Dark, LargeText,
        life = {
            life(
                MadeUpLife.fixture("read_chat_list_draft_send")!!,
                PAGE to MadeUpLife.fixture("read_messaging_chat_page_draft_quick_edits")!!.replace("2026-12-09T11:40:00.000Z", "2026-12-17T09:20:00.000Z"),
            )
        },
    ) {
        tap("Messaging")
        tapRow("Ben")
        see("Perfect, see you there")
        walk()
    }

    private fun withChats(vararg more: Pair<String, String>) = life(
        MadeUpChats.list, MadeUpLife.ARCHIVED_CHATS to MadeUpChats.archived, "read_people_and_organization_pictures" to MadeUpChats.pictures, *more,
    )

    private fun withoutAccess() = life(
        MadeUpChats.list.replace(""""source":"instagram","label":"Instagram"""", """"source":"imessage","label":"iMessage""""),
        "read_integrations" to """[{"id":"source:imessage","name":"iMessage","group":"messaging","state":"waiting_on_user","requirements":[{"kind":"permission","check":"full_disk_access","done":false}]}]""",
    )

    private fun life(chats: String, vararg more: Pair<String, String>) =
        MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread, "read_chat_list" to chats) + more)
}

private const val PAGE = "read_messaging_chat_page"
private const val OFFERED =
    """[{"id":"network:line","name":"LINE","group":"messaging","requirements":[],"state":"off","setup":"offered","canAddFromPhone":true}]"""
private const val NEEDS_KEYS =
    """[{"id":"network:line","name":"LINE","group":"messaging","requirements":[],"state":"off","setup":"needs_keys"}]"""

/** Nobody here exists. */
internal object MadeUpChats {
    private val INES = "a".repeat(32)
    private val THEO = "b".repeat(32)
    private val BAKERY = "c".repeat(32)

    val list = list(
        archivedCount = 1,
        chat("Inês Carvalho", "09:31", "Perfect, 13:30 at Café Moinho. I’ll book the table outside if the rain waits", picture = one(INES), pinned = 1, unread = 2, networks = listOf("whatsapp", "telegram")),
        chat("Família", "09:12", "Who picks up Theo from swimming tonight?", from = "Rui", isGroup = true, picture = stack(INES, THEO, more = 2), pinned = 2, unread = 14),
        chat("Marta Lindqvist", "08:55", "Friday between 9 and 11, will you be home?", draft = "Yes, I’m home until noon. The boiler is in the kitchen, second door", network = "imessage"),
        chat("Oficina Azul", "2026-12-16T17:20", "Voice message", kind = "voice", isOrganization = true),
        chat("Padaria do Largo", "2026-12-16T09:05", "Your order is ready", isOrganization = true, picture = one(BAKERY), network = "messenger", isMarkedUnread = true),
        chat("Theo", "2026-12-15T20:44", "Photo", kind = "photo", isFromMe = true, picture = one(THEO)),
        chat("Building 12, second staircase and garage", "2026-12-14T11:00", "The lift is repaired, thank you all for your patience", from = "Álvaro", isGroup = true, unread = 1204, isMuted = true, network = "telegram"),
        chat("Nadia Okafor", "2026-12-12T18:30", "Thanks!", network = "linkedin", isFromMe = true),
        chat("+351 900 000 001", "2026-12-08T10:12", "Your parcel arrives tomorrow", network = "whatsapp"),
        chat("Yuki", "2026-11-30T08:00", "See you in spring 🌸", network = "line"),
        chat("Studio Norte", "2025-12-20T08:00", "Happy holidays from all of us", network = "instagram", isOrganization = true),
    )

    val martas = page(
        "Marta Lindqvist",
        message("Hello, it’s Marta from the boiler company", "2026-12-15T15:02"),
        message("The part is here. Details: https://example.com/boilers/part-12", "2026-12-15T15:03"),
        message("Great, thank you", "2026-12-15T15:20", from = null, delivery = "read") { reaction("👍", "Marta") },
        message("I could come on Thursday", "2026-12-16T11:40") { putJsonObject("deleted") { put("at", "2026-12-16T11:42:00.000Z") } },
        message("", "2026-12-16T12:05", kind = "call") { putJsonObject("call") { put("missed", true) } },
        message("Friday would suit me better", "2026-12-16T18:20", from = null, delivery = "read") { putJsonObject("edited") { put("at", "2026-12-16T18:21:00.000Z") } },
        message("Friday it is", "2026-12-17T08:54") { quote(6, "You", "Friday would suit me better") },
        message("Friday between 9 and 11, will you be home?", "2026-12-17T08:55"),
        network = "imessage", isStart = true, mine = 7,
    )

    val withAddress = page(
        "Marta Lindqvist",
        message("Where should I come on Friday?", "2026-12-17T08:30"),
        message("Rua das Flores 12, Porto, second door. Ring twice", "2026-12-17T08:31", from = null, delivery = "read") { addresses("Rua das Flores 12, Porto") },
        message("Our workshop is at 12 rue des Tilleuls, 69002 Lyon. Or call +33 6 12 34 56 78 before 9", "2026-12-17T08:33") { addresses("12 rue des Tilleuls, 69002 Lyon") },
        network = "imessage", isStart = true, mine = 3,
    )

    val withHidden = page(
        "Marta Lindqvist",
        message("Monday or Tuesday?", "2026-12-17T08:30"),
        message("Wrong chat, sorry", "2026-12-17T08:31") { put("hidden", true) },
        message("Tuesday then", "2026-12-17T08:33", from = null, delivery = "read"),
        network = "imessage", isStart = true, mine = 3,
    )

    val familia = page(
        "Família",
        message("Theo has swimming until six today", "2026-12-17T08:40", from = "Inês Carvalho", picture = INES),
        message("And there is no bus back", "2026-12-17T08:41", from = "Inês Carvalho", picture = INES),
        message("I’m in a meeting until half past five, so I can be there at six if nobody is nearer", "2026-12-17T09:02", from = null, delivery = "delivered"),
        message("", "2026-12-17T09:05", from = "Theo", kind = "photo", picture = THEO) { putJsonArray("files") { addJsonObject { put("kind", "photo") } } },
        message("Who picks up Theo from swimming tonight?", "2026-12-17T09:12", from = "Rui"),
        network = "whatsapp", isGroup = true, mine = 4,
    )

    val inesOnTwo = page(
        "Inês Carvalho",
        message("Did you see the forecast?", "2026-12-17T08:30", from = "Inês Carvalho", network = "telegram"),
        message("Rain until noon, then sun", "2026-12-17T08:31", from = null, delivery = "read", network = "telegram"),
        message("Lunch then? 13:30?", "2026-12-17T09:20", from = null, delivery = "read"),
        message("Perfect, 13:30 at Café Moinho. I’ll book the table outside if the rain waits", "2026-12-17T09:31", from = "Inês Carvalho"),
        network = "whatsapp", networks = listOf("whatsapp", "telegram"), mine = 4,
    )

    val versions = buildJsonObject {
        putJsonArray("versions") {
            for ((at, text) in listOf("2026-12-16T18:20:00.000Z" to "Thursday would suit me better", "2026-12-16T18:21:00.000Z" to "Friday would suit me better")) addJsonObject {
                put("at", at)
                put("text", text)
            }
        }
    }.toString()

    /** `messages` oldest first, numbered from 1; he had read up to `mine`. */
    private fun page(
        name: String, vararg messages: (Int, String) -> JsonObject, network: String, mine: Int, isGroup: Boolean = false, isStart: Boolean = false,
        networks: List<String>? = null,
    ) = buildJsonObject {
        putJsonObject("chat") {
            put("ref", if (networks == null) "chat:$network|$name" else null)
            put("person", if (networks == null) null else "person:$name")
            put("name", name)
            put("isGroup", isGroup)
            put("members", if (isGroup) 5 else 2)
            if (!isGroup) putJsonObject("personNotify") {
                put("person", "person:$name")
                put("notify", "quiet")
            }
            if (networks != null) putJsonArray("merged") {
                networks.forEach { source ->
                    addJsonObject {
                        put("ref", "chat:$source|$name")
                        putJsonObject("last") {
                            put("id", "msg:$source|$name/1")
                            put("at", "2026-12-17T09:31:00.000Z")
                        }
                    }
                }
            }
        }
        put("messages", JsonArray(messages.mapIndexed { index, message -> message(index + 1, name) }.reversed()))
        put("earlier", JsonNull)
        put("later", JsonNull)
        put("isStart", isStart)
        putJsonObject("readThrough") { put("mine", "msg:$mine") }
    }.toString()

    /** `from` null: his own; else its writer, the chat's own name by default. */
    private fun message(
        words: String, at: String, from: String? = "", kind: String = "text", delivery: String? = null, picture: String? = null, network: String? = null,
        more: JsonObjectBuilder.() -> Unit = {},
    ) = { number: Int, chat: String ->
        buildJsonObject {
            put("id", "msg:$number")
            put("chat", "chat:${network ?: if (chat == "Marta Lindqvist") "imessage" else "whatsapp"}|$chat")
            put("at", "$at:00.000Z")
            put("fromMe", from == null)
            if (from != null) putJsonObject("sender") {
                put("name", from.ifEmpty { chat })
                if (picture != null) put("picture", one(picture))
            }
            put("kind", kind)
            put("text", words)
            put("delivery", delivery)
            more()
        }
    }

    private fun JsonObjectBuilder.addresses(vararg written: String) = putJsonArray("addresses") { written.forEach { add(JsonPrimitive(it)) } }

    private fun JsonObjectBuilder.reaction(key: String, from: String) = putJsonArray("reactions") {
        addJsonObject {
            put("key", key)
            putJsonArray("names") { add(JsonPrimitive(from)) }
        }
    }

    private fun JsonObjectBuilder.quote(number: Int, sender: String, words: String) = putJsonObject("replyTo") {
        put("id", "msg:$number")
        put("senderName", sender)
        put("preview", words)
    }

    val oneChat = list(archivedCount = 0, chat("Marta Lindqvist", "08:55", "Friday between 9 and 11, will you be home?"))

    val typing = buildJsonObject {
        put("cursor", "made-up")
        putJsonArray("events") {
            for ((chat, name) in listOf("chat:whatsapp|Família" to "Rui", "chat:telegram|Inês Carvalho" to "Inês")) addJsonObject {
                putJsonObject("data") {
                    put("chat", chat)
                    put("changes", JsonArray(listOf(JsonPrimitive("typing"))))
                    put("typing", JsonArray(listOf(JsonPrimitive(name))))
                }
            }
        }
    }.toString()

    val archived = list(archivedCount = 1, chat("Padel on Sundays", "2026-12-06T21:10", "Court 3 at ten?", from = "Bruno", isGroup = true))

    val pictures = buildJsonObject {
        putJsonArray("missing") {}
        putJsonArray("pictures") {
            listOf(INES to (0xFFE2A76F to 0xFF7A3B69), THEO to (0xFF6FB7E2 to 0xFF1F4E5F), BAKERY to (0xFFF0D9A8 to 0xFFB5651D)).forEach { (id, colours) ->
                addJsonObject {
                    put("id", id)
                    put("mime", "image/jpeg")
                    put("data", drawn(colours.first.toInt(), colours.second.toInt()))
                }
            }
        }
    }.toString()

    private fun drawn(from: Int, to: Int): String {
        val picture = Bitmap.createBitmap(216, 216, Bitmap.Config.ARGB_8888)
        Canvas(picture).apply {
            drawPaint(Paint().apply { shader = LinearGradient(0f, 0f, 216f, 216f, from, to, Shader.TileMode.CLAMP) })
            val light = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(180, 255, 255, 255) }
            drawCircle(108f, 86f, 38f, light)
            drawCircle(108f, 206f, 76f, light)
        }
        return Base64.getEncoder().encodeToString(ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray())
    }

    private fun one(id: String) = buildJsonObject { put("id", id) }
    private fun stack(vararg ids: String, more: Int) = buildJsonObject {
        put("stack", JsonArray(ids.map(::JsonPrimitive)))
        put("more", more)
    }

    private fun list(archivedCount: Int, vararg chats: JsonObject) = buildJsonObject {
        put("version", "made-up")
        put("chats", JsonArray(chats.toList()))
        put("earlier", JsonNull)
        put("unreadChats", 3)
        put("archivedCount", archivedCount)
        putJsonArray("networkReach") {
            for ((source, label, state) in listOf(
                Triple("whatsapp", "WhatsApp", "ready"), Triple("telegram", "Telegram", "ready"), Triple("instagram", "Instagram", "signed_out"),
                Triple("linkedin", "LinkedIn", "ready"),
            )) addJsonObject {
                put("source", source)
                put("label", label)
                put("state", state)
                put("reads", state == "signed_out")
            }
        }
    }.toString()

    /** `at`: an hour of the made-up day, or another day's. */
    private fun chat(
        name: String, at: String, words: String, from: String? = null, kind: String = "text", isFromMe: Boolean = false, isGroup: Boolean = false,
        isOrganization: Boolean = false, picture: JsonObject? = null, pinned: Int? = null, unread: Int = 0, isMarkedUnread: Boolean = false,
        isMuted: Boolean = false, draft: String? = null, network: String = "whatsapp", networks: List<String>? = null,
    ) = buildJsonObject {
        val moment = if ('T' in at) "$at:00.000Z" else "2026-12-17T$at:00.000Z"
        put("ref", if (networks == null) "chat:$network|$name" else null)
        put("person", if (networks == null) null else "person:$name")
        put("source", networks?.first() ?: network)
        put("name", name)
        put("partyKind", if (isGroup) null else if (isOrganization) "organization" else "person")
        put("picture", picture ?: JsonNull)
        put("isGroup", isGroup)
        put("unread", unread)
        putJsonObject("last") {
            put("id", "msg:$network|$name/1")
            put("at", moment)
            put("fromMe", isFromMe)
            put("kind", kind)
            put("preview", words)
            put("senderName", from)
        }
        putJsonObject("marks") {
            put("pinned", pinned)
            put("mutedUntil", if (isMuted) "always" else null)
            put("markedUnread", isMarkedUnread)
        }
        if (networks != null) putJsonArray("merged") {
            networks.forEachIndexed { index, source ->
                addJsonObject {
                    put("ref", "chat:$source|$name")
                    putJsonObject("last") {
                        put("id", "msg:$source|$name/1")
                        put("at", if (index == 0) moment else "2026-12-10T08:00:00.000Z")
                    }
                }
            }
        }
        if (draft != null) putJsonObject("draft") { put("preview", draft); put("requestForOwner", "dec_000000000001") }
    }
}
