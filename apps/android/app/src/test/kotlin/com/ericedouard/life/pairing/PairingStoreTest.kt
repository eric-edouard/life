package com.ericedouard.life.pairing

import com.ericedouard.life.answers.AnswerStore
import com.ericedouard.life.connector.FakeLife
import com.ericedouard.life.thread.MemoryPreferences
import com.ericedouard.life.thread.ToldStore
import org.junit.Assert.assertEquals
import org.junit.Test

class PairingStoreTest {
    @Test fun whatBelongsToAPairingGoesWithIt() = FakeLife().use { life ->
        val prefs = MemoryPreferences()
        val mine = listOf(AnswerStore.PREFIX + "answer_taps", ToldStore.NAME, "omi")
        for (name in mine + "answerKey/dec_1") prefs.edit().putString(name, "x").apply()
        val pairing = PairingStore(prefs) {}
        // The last app's tap keys go as soon as this one starts.
        assertEquals(mine.toSet(), prefs.all.keys)
        pairing.save(life.pair())
        assertEquals(setOf("omi", "lifeCredentials"), prefs.all.keys)
    }
}
