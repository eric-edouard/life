package com.ericedouard.life.pictures

import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.Store
import com.ericedouard.life.onboarding.SetupRecord
import org.junit.Test

class SetupPictures : Pictures() {
    /** Paired, with setup as `record` left it. */
    private fun at(record: SetupRecord) = {
        Store.of(InstrumentationRegistry.getInstrumentation().targetContext).setup.record = record
        MadeUpLife()
    }

    /** One walk in four pictures: each starts where the last one stopped, as setup goes on after a restart. The last closes it. */
    @Test fun setup() {
        picture(
            "setup-notifications", "Setup, opened from Inbox", "What notifications are for, with an example, and Android's question behind one button.",
            life = at(SetupRecord(isBegun = true)),
        ) {
            tap("Inbox")
            tap("Set up your phone")
            see("Allow notifications")
        }
        picture("setup-pendant", "Setup, the pendant", "Which pendant he wears, and what pairing does with its recordings.") {
            tap("Not now")
            see("Look for my Omi")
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

    /** The same screens after a first pairing, each opened by itself, in the other looks. */
    @Test fun setupInOtherLooks() {
        val first = SetupRecord(isBegun = true, isOpen = true)
        val second = first.copy(later = setOf("notifications"))
        val end = second.copy(later = second.later + SetupRecord.PENDANT)
        val looks = arrayOf(Look.Dark, Look.LargeText)
        picture("setup-notifications", "Setup, notifications", "What notifications are for, with an example.", *looks, life = at(first)) { see("Notifications") }
        picture("setup-pendant", "Setup, the pendant", "Which pendant he wears.", *looks, life = at(second)) { see("Your pendant") }
        picture("setup-all-set", "Setup, its end", "Both left for later, by name, and the switch for reports.", *looks, life = at(end)) { see("You’re all set") }
        // Longer than the screen: its buttons.
        picture("setup-notifications-end", "Setup, notifications, scrolled down", "Its two buttons, whole.", Look.LargeText, life = at(first)) {
            see("Notifications")
            toTheEnd()
            see("Not now")
        }
        picture("setup-pendant-end", "Setup, the pendant, scrolled down", "Its two buttons, whole.", Look.LargeText, life = at(second)) {
            see("Your pendant")
            toTheEnd()
            see("Finish later")
        }
        // Closed again: the next pictures are of the app behind it.
        at(SetupRecord(isBegun = true))().close()
    }
}
