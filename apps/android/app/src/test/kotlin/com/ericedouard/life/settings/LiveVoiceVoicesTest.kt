package com.ericedouard.life.settings.hub

import com.ericedouard.life.settings.*

import com.ericedouard.life.livevoice.LiveVoiceVoice
import com.ericedouard.life.livevoice.VoiceGender
import com.ericedouard.life.livevoice.VoicePitch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

class LiveVoiceVoicesTest {
    private val sampleVoices = listOf(
        LiveVoiceVoice("aoede", "Aoede", detail = "Soft, calm, and soothing", gender = VoiceGender.FEMALE, pitch = VoicePitch.MEDIUM),
        LiveVoiceVoice("charon", "Charon", detail = "Informative and steady", gender = VoiceGender.MALE, pitch = VoicePitch.LOW),
        LiveVoiceVoice("fr_1", "Warm and engaging", language = "fr-FR", gender = VoiceGender.FEMALE, pitch = VoicePitch.MEDIUM, place = "Paris", age = 34),
        LiveVoiceVoice("fr_2", "Textured, resonant and soothing", language = "fr-CA", gender = VoiceGender.FEMALE, pitch = VoicePitch.LOW, place = "Montreal", age = 53),
        LiveVoiceVoice("fr_3", "Confident and clear", language = "fr-CA", gender = VoiceGender.MALE, pitch = VoicePitch.LOW, place = "Montreal", age = 41),
        LiveVoiceVoice("en_1", "Crisp and eager", language = "en-GB", gender = VoiceGender.FEMALE, pitch = VoicePitch.HIGH, place = "London", age = 29),
        LiveVoiceVoice("de_1", "Natural and clear", language = "de-DE", gender = VoiceGender.MALE, pitch = VoicePitch.LOW, place = "German", age = 45),
        LiveVoiceVoice("ja_1", "Calm and clear", language = "ja-JP", gender = VoiceGender.FEMALE, pitch = VoicePitch.MEDIUM),
    )

    @Test fun groupsByPrimaryLanguage() {
        assertNull(primaryLanguageOf(null))
        assertNull(primaryLanguageOf("   "))
        assertEquals("fr", primaryLanguageOf("fr-FR"))
        assertEquals("fr", primaryLanguageOf("fr-CA"))
        assertEquals("en", primaryLanguageOf("en-GB"))
        assertEquals("en", primaryLanguageOf("en-US"))
    }

    @Test fun ordersLanguagesAnyThenPhoneThenAlphabetical() {
        val options = buildLanguageOptions(
            voices = sampleVoices,
            phoneLanguages = listOf("fr-FR", "en-US", "es-ES"),
            displayLocale = Locale.ENGLISH,
        )
        assertEquals(listOf(null, "fr", "en", "de", "ja"), options.map { it.code })
        assertEquals("Any language", options[0].name)
        assertEquals("Best if you switch languages", options[0].subtitle)
        assertEquals(2, options[0].count)

        assertEquals("French", options[1].name)
        assertNull(options[1].subtitle)
        assertEquals(3, options[1].count)

        assertEquals("English", options[2].name)
        assertEquals(1, options[2].count)

        assertEquals("German", options[3].name)
        assertEquals("Japanese", options[4].name)
    }

    @Test fun opensOnChosenVoiceLanguageOrAnyLanguage() {
        assertNull(initialLanguageFor(sampleVoices, selectedVoiceId = null))
        assertNull(initialLanguageFor(sampleVoices, selectedVoiceId = "aoede"))
        assertEquals("fr", initialLanguageFor(sampleVoices, selectedVoiceId = "fr_2"))
        assertEquals("de", initialLanguageFor(sampleVoices, selectedVoiceId = "de_1"))
    }

    @Test fun chipsIncludePlacesOnlyWhenLanguageHasMoreThanOnePlace() {
        val anyChips = chipsForLanguage(sampleVoices, language = null)
        assertEquals(listOf("Women", "Men", "Low pitch", "Medium pitch"), anyChips.map { it.label })

        val frChips = chipsForLanguage(sampleVoices, language = "fr")
        assertEquals(
            listOf("Women", "Men", "Low pitch", "Medium pitch", "Paris", "Montreal"),
            frChips.map { it.label },
        )

        // One voice, or voices that name no gender or pitch: no chip could find or narrow anything.
        assertTrue(chipsForLanguage(sampleVoices, language = "en").isEmpty())
        assertTrue(chipsForLanguage(listOf(LiveVoiceVoice("a", "A"), LiveVoiceVoice("b", "B")), language = null).isEmpty())
    }

    @Test fun filteringAndClearingBehaveDeterministically() {
        var filter = VoiceFilter(language = "fr")
        assertEquals(listOf("fr_1", "fr_2", "fr_3"), filterVoices(sampleVoices, filter).map { it.id })

        filter = filter.toggleGender(VoiceGender.FEMALE)
        assertEquals(listOf("fr_1", "fr_2"), filterVoices(sampleVoices, filter).map { it.id })

        filter = filter.togglePlace("Montreal")
        assertEquals(listOf("fr_2"), filterVoices(sampleVoices, filter).map { it.id })

        // Tapping same chip again clears it.
        filter = filter.togglePlace("Montreal")
        assertEquals(listOf("fr_1", "fr_2"), filterVoices(sampleVoices, filter).map { it.id })

        // Combination leaving none.
        val empty = filter.togglePitch(VoicePitch.HIGH)
        assertTrue(filterVoices(sampleVoices, empty).isEmpty())
        assertTrue(empty.hasActiveChips)

        // Changing language clears other chips.
        val switched = empty.withLanguage("en")
        assertFalse(switched.hasActiveChips)
        assertEquals(listOf("en_1"), filterVoices(sampleVoices, switched).map { it.id })
    }

    @Test fun formatsSubtitlesForLanguageAndAnyLanguageVoices() {
        assertEquals("Woman, 53, Montreal", voiceSubtitle(sampleVoices[3]))
        assertEquals("Woman, soft, calm, and soothing", voiceSubtitle(sampleVoices[0]))
        assertEquals(
            "Man, 40",
            voiceSubtitle(LiveVoiceVoice("x", "Clear", language = "fr-FR", gender = VoiceGender.MALE, age = 40)),
        )
        assertEquals(
            "Soft and calm",
            voiceSubtitle(LiveVoiceVoice("y", "Named", detail = "Soft and calm")),
        )
    }
}
