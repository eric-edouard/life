package com.ericedouard.life.pictures

import android.Manifest
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.Store
import com.ericedouard.life.onboarding.SetupRecord
import org.junit.FixMethodOrder
import org.junit.Test
import org.junit.runners.MethodSorters

/** In the order of their names: once `speaking` allows the microphone, setup has nothing left to ask of it. */
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class SetupPictures : Pictures() {
    /** Paired, with setup as `record` left it. */
    private fun at(record: SetupRecord, life: () -> MadeUpLife = { MadeUpLife() }) = {
        Store.of(InstrumentationRegistry.getInstrumentation().targetContext).setup.record = record
        life()
    }

    /** One walk in five pictures: each starts where the last one stopped, as setup goes on after a restart. The last closes it. */
    @Test fun setup() {
        picture(
            "setup-notifications", "Setup, opened from Inbox", "What notifications are for, with an example, and Android's question behind one button.",
            life = at(SetupRecord(isBegun = true)),
        ) {
            tap("Inbox")
            tap("Set up your phone")
            see("Allow notifications")
        }
        picture("setup-microphone", "Setup, the microphone", "What the microphone is for, and Android's question behind one button.") {
            tap("Not now")
            see("Allow microphone")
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
        see("Ana, and the move")
        check(Store.of(InstrumentationRegistry.getInstrumentation().targetContext).setup.record.isInterviewDone) { "the interview would come back" }
    }

    /** The same screens after a first pairing, each opened by itself, in the other looks. */
    @Test fun setupInOtherLooks() {
        val first = SetupRecord(isBegun = true, isOpen = true)
        val second = first.copy(later = setOf("notifications", "microphone"))
        val end = second.copy(later = second.later + SetupRecord.PENDANT)
        val looks = arrayOf(Look.Dark, Look.LargeText)
        picture("setup-notifications", "Setup, notifications", "What notifications are for, with an example.", *looks, life = at(first)) { see("Notifications") }
        val microphone = first.copy(later = setOf("notifications"))
        picture("setup-microphone", "Setup, the microphone", "What the microphone is for.", *looks, life = at(microphone)) { see("Allow microphone") }
        picture("setup-pendant", "Setup, the pendant", "Which pendant he wears.", *looks, life = at(second)) { see("Your pendant") }
        picture("setup-all-set", "Setup, its end", "All left for later, by name, and the switch for reports.", *looks, life = at(end)) { see("You’re all set") }
        // Closed again: the next pictures are of the app behind it.
        at(SetupRecord(isBegun = true))().close()
    }

    /** The emulator's microphone and Android's own encoder, a made-up computer writing the words: its phone has no recognizer that hears them. */
    @Test fun speaking() {
        InstrumentationRegistry.getInstrumentation().run { uiAutomation.grantRuntimePermission(targetContext.packageName, Manifest.permission.RECORD_AUDIO) }
        val hears = { MadeUpLife(voice = mapOf("/dictation/transcript" to """{"text":"Book a table at Café Lumen on Friday"}""")) }
        picture("dictation-listening", "Life", "The field while he dictates: the time left, how loud he is, and Stop.", Look.Light, Look.Dark, Look.LargeText, life = hears) {
            tapIcon("Dictate")
            see(" left")
            seeIcon("Stop dictating")
        }
        picture("dictation-written", "Life", "What he said, in the field and not sent.", life = hears) {
            tapIcon("Dictate")
            see(" left")
            Thread.sleep(2_000)
            tapIcon("Stop dictating")
            see("Café Lumen on Friday")
        }
        picture("dictation-not-written", "Life", "His computer out of reach: why nothing was written, and the recording to try again or discard.", Look.Light, Look.Dark, Look.LargeText, life = hears) {
            tapIcon("Dictate")
            see(" left")
            loseTheComputer()
            Thread.sleep(2_000)
            tapIcon("Stop dictating")
            see("Try again")
        }
    }
}
