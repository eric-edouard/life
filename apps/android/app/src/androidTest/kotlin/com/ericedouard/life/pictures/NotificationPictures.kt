package com.ericedouard.life.pictures

import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.Store
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.ThreadPage
import com.ericedouard.life.connector.parseThread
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
        see("Back tomorrow")
    }

    private fun shade(name: String, shows: String, ref: String, walk: Walk.() -> Unit) {
        val asks = marked(ref)
        val later = """{"ref":"$ref","kind":"agent question","changed":{"answer":"later","until":"2026-12-18T09:00:00Z"}}"""
        shell("pm grant com.ericedouard.life android.permission.POST_NOTIFICATIONS")
        at(name, "Notifications", shows, "", life = { MadeUpLife(mapOf("read_life_conversation" to asks, "answer_request_for_owner" to later)) }) {
            see("Settings")
            val store = Store.of(InstrumentationRegistry.getInstrumentation().targetContext)
            val pairingId = store.pairing.load()!!.pairingId
            // The first look is the baseline.
            store.cardsTold.notify(pairingId, ThreadPage(emptyList()))
            store.cardsTold.notify(pairingId, LifeAPI.parseThread(asks))
            openShade()
            walk()
        }
    }

    /** The made-up thread, where Life lets the card `ref` notify. */
    private fun marked(ref: String): String {
        val thread = Json.parseToJsonElement(MadeUpDay.thread).jsonObject
        val items = thread.getValue("items").jsonArray.map { it.jsonObject }
            .map { if (it["ref"] == JsonPrimitive(ref)) JsonObject(it + ("pushLevel" to JsonPrimitive("active"))) else it }
        return JsonObject(thread + ("items" to JsonArray(items))).toString()
    }

    @After fun closeShade() = shell("cmd statusbar collapse")

    private fun shell(command: String) = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(command).close()
}
