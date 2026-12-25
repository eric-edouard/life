package com.ericedouard.life.settings

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import com.ericedouard.life.settings.phone.SpeechPlace
import com.ericedouard.life.settings.phone.pendantLight

/** What the pendant's pages say, by the iPhone's cases, on Life's own answer. */
class PendantPagesTest {
    private val view = wireSettings()
    private val transcriber = view.setting(SettingsMap.TRANSCRIBER)!!

    @Test fun whereRecordingsGoIsSaidByName() {
        fun now(value: JsonElement?) = SpeechPlace.now(transcriber.copy(value = value ?: JsonNull), value)
        assertEquals("not set is on his computer", now(JsonPrimitive("local")), now(JsonNull))
        assertEquals("Cloud for some languages", now(JsonPrimitive("hybrid")))
        assertNull(now(null))
        assertNull("a place Life adds later", SpeechPlace.of(JsonPrimitive("elsewhere")))
    }

    @Test fun theButtonNamesWhoHearsHimWheneverMoreLeavesHisComputer() {
        val (computer, some, cloud) = SpeechPlace.entries
        for ((now, to) in listOf(computer to some, computer to cloud, some to cloud, null to some, null to cloud)) {
            assertEquals("$now to $to", "Send to Microsoft", SpeechPlace.action(now, to))
        }
        for ((now, to) in listOf(some to computer, cloud to computer, cloud to some, null to computer, computer to null)) {
            assertEquals("$now to $to", "Use this setting", SpeechPlace.action(now, to))
        }
    }

    // Regression case: android-pendant-light-off-claimed.
    @Test fun theLightIsDrawnAndSaidOffOnlyOnceThisAppSetsIt() {
        val light = view.setting(SettingsMap.PENDANT_LIGHT)!!
        for (isOff in listOf(true, false)) assertNull(pendantLight(light, isOff, JsonPrimitive(50)))
        // The same row under a key this app carries out.
        val sent = light.copy(key = "sent")
        assertEquals(0f to "The light is fully off. Developer turns it back on.", pendantLight(sent, true, JsonPrimitive(50)))
        assertEquals(0.22f to null, pendantLight(sent, false, JsonPrimitive(0)))
        assertNull("not known", pendantLight(sent, false, null))
    }

    @Test fun speakerNamesReadAsOne() {
        val names = SettingsMap.speakerNames.map { view.setting(it)!! }
        fun line(vararg isOn: Boolean?) = lineOf(names.zip(isOn.map { on -> on?.let(::JsonPrimitive) }).toMap())
        assertEquals("Off", line(false, false, false))
        assertEquals("People you named", line(true, false, false))
        assertEquals("Also suggestions", line(true, true, true))
        assertEquals("Custom", line(true, false, true))
        assertNull(line(true, null, true))
    }

    @Test fun customWordsAreCounted() {
        val words = view.setting(SettingsMap.CUSTOM_WORDS)!!
        fun now(text: String) = words.now(json(text))
        assertEquals(listOf("None yet", "1 word", "2 words"), listOf(now("[]"), now("""["Lumio"]"""), now("""["Lumio","Halden"]""")))
    }
}
