package com.ericedouard.life.pictures

import android.Manifest
import android.accessibilityservice.AccessibilityService
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import org.junit.After
import org.junit.Before
import org.junit.Test

/** A dictation begun in Life's chat, seen from the rest of the app. The emulator's microphone hears nothing. */
class DictationBarPictures : Pictures() {
    @Before fun mayRecord() = InstrumentationRegistry.getInstrumentation().run {
        uiAutomation.grantRuntimePermission(targetContext.packageName, Manifest.permission.RECORD_AUDIO)
        uiAutomation.grantRuntimePermission(targetContext.packageName, Manifest.permission.POST_NOTIFICATIONS)
    }

    @Test fun overMessaging() = picture(
        "dictation-bar", "Messaging, while he dictates to Life", "The bar floats over the search field: his voice, the time, Stop and Send. No row moved.",
        Light, Dark, LargeText, Wide, life = ::life,
    ) {
        tapIcon("Dictate")
        seeIcon("Stop dictation")
        tap("Messaging")
        see("Inês Carvalho")
        seeIcon("Dictating to Life")
    }

    @Test fun overAChat() = picture(
        "dictation-bar-chat", "A chat, while he dictates to Life", "The bar floats over the chat's own composer, whose microphone is at rest.",
        life = ::life,
    ) {
        tapIcon("Dictate")
        seeIcon("Stop dictation")
        tap("Messaging")
        tapRow("Família")
        see("And there is no bus back")
        seeIcon("Dictating to Life")
    }

    @Test fun back() = picture(
        "dictation-bar-back", "Life's chat, back from Messaging", "A tap on the bar brings him to Life's chat, where the recording goes on and the bar is gone.",
        life = ::life,
    ) {
        tapIcon("Dictate")
        seeIcon("Stop dictation")
        tap("Messaging")
        tapIcon("Dictating to Life")
        waitUntilGone("Dictating to Life")
        seeIcon("Stop dictation")
    }

    @Test fun outsideLife() = picture(
        "dictation-outside", "The phone’s shade, with Life away", "He left Life while dictating: the recording goes on under a notification with its time and Stop.",
        life = ::life,
    ) { dictateAndLeave() }

    @Test fun stoppedOutsideLife() = picture(
        "dictation-outside-stopped", "The phone’s shade, after Stop", "Stop ended the recording, and its notification went by itself.",
        life = ::life,
    ) {
        dictateAndLeave()
        tap("Stop")
        val until = System.currentTimeMillis() + 30_000
        while (has("Dictating to Life") || has("Writing your words")) {
            check(System.currentTimeMillis() < until) { "the notification never went" }
            Thread.sleep(250)
        }
    }

    @Test fun speechNotSetUp() = picture(
        "dictation-set-up", "Life's chat, after a dictation his computer has no speech for", "Set up stands where Try again was, and his recording still waits after Not now.",
        Light, Dark, LargeText, life = ::lifeWithoutSpeech,
    ) {
        failsWithoutSpeech()
        tap("Set up")
        see("Turn speech into text here?")
        tap("Not now")
        waitUntilUnsaid("Turn speech into text here?")
        see("Speech isn’t set up")
        see("Set up")
        seeNo("Try again")
    }

    @Test fun speechSetUpSheet() = picture(
        "dictation-set-up-sheet", "The speech step, over his chat", "The step Settings has, as a sheet: his field is still under it.",
        life = ::lifeWithoutSpeech,
    ) {
        failsWithoutSpeech()
        tap("Set up")
        see("Turn speech into text here?")
    }

    private fun Walk.failsWithoutSpeech() {
        tapIcon("Dictate")
        seeIcon("Stop dictation")
        Thread.sleep(1_500)
        tapIcon("Stop dictation")
        see("Speech isn’t set up", within = 60_000)
        see("Your recording is saved.")
    }

    private fun lifeWithoutSpeech() = MadeUpLife(
        mapOf(
            "read_life_conversation" to MadeUpDay.thread,
            "read_settings" to """{"sections":[],"settings":[],"macSteps":[],"speechModels":{"state":"needs_consent","mode":"full","requiredFreeGb":6}}""",
        ),
        voiceRefuses = mapOf("/dictation/composer" to """{"error":"transcription_off","message":"speech isn't set up on this computer"}"""),
    )

    private fun Walk.dictateAndLeave() {
        tapIcon("Dictate")
        seeIcon("Stop dictation")
        InstrumentationRegistry.getInstrumentation().uiAutomation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME)
        waitUntilGone("Stop dictation")
        openShade()
        see("Dictating to Life")
        see("Stop")
    }

    @After fun closeShade() {
        InstrumentationRegistry.getInstrumentation().uiAutomation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE)
    }

    private fun life() = MadeUpLife(
        mapOf(
            "read_life_conversation" to MadeUpDay.thread, "read_chat_list" to MadeUpChats.list,
            "read_people_and_organization_pictures" to MadeUpChats.pictures, "read_messaging_chat_page" to MadeUpChats.familia,
        ),
    )
}
