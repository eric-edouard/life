package com.ericedouard.life.dictation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DictationOutsideTest {
    @Test
    fun onlyAThreadRecordingWhoseMicrophoneIsOpenShowsOutsideTheApp() {
        assertEquals(DictationOutside.Recording(5), DictationOutside.of(Dictation.Phase.Listening, "thread", 5))
        assertEquals(DictationOutside.Writing, DictationOutside.of(Dictation.Phase.Writing, "thread", 5))
        // Before the microphone's permission, Android refuses a microphone service.
        assertNull(DictationOutside.of(Dictation.Phase.Starting, "thread", 5))
        assertNull(DictationOutside.of(Dictation.Phase.Rest, "thread", 5))
        assertNull(DictationOutside.of(Dictation.Phase.Listening, "chat:made-up", 5))
    }
}
