package com.ericedouard.life.pictures

import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.Store
import com.ericedouard.life.onboarding.SetupPage
import com.ericedouard.life.onboarding.SetupRecord
import com.ericedouard.life.onboarding.SetupWalkCursor
import kotlinx.coroutines.runBlocking
import org.junit.Test

class SetupPictures : Pictures() {
    /** Paired, with setup as `record` left it. */
    private fun at(record: SetupRecord, life: () -> MadeUpLife = { MadeUpLife() }) = {
        Store.of(InstrumentationRegistry.getInstrumentation().targetContext).setup.record = record
        life()
    }

    /** Opening setup from Settings lands on the Day setup intro; each phone step opens directly by cursor. */
    @Test fun setup() {
        picture(
            "setup-intro", "Setup, opened from Settings", "The Day setup intro, opened from Settings.",
            life = at(SetupRecord(isBegun = true)),
        ) {
            tapIcon("Settings")
            tap("Set up your phone")
            see("Let’s switch on your day")
            see("Continue")
        }
        picture(
            "setup-notifications", "Setup, notifications", "What notifications are for, with an example, and Android's question behind one button.",
            life = at(SetupRecord(isBegun = true, isOpen = true)),
            cursor = SetupWalkCursor(page = SetupPage.Notifications.id),
        ) {
            see("Allow notifications")
        }
        picture(
            "setup-pendant", "Setup, the pendant", "Which pendant he wears, and what pairing does with its recordings.",
            life = at(SetupRecord(isBegun = true, isOpen = true)),
            cursor = SetupWalkCursor(page = SetupPage.Pendant.id),
        ) {
            see("Do you wear a pendant?")
        }
    }

    @Test fun community() {
        for (sharing in listOf(false, true)) {
            picture(
                if (sharing) "community-share" else "community-off", "Help improve Life",
                "Optional independent usage and diagnostics switches before leaving setup.",
                Look.Light, Look.Dark, Look.LargeText,
                life = at(SetupRecord(isBegun = true, isOpen = true)) {
                    val raw = requireNotNull(MadeUpLife.fixture("read_settings"))
                    MadeUpLife(says = mapOf("read_settings" to raw.replaceFirst("{", """{"reportingUnanswered":true,""")))
                },
                cursor = SetupWalkCursor(page = SetupPage.Health.id, laterPages = SetupPage.phonePages.map { it.id }),
            ) {
                scrollTo("Continue")
                tap("Continue")
                scrollTo("Share feature usage")
                if (sharing) tap("Share feature usage")
                scrollTo("Open Life")
            }
        }
    }

    /** As his refusal leaves it: Health Connect itself is never asked here. */
    @Test fun setupHealthRefused() {
        val health = Store.of(InstrumentationRegistry.getInstrumentation().targetContext).health
        runBlocking { health.refresh(answer = emptySet()) }
        picture(
            "setup-health-refused", "Setup, Health Connect refused", "Where to allow it, one button there, and Not now.",
            Look.Light, Look.Dark, Look.LargeText,
            life = at(SetupRecord(isBegun = true, isOpen = true)),
            cursor = SetupWalkCursor(page = SetupPage.Health.id),
        ) { scrollTo("Open Health Connect") }
    }

    @Test fun setupLocation() {
        picture(
            "setup-location", "Setup, location", "What location is for, that it goes on with the app closed, and Android's question behind one button.",
            Look.Light, Look.Dark, Look.LargeText,
            life = at(SetupRecord(isBegun = true, isOpen = true)),
            cursor = SetupWalkCursor(page = SetupPage.Place.id),
        ) { see("Allow location") }
    }

    /** An emulator has no app that sends logins: the file and its steps are what is left. */
    @Test fun setupLogins() = picture(
        "setup-logins", "Setup, saved logins", "Bringing logins from another app: with none that can send them, how to get a file.",
        Look.Light, Look.Dark, Look.LargeText,
        life = at(SetupRecord(isBegun = true, isOpen = true)),
        cursor = SetupWalkCursor(page = SetupPage.Logins.id),
    ) {
        see("Bring your logins")
        tap("Choose the app")
        see("Bring them in a file")
    }

    @Test fun interview() = picture(
        "setup-interview", "Life", "A thread with nothing in it yet: Life's first question, answered in the field below, or left for later.",
        life = at(SetupRecord(isBegun = true)) { MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread(emptyList()))) },
    ) {
        see("Tell me who matters most")
        see("Later")
    }

    /** Through the field itself: his first ask ends the interview for good. */
    @Test fun interviewAnswered() = picture(
        "setup-interview-answered", "Life", "His first words to Life in the thread, and no question of the interview any more.",
        life = at(SetupRecord(isBegun = true)) { MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread(emptyList()))) },
    ) {
        see("Tell me who matters most")
        write("Ana, and the move")
        tapIcon("Send")
        // Until then the words could be the field's own.
        waitUntilUnsaid("Tell me who matters most")
        see("Ana, and the move")
        check(Store.of(InstrumentationRegistry.getInstrumentation().targetContext).setup.record.isInterviewDone) { "the interview would come back" }
    }

    /** The same screens after a first pairing, each opened by itself, in the other looks. */
    @Test fun setupInOtherLooks() {
        val open = SetupRecord(isBegun = true, isOpen = true)
        val looks = arrayOf(Look.Dark, Look.LargeText)
        picture("setup-notifications", "Setup, notifications", "What notifications are for, with an example.", *looks, life = at(open), cursor = SetupWalkCursor(page = SetupPage.Notifications.id)) { see("Allow notifications") }
        picture("setup-pendant", "Setup, the pendant", "Which pendant he wears.", *looks, life = at(open), cursor = SetupWalkCursor(page = SetupPage.Pendant.id)) { see("Do you wear a pendant?") }
    }
}
