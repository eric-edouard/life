package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import java.time.Instant
import org.junit.Test

class PhoneAndComputerPictures : Pictures() {
    @Test fun phone() = at("settings-phone", "Settings, Phone", "The appearance with its picture, then haptics.", "phone", Light, Dark, Wide) { see("Appearance") }

    @Test fun phoneMore() = at("settings-phone-more", "Settings, Text and messaging", "Text, permissions and the rest.", "phone") {
        tap("Text and messaging")
        see("Permissions")
    }

    @Test fun permissions() = at("settings-permissions", "Settings, Permissions", "What Android lets Life use, each with its way to allow it.", "permissions") { see("Nearby devices") }

    @Test fun textAndSpacing() = at("settings-text", "Settings, Text size and spacing", "A live example, then each kind of text.", "phone", Light, Dark, LargeText) {
        tap("Text and messaging")
        tap("Text size and spacing")
        see("Greeting")
    }

    @Test fun textPart() = at("settings-text-answers", "Settings, Text size and spacing, Answers", "One kind of text: its size, weight and spacing.", "phone") {
        tap("Text and messaging")
        tap("Text size and spacing")
        tap("Answers")
        see("Weight")
    }

    @Test fun wording() = at("settings-wording", "Settings, notification wording", "Each kind of notification with its words.", "phone.notificationWording") { see("Android") }

    @Test fun computer() = at("settings-computer", "Settings, Computer", "Awake and unlocked, Sleep now, then its settings.", "computer", Light, Dark, LargeText, Wide) { see("Awake and unlocked") }

    @Test fun sleepNow() = at("settings-sleep-now", "Settings, Computer, Sleep now", "The question before the computer sleeps.", "computer") {
        tap("Sleep now")
        see("Put your computer to sleep?")
    }

    @Test fun computerSleep() = at("settings-computer-sleep", "Settings, Computer sleep", "When it can sleep, and an example day.", "host.neverSleep", Light, Dark, LargeText) { see("When can it sleep?") }

    @Test fun connection() = at(
        "settings-connection", "Settings, Connection", "Each half works, its address, and what waits to be sent.", "connector", Light, Dark, LargeText, life = ::reached,
    ) { see("Checked just now") }

    @Test fun connectionLost() = at("settings-connection-lost", "Settings, Connection, computer out of reach", "The line the check stopped at, and why.", "connector", life = ::reached) {
        see("Checked just now")
        loseTheComputer()
        // With no tap: the thread's own reads find out, half a minute apart, and the page asks again.
        see("Your computer did not answer. It may be asleep", within = 60_000)
    }

    @Test fun connectionCode() = at("settings-connection-code", "Settings, Connection, a pairing code", "The assistant's address, then a code with the time it has left.", "connector", life = ::reached) {
        see("Checked just now")
        scrollTo("Get a pairing code")
        tap("Get a pairing code")
        scrollTo("Get a new code")
    }

    /** Paired with both halves, and a code that lasts five minutes. */
    private fun reached() = MadeUpLife(
        says = mapOf(
            "read_life_conversation" to MadeUpDay.thread,
            "mint_pairing_code" to """{"code":"ABC234","expiresAt":"${Instant.now().plusSeconds(300)}"}""",
        ),
        voice = mapOf("/switches" to "{}"),
    )

    @Test fun setup() = at("settings-setup", "Settings, Computer setup", "The steps left at the computer.", "computer") {
        tap("Connection and setup")
        tap("Computer setup")
        see("These steps finish")
    }
}
