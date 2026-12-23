package com.ericedouard.life.pictures

import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.Store
import com.ericedouard.life.onboarding.SetupRecord
import org.junit.Test

class SetupPictures : Pictures() {
    /** Paired, with setup as `record` left it. */
    private fun at(record: SetupRecord, life: () -> MadeUpLife = { MadeUpLife() }) = {
        Store.of(InstrumentationRegistry.getInstrumentation().targetContext).setup.record = record
        life()
    }

    /** One walk in four pictures: each starts where the last one stopped, as setup goes on after a restart. The last closes it. */
    @Test fun setup() {
        picture(
            "setup-notifications", "Setup, opened from Settings", "What notifications are for, with an example, and Android's question behind one button.",
            life = at(SetupRecord(isBegun = true)),
        ) {
            tapIcon("Settings")
            tap("Set up your phone")
            see("Allow notifications")
        }
        picture("setup-pendant", "Setup, the pendant", "Which pendant he wears, and what pairing does with its recordings.") {
            tap("Not now")
            see("Pair a pendant")
        }
        picture("setup-all-set", "Setup, its end", "The pendant left for later, by name, and the one switch for reports.") {
            tap("Finish later")
            see("for later: Your pendant")
        }
        picture("setup-closed", "Life", "Setup closed: the thread again.") {
            tap("Open Life")
            see(MadeUpDay.WORKING)
        }
    }

    /** Asked only once this phone has its pendant: a made-up one. */
    @Test fun setupLocation() {
        val pendant = Store.of(InstrumentationRegistry.getInstrumentation().targetContext).pendant
        pendant.recorder = "C0:00:00:00:00:01"
        try {
            picture(
                "setup-location", "Setup, location", "What location is for, that it goes on with the app closed, and Android's question behind one button.",
                Look.Light, Look.Dark, Look.LargeText, life = at(SetupRecord(isBegun = true, isOpen = true, later = setOf("notifications", SetupRecord.PENDANT))),
            ) { see("Allow location") }
        } finally {
            pendant.recorder = null
            at(SetupRecord(isBegun = true))().close()
        }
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
        val first = SetupRecord(isBegun = true, isOpen = true)
        val second = first.copy(later = setOf("notifications"))
        val end = second.copy(later = second.later + SetupRecord.PENDANT)
        val looks = arrayOf(Look.Dark, Look.LargeText)
        picture("setup-notifications", "Setup, notifications", "What notifications are for, with an example.", *looks, life = at(first)) { see("Notifications") }
        picture("setup-pendant", "Setup, the pendant", "Which pendant he wears.", *looks, life = at(second)) { see("Your pendant") }
        picture("setup-all-set", "Setup, its end", "Both left for later, by name, and the switch for reports.", *looks, life = at(end)) { see("You’re all set") }
        // Closed again: the next pictures are of the app behind it.
        at(SetupRecord(isBegun = true))().close()
    }
}
