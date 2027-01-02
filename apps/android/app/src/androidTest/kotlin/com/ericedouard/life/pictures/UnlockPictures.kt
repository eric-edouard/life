package com.ericedouard.life.pictures

import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.Store
import com.ericedouard.life.onboarding.SetupPage
import com.ericedouard.life.onboarding.SetupRecord
import com.ericedouard.life.onboarding.SetupWalkCursor
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.signin.PhoneBiometry
import com.ericedouard.life.unlock.UnlockStore
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Before
import org.junit.Test

/** A phone that doesn't keep the computer's password, as a new one doesn't: the card and setup ask for it. */
class UnlockPictures : Pictures() {
    private val store get() = Store.of(InstrumentationRegistry.getInstrumentation().targetContext)
    private val biometry = UnlockStore::class.java.getDeclaredField("biometry").apply { isAccessible = true }
    private var real: Any? = null

    /** The emulator has no finger enrolled, which would leave nothing to set up. */
    @Before fun hasBiometrics() {
        real = biometry.get(store.unlockStore)
        biometry.set(store.unlockStore, { PhoneBiometry(available = true) })
    }

    @After fun realBiometrics() = biometry.set(store.unlockStore, real)

    @Test fun card() = picture(
        "unlock-card", "An unlock card", "Under Unlock, that this phone has to be set up first, as soon as the card shows.",
        Look.Light, Look.Dark, Look.LargeText, life = ::life,
    ) {
        tap(TITLE)
        see(LINE)
    }

    /** The tap asks for the password over the card; left, nothing was sent and nothing moved. */
    @Test fun cardTappedThenLeft() {
        picture("unlock-card-tapped", "Unlock from phone", "The tap on the card's Unlock asks for the computer's password.", life = ::life) {
            tap(TITLE)
            val height = heightOf(LINE)
            tap("Unlock")
            see("Unlock from phone")
            tapIcon("Back")
            see(LINE)
            check(heightOf(LINE) == height) { "The card moved" }
            check(answers.isEmpty()) { "It answered without unlocking" }
            tap("Unlock")
            see("Unlock from phone")
        }
    }

    @Test fun setup() = picture(
        "setup-unlock", "Setup, Unlock", "Setup asks a new phone for the computer's password, or leaves it for later.",
        Look.Light, Look.Dark, Look.LargeText,
        life = {
            store.setup.record = SetupRecord(isBegun = true, isOpen = true)
            life()
        },
        // All else left for later, so it comes whether the computer's settings are read before setup shows or after.
        cursor = SetupWalkCursor(page = SetupPage.Unlock.id, laterPages = (SetupPage.phonePages - SetupPage.Unlock).map { it.id }),
    ) {
        scrollTo("Set up Unlock")
        // Its page shows over setup, and Back comes back to it.
        tap("Set up Unlock")
        see("Unlock from phone")
        tapIcon("Back")
        scrollTo("Not now")
    }

    private fun life(): MadeUpLife {
        val settings = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val rows = settings.getValue("settings").jsonArray.map {
            if (it.jsonObject["key"] == JsonPrimitive(SettingsMap.UNLOCK_FROM_PHONE)) JsonObject(it.jsonObject + ("value" to JsonPrimitive(true))) else it
        }
        val unlock = JsonObject(MadeUpDay.option("unlock", "Unlock") + mapOf("unlocksHost" to JsonPrimitive(true), "verifiesOwner" to JsonPrimitive(true)))
        val card = MadeUpDay.card(
            "dec_made_up_unlock", "09:30", TITLE, "Unlock your computer?", "Your agent is waiting for it.",
            options = listOf(unlock, MadeUpDay.option("no", "Not now")), recommended = "unlock",
        )
        return MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread(listOf(card)),
                "read_settings" to JsonObject(
                    settings + mapOf("settings" to JsonArray(rows), "hostUnlock" to buildJsonObject { put("isLocked", true) }),
                ).toString(),
            ),
        )
    }

    private companion object {
        const val TITLE = "Unlock your computer"
        const val LINE = "Set up Unlock on this phone first"
    }
}
