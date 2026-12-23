package com.ericedouard.life.dictation

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.MacLinkAddress
import com.ericedouard.life.Pairing
import com.ericedouard.life.dictation.DictationMode.Cloud
import com.ericedouard.life.dictation.DictationMode.Computer
import com.ericedouard.life.dictation.DictationMode.Phone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's `PhoneDictationConsentTests` and the consent half of its routing tests. */
class DictationConsentTest {
    private val prefs = FakePreferences()
    private val consent = DictationConsent(prefs)
    private val a = DictationPairing("life-a", "voice-a")
    private val otherVoice = DictationPairing("life-a", "voice-b")
    private val otherLife = DictationPairing("life-b", "voice-a")
    private val b = DictationPairing("life-b", "voice-b")

    private fun isPhoneAlone(pairing: DictationPairing?) = assertEquals(Phone, consent.mode(pairing))

    @Test fun `the phone alone hears him until he says otherwise`() {
        isPhoneAlone(a)
        isPhoneAlone(null)
        assertFalse(consent.read(Computer, a))
        assertEquals(Computer, consent.mode(a))
        listOf(otherVoice, otherLife, b, null).forEach(::isPhoneAlone)
        assertEquals("kept over a restart", Computer, DictationConsent(prefs).mode(a))
    }

    @Test fun `a name or a value this app does not know sends nothing`() {
        assertEquals(Phone, DictationMode.of("somewhere"))
        assertEquals(Phone, DictationMode.of("apple"))
        assertEquals(Phone, DictationMode.of(null))
        prefs.edit().putString("dictationConsent", """{"type":"later","mode":"host"}""").apply()
        assertEquals(Phone, DictationConsent(prefs).mode(a))
    }

    @Test fun `another voice server never takes over the yes`() {
        consent.read(Computer, a)
        consent.voiceChanged()
        assertTrue("Life is to clear it", consent.read(Computer, otherVoice))
        isPhoneAlone(otherVoice)
        // Cleared in Life, then picked for the new one.
        assertFalse(consent.read(Phone, otherVoice))
        assertFalse(consent.read(Computer, otherVoice))
        assertEquals(Computer, consent.mode(otherVoice))
    }

    @Test fun `either half changed unannounced is seen by itself`() {
        for (mode in listOf(Computer, Cloud)) for (now in listOf(otherVoice, otherLife)) {
            consent.read(Phone, a)
            consent.read(mode, a)
            assertTrue(consent.read(mode, now))
            assertTrue("and again, until Life cleared it", consent.read(mode, now))
            isPhoneAlone(now)
        }
    }

    @Test fun `nor does the voice server after that one, or the first again`() {
        consent.read(Cloud, a)
        assertTrue(consent.read(Cloud, otherVoice))
        assertTrue(consent.read(Cloud, DictationPairing("life-a", "voice-c")))
        assertTrue(consent.read(Cloud, a))
        isPhoneAlone(a)
    }

    @Test fun `a read while half paired keeps waiting for a new yes`() {
        consent.read(Computer, a)
        assertFalse(consent.read(Computer, null))
        assertTrue(consent.read(Computer, otherVoice))
        isPhoneAlone(otherVoice)
    }

    @Test fun `a new Life beside the voice server of before waits for a new yes, a whole new computer does not`() {
        consent.read(Computer, a)
        consent.lifePaired("life-b", "voice-a")
        assertTrue(consent.read(Computer, otherLife))
        isPhoneAlone(otherLife)
        assertFalse(consent.read(Computer, b))
        assertEquals(Computer, consent.mode(b))
    }

    @Test fun `one computer replaced whole, Life then its voice server, needs no second yes`() {
        consent.read(Computer, a)
        consent.lifePaired("life-b", "voice-a")
        consent.voiceChanged()
        assertFalse(consent.read(Computer, b))
        assertEquals(Computer, consent.mode(b))
    }

    @Test fun `a voice server paired by itself does, even where nothing was kept`() {
        consent.voicePairedAlone("life-a")
        assertTrue(consent.read(Computer, a))
        isPhoneAlone(a)
    }

    @Test fun `back to the phone holds at once, whatever Life still says`() {
        for (mode in listOf(Computer, Cloud)) {
            consent.read(mode, a)
            consent.narrowed(Phone, a)
            isPhoneAlone(a)
            assertTrue(consent.read(mode, a))
            isPhoneAlone(a)
            consent.read(Phone, a)
        }
    }

    @Test fun `from the cloud to the computer holds at once, and a late cloud changes nothing`() {
        consent.read(Cloud, a)
        consent.narrowed(Computer, a)
        assertEquals(Computer, consent.mode(a))
        assertFalse(consent.read(Cloud, a))
        assertEquals(Computer, consent.mode(a))
        isPhoneAlone(otherVoice)
        assertTrue(consent.read(Cloud, otherVoice))
    }

    @Test fun `a wider pick counts only once Life took it`() {
        for (mode in listOf(Computer, Cloud)) {
            consent.narrowed(mode, a)
            isPhoneAlone(a)
        }
        consent.read(Computer, a)
        consent.narrowed(Cloud, a)
        assertEquals(Computer, consent.mode(a))
        consent.accepted(Cloud, a)
        assertEquals(Cloud, consent.mode(a))
    }

    @Test fun `his new yes ends the wait for it`() {
        for (mode in listOf(Computer, Cloud)) {
            consent.read(Phone, a)
            consent.read(mode, a)
            consent.voiceChanged()
            consent.accepted(mode, otherVoice)
            assertEquals(mode, consent.mode(otherVoice))
            assertFalse(consent.read(mode, otherVoice))
            assertEquals(mode, consent.mode(otherVoice))
        }
    }

    @Test fun `computers behind the Mac link are told apart by their key`() {
        fun voice(mac: String) = Pairing("http://127.0.0.1/voice", "token", MacLinkAddress(mac, "https://relay.example"))
        assertNotEquals(DictationPairing.voiceOf(voice("key-a")), DictationPairing.voiceOf(voice("key-b")))
    }
}
