package com.ericedouard.life.settings

import com.ericedouard.life.connector.ChatMarksChange
import com.ericedouard.life.messaging.PageChat
import com.ericedouard.life.messaging.soundOf
import com.ericedouard.life.connector.AskedFrom
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What each place's sound reads as, and what can be picked for it: the iPhone's `SoundPlaceTests`. */
class SoundPlaceTest {
    private fun view(kinds: String = "{}") = SettingsView.of(
        Json.parseToJsonElement(
            """{"sections":[],"settings":[{"key":"phone.notificationSounds","label":"Sounds","section":"notifications",
            "control":{"kind":"page","editor":{"kind":"map"}},"default":{},"value":$kinds,"isChanged":true,
            "sounds":[{"id":"$DROP","name":"Drop"},{"id":"$KNOCK","name":"Knock"}]}],
            "ownSounds":{"people":[{"ref":"person:nora","name":"Nora","partyKind":"person","picture":null,"sound":"$KNOCK"}],
            "chats":[{"ref":"$CREW","name":"Crew","source":"whatsapp","isGroup":true,"picture":null,"sound":"default"}],
            "sources":{"telegram":"$DROP"}}}""",
        ).jsonObject,
    )

    @Test fun eachPlaceSaysWhatItPlays() {
        val view = view("""{"message":"$DROP","answer":"default","failure":"default"}""")
        assertEquals(0, view.unread)
        fun words(place: SoundPlace) = place.words(place.chosen(view), view)
        assertEquals("Drop", words(SoundPlace.Kind("message")))
        assertEquals("Default", words(SoundPlace.Kind("reminder")))
        // The default chosen where nothing wider exists is the same as nothing chosen.
        assertNull(SoundPlace.Kind("answer").chosen(view))
        assertEquals("Default", words(SoundPlace.Kind("failure")))
        assertEquals("Same as Questions from Life", words(SoundPlace.Kind("draftReady")))
        assertEquals("Drop", words(SoundPlace.Source("telegram", "Telegram")))
        assertEquals("Same as Messages", words(SoundPlace.Source("whatsapp", "WhatsApp")))
        assertEquals("Knock", words(SoundPlace.Person("person:nora", "Nora")))
        assertEquals("Same as other messages", words(SoundPlace.Person("person:sam", "Sam")))
        assertEquals("Default", words(SoundPlace.Chat(CREW, "Crew")))
        val setting = view.setting(SettingsMap.NOTIFICATION_SOUNDS)!!
        assertEquals("Default, Drop", setting.now(setting.value))
        // One the read doesn't name is never said to be the default.
        assertEquals("Unknown", setting.now(Json.parseToJsonElement("""{"message":"snd_00000000000000ff"}""")))
    }

    @Test fun everySoundIsOfferedAndExactlyOneIsTheOneItHas() {
        val view = view()
        assertEquals(listOf("Default", "Drop", "Knock"), SoundPlace.Kind("message").options(view).map { it.name })
        val nora = SoundPlace.Person("person:nora", "Nora")
        val options = nora.options(view)
        assertEquals(listOf("Same as other messages", "Default", "Drop", "Knock"), options.map { it.name })
        assertEquals(listOf(false, false, true, true), options.map { it.isPlayable })
        assertEquals(listOf("Knock"), options.filter { it.sound == nora.chosen(view) }.map { it.name })
        assertNull(options.first().sound)
        assertTrue(SoundPlace.kinds(hasPendant = false).none { it.kind == "voiceWaiting" })
    }

    @Test fun aSoundIsOneMark() {
        val change = ChatMarksChange(SoundPlace.Source("whatsapp", "WhatsApp").scope!!, sound = JsonNull)
        assertEquals(mapOf("source" to JsonPrimitive("whatsapp"), "sound" to JsonNull), change.toArguments().toMap())
    }

    @Test fun aChatShowsItsOwnSoundElseItsPersons() {
        val nora = PageChat.PersonNotify("person:nora")
        assertEquals(SoundPlace.Person("person:nora", "Nora"), soundOf(PageChat(ref = "chat:whatsapp|nora", name = "Nora", personNotify = nora), view()))
        assertEquals(SoundPlace.Chat(CREW, "Nora"), soundOf(PageChat(ref = CREW, name = "Nora", personNotify = nora), view()))
        assertEquals(SoundPlace.Chat("chat:line|club", "Club"), soundOf(PageChat(ref = "chat:line|club", name = "Club", isGroup = true), view()))
        assertNull(soundOf(PageChat(ref = CREW, name = "Crew"), view().copy(ownSounds = null)))
    }

    @Test fun anAskFromAPlacesPageSaysWhose() {
        assertEquals(
            AskedFrom("settings/sounds", "settings", "The sound of notifications: Nora", listOf("person:nora")),
            SettingsAsk.sound(SoundPlace.Person("person:nora", "Nora")).askedFrom,
        )
        assertEquals(AskedFrom("settings", "settings"), SettingsAsk.home.askedFrom)
    }

    private companion object {
        const val DROP = "snd_0000000000000001"
        const val KNOCK = "snd_0000000000000002"
        const val CREW = "chat:whatsapp|crew@g.us"
    }
}
