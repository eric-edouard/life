package com.ericedouard.life.pictures

import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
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

    /** Refused, as the switch in Android's settings leaves it. */
    @Test fun fullScreenAlarmsOff() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        fun set(mode: String) =
            UiDevice.getInstance(instrumentation).executeShellCommand("appops set ${instrumentation.targetContext.packageName} USE_FULL_SCREEN_INTENT $mode")
        set("deny")
        try {
            at("settings-full-screen-alarms-off", "Settings, Permissions, full-screen alarms off", "What is off and what it does, with Allow.", "permissions", Light, Dark, LargeText) {
                scrollTo("Full-screen alarms")
            }
        } finally {
            set("default")
        }
    }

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

    @Test fun wording() = at("settings-wording", "Settings, notification wording", "Each kind of notification with its words.", "phone.notificationWording") { see("Answer ready") }

    @Test fun computer() = at("settings-computer", "Settings, Computer", "Awake and unlocked, Sleep now, then its settings.", "computer", Light, Dark, LargeText, Wide) { see("Awake and unlocked") }

    @Test fun sleepNow() = at("settings-sleep-now", "Settings, Computer, Sleep now", "The question before the computer sleeps.", "computer") {
        tap("Sleep now")
        see("Put your computer to sleep?")
    }

    @Test fun computerSleep() = at("settings-computer-sleep", "Settings, Computer sleep", "When it can sleep, and an example day.", "host.neverSleep", Light, Dark, LargeText) { see("When can it sleep?") }

    @Test fun rememberedScreen() = at(
        "settings-remembered-screen", "Settings, Remember the screen", "Today as marks, what the last hour would take, and the apps.", "screen.remembersWords", Light, Dark, LargeText,
        life = { MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread, "read_screen_words_today" to screenToday())) },
    ) {
        see("Forget recent screen")
        tap("Last hour")
        see("Tyres for a 28 inch wheel")
    }

    /** A made-up day that ends now. */
    private fun screenToday(): String {
        val seen = listOf(
            Triple(4, "Safari", "Tyres for a 28 inch wheel"), Triple(9, "Mail", "Invoice from the garage"),
            Triple(35, "Notes", "Hallway"), Triple(140, "Safari", "Train times to the lake"), Triple(320, "Mail", "Keys for Saturday"),
        )
        val now = Instant.now()
        val marks = seen.joinToString(",") { (ago, app, title) ->
            """{"app":"$app","appName":"$app","at":"${now.minusSeconds(ago * 60L)}","title":"$title"}"""
        }
        val apps = listOf("Safari", "Mail", "Notes").joinToString(",") { """{"app":"$it","excludedAs":null,"name":"$it"}""" }
        return """{"apps":[$apps,{"app":"Diary","excludedAs":"Diary","name":"Diary"}],"count":${seen.size},"from":"${now.minusSeconds(8 * 3600)}","marks":[$marks]}"""
    }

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

    @Test fun updates() = updating("settings-updates", "A new version for the computer: what it brings, and Update or Later.", Light, Dark, LargeText, status = """
        "phase":"available","current":"4.17.0","target":"4.18.0","offerId":"f57d44f6-5520-4556-b03b-b9f21cfe2b93",
        "notes":"Answers come faster, and a recording made on the train is no longer cut in two. The calendar shows the whole week, and your computer tells you when its backup disk is almost full."
    """) { see("Life 4.18.0 is ready") }

    @Test fun updateUnderWay() = updating("settings-updates-under-way", "Where the update is, step by step.", Light, Dark, status = """
        "phase":"downloading","current":"4.17.0","target":"4.18.0","progress":{"completed":43,"total":100,"unit":"bytes"}
    """) { see("43% downloaded") }

    @Test fun updateFailed() = updating("settings-updates-failed", "Why it failed, that his data is safe, and Try again.", Light, status = """
        "phase":"rolledBack","current":"4.17.0","target":"4.18.0","dataState":"restored","capabilities":["check","retry","skip"],
        "recoveryOfferId":"f57d44f6-5520-4556-b03b-b9f21cfe2b93"
    """) { see("Try again") }

    private fun updating(name: String, shows: String, vararg looks: Look, status: String, walk: Walk.() -> Unit) = at(
        name, "Settings, Updates", shows, "updateChecks", *looks,
        life = { MadeUpLife(plain = mapOf("/host-update" to """{"platform":"mac",$status}""")) }, walk = walk,
    )

    @Test fun updateInSettings() = at(
        "settings-update", "Settings", "A new version for the computer, with Update and Later, under what needs him and over the areas.", "", Light, LargeText,
        life = {
            MadeUpLife(plain = mapOf("/host-update" to """{"platform":"mac","phase":"available","current":"4.17.0","target":"4.18.0","offerId":"f57d44f6-5520-4556-b03b-b9f21cfe2b93"}"""))
        },
    ) { see("Life 4.18.0 is ready") }

    @Test fun setup() = at("settings-setup", "Settings, Computer setup", "The steps left at the computer.", "computer") {
        scrollTo("Connection and setup")
        tap("Connection and setup")
        tap("Computer setup")
        see("These steps finish")
    }
}
