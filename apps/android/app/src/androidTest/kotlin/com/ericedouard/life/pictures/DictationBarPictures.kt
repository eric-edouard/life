package com.ericedouard.life.pictures

import android.Manifest
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import org.junit.Before
import org.junit.Test

/** A dictation begun in Life's chat, seen from the rest of the app. The emulator's microphone hears nothing. */
class DictationBarPictures : Pictures() {
    @Before fun mayRecord() = InstrumentationRegistry.getInstrumentation().run {
        uiAutomation.grantRuntimePermission(targetContext.packageName, Manifest.permission.RECORD_AUDIO)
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

    private fun life() = MadeUpLife(
        mapOf(
            "read_life_conversation" to MadeUpDay.thread, "read_chat_list" to MadeUpChats.list,
            "read_people_and_organization_pictures" to MadeUpChats.pictures, "read_messaging_chat_page" to MadeUpChats.familia,
        ),
    )
}
