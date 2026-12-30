package com.ericedouard.life.pictures

import android.app.NotificationManager
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.Store
import com.ericedouard.life.answers.PushLevel
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.messaging.ChatNotificationMessage
import com.ericedouard.life.messaging.ChatNotificationPayload
import com.ericedouard.life.pendant.SystemPendantNotices
import com.ericedouard.life.thread.ThreadPage
import com.ericedouard.life.thread.parseThread
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Test

/** The real shade, over Settings: his thread in front would tell its cards itself. */
class NotificationPictures : Pictures() {
    @Test fun draft() = shade("notification-draft", "A message Life drafted, whole, with Send and Later.", "dec_made_up_lunch") { see("Draft for Inês") }

    @Test fun question() = shade("notification-question", "A question, with its own answers and Later.", "dec_made_up_boiler") { see("I’ll be home") }

    /** The button's whole way: Android's shade, the app, the made-up Life, and the shade again. */
    @Test fun later() = shade("notification-later", "Later was tapped: when the card comes back, in its notification’s place.", "dec_made_up_boiler") {
        tap("Later")
        see("Back Fri 18 Dec")
    }

    /** The banner itself, over the app: it cuts the message to one line, so it offers no answer. */
    @Test fun banner() = shade("notification-banner", "An urgent draft pops up: one line of it, and no button at all.", "dec_made_up_lunch", "time-sensitive", opens = false) {
        see("Draft for Inês")
        for (button in listOf("Send", "Later")) seeNo(button)
    }

    /** A reminder he set, at its time: the same Done and Later as under it in the thread. */
    @Test fun reminder() = shadeOf("notification-reminder", "A reminder he set, at its time, with Done, Later and Reply.", REMINDER, "") {
        see("Vitamins")
        see("Done")
    }

    @Test fun reminderInTheThread() = picture("thread-reminder", "Life", "A reminder in the thread: its words, then Done and Later.", Look.Light, Look.Dark,
        life = { MadeUpLife(mapOf("read_life_conversation" to REMINDER)) },
    ) { see("Later") }

    @Test fun chatPerson() = chat("notification-chat-person", "A message from one person: whose chat and which app, then the message.", isGroup = false,
        ChatNotificationMessage(id = "m1", at = "2026-12-17T08:40:00Z", senderName = "Nora", text = "See you at 8")) { see("Nora on WhatsApp"); seeNo("Nora") }

    @Test fun chatGroup() = chat("notification-chat-group", "A group’s message: the group and its app, then who wrote.", isGroup = true,
        ChatNotificationMessage(id = "m1", at = "2026-12-17T08:30:00Z", senderName = "Ada", text = "Did anyone book the ferry?"),
        ChatNotificationMessage(id = "m2", at = "2026-12-17T08:40:00Z", senderName = "Ben", text = "Can you call me?")) { see("Lake House on WhatsApp") }

    private fun chat(name: String, shows: String, isGroup: Boolean, vararg messages: ChatNotificationMessage, walk: Walk.() -> Unit) {
        shell("pm grant com.ericedouard.life android.permission.POST_NOTIFICATIONS")
        at(name, "Notifications", shows, "", life = { MadeUpLife() }) {
            see("Settings")
            Store.of(InstrumentationRegistry.getInstrumentation().targetContext).chatNotices.post(
                ChatNotificationPayload(canSend = true, chatRef = "chat:whatsapp|made-up", isGroup = isGroup, messages = messages.toList(),
                    name = if (isGroup) "Lake House" else "Nora", networkLabel = "WhatsApp", pushId = "0123456789abcdef", source = "whatsapp", unreadNewCount = 1),
                PushLevel.ACTIVE, silent = false)
            openShade()
            walk()
        }
    }

    @Test fun pressReceipt() {
        shell("pm grant com.ericedouard.life android.permission.POST_NOTIFICATIONS")
        at("notification-press", "Notifications", "Pendant button pressed receipt in Android's shade.", "", Look.Light, Look.Dark) {
            shell("cmd statusbar collapse")
            see("Settings")
            SystemPendantNotices(InstrumentationRegistry.getInstrumentation().targetContext).pressed(isPaused = false)
            openShade()
            see("Pendant button pressed")
            seeNo("On it")
        }
    }

    private fun shade(name: String, shows: String, ref: String, level: String = "active", opens: Boolean = true, walk: Walk.() -> Unit) =
        shadeOf(name, shows, marked(ref, level), """{"ref":"$ref","kind":"agent question","changed":{"answer":"later","until":"2026-12-18T09:00:00Z"}}""", opens, walk)

    private fun shadeOf(name: String, shows: String, asks: String, later: String, opens: Boolean = true, walk: Walk.() -> Unit) {
        shell("pm grant com.ericedouard.life android.permission.POST_NOTIFICATIONS")
        at(name, "Notifications", shows, "", life = { MadeUpLife(mapOf("read_life_conversation" to asks, "answer_request_for_owner" to later)) }) {
            see("Settings")
            val store = Store.of(InstrumentationRegistry.getInstrumentation().targetContext)
            val pairingId = store.pairing.load()!!.pairingId
            // The first look is the baseline.
            store.cardsTold.notify(pairingId, ThreadPage(emptyList()))
            store.told.notify(pairingId, ThreadPage(emptyList()))
            LifeAPI.parseThread(asks).let {
                store.cardsTold.notify(pairingId, it)
                // Its answers would fill the shade.
                store.told.notify(pairingId, ThreadPage(it.entries.filter { entry -> entry.reminder != null }))
            }
            if (opens) openShade()
            walk()
        }
    }

    /** The made-up thread, where Life lets the card `ref` notify. */
    private fun marked(ref: String, level: String): String {
        val thread = Json.parseToJsonElement(MadeUpDay.thread).jsonObject
        val items = thread.getValue("items").jsonArray.map { it.jsonObject }
            .map { if (it["ref"] == JsonPrimitive(ref)) JsonObject(it + ("pushLevel" to JsonPrimitive(level))) else it }
        return JsonObject(thread + ("items" to JsonArray(items))).toString()
    }

    private companion object {
        val REMINDER = MadeUpDay.thread(listOf(JsonObject(
            MadeUpDay.turn(1, "09:40", "", "Vitamins\nWith food.") - "words" + ("reminder" to Json.parseToJsonElement(
                """{"id":"rem_made_up","revision":1,"ring":1,"state":"waiting","title":"Vitamins"}""",
            )),
        )))
    }

    @After fun closeShade() {
        shell("cmd statusbar collapse")
        InstrumentationRegistry.getInstrumentation().targetContext.getSystemService(NotificationManager::class.java).cancelAll()
    }

    private fun shell(command: String) = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(command).close()
}
