package com.ericedouard.life.pictures

import org.junit.Test

class SetupPictures : Pictures() {
    /** One walk in four pictures: each starts where the last one stopped, as setup goes on after a restart. The last closes it. */
    @Test fun setup() {
        picture("setup-notifications", "Setup, opened from Inbox", "What notifications are for, with an example, and Android's question behind one button.") {
            tap("Inbox")
            tap("Set up your phone")
            see("Allow notifications")
        }
        picture("setup-pendant", "Setup, the pendant", "Which pendant he wears, and what pairing does with its recordings.") {
            tap("Not now")
            see("Look for my Omi")
        }
        picture("setup-all-set", "Setup, its end", "What was left for later, and the one switch for reports.") {
            tap("Finish later")
            see("You’re all set")
        }
        picture("setup-closed", "Life", "Setup closed: the thread again.") {
            tap("Open Life")
            see(MadeUpDay.WORKING)
        }
    }
}
