package com.ericedouard.life.settings

import org.junit.Assert.assertEquals
import org.junit.Test
import com.ericedouard.life.settings.privacy.ComputerBackup
import com.ericedouard.life.settings.privacy.listed

class ComputerBackupTest {
    private fun of(value: String?, step: String? = null, listed: String? = null, more: String = ""): ComputerBackup {
        val setting = value?.let { """{"key":"backup","label":"Backup","section":"host","value":$it,"isChanged":true$more}""" }.orEmpty()
        val steps = step?.let { """{"id":"backup","label":"Backup","section":"host","status":"$it","canOpen":true}""" }.orEmpty()
        val setup = listed?.let { """{"id":"backup","label":"Backup","gain":"Copies","state":"$it"}""" }.orEmpty()
        return ComputerBackup.of(settingsOf("""{"sections":[],"settings":[$setting],"macSteps":[$steps],"setupSteps":[$setup]}"""))
    }

    @Test fun itIsSaidToBeOnOnlyWhenCopiesAreMade() {
        assertEquals(ComputerBackup.On, of("true", "done", "done"))
        assertEquals(ComputerBackup.Off, of("false", "done", "broken"))
        assertEquals("the step says it before the setting has a value", ComputerBackup.NotSetUp, of("null", "needed"))
        assertEquals(ComputerBackup.Waiting, of("true", "waiting"))
        assertEquals(ComputerBackup.Broken, of("true", "broken"))
        assertEquals("either list may know it stopped", ComputerBackup.Broken, of("true", "done", "broken"))
        assertEquals(ComputerBackup.Unknown, of(null))
        assertEquals("no step says it works", ComputerBackup.Unknown, of("true"))
        assertEquals(ComputerBackup.Unknown, of("true", "unknown", "done"))
        assertEquals(ComputerBackup.Unknown, of("true", "done", "unknown"))
        assertEquals(ComputerBackup.Unknown, of("true", "done"))
        assertEquals(ComputerBackup.Unknown, of("true", more = ""","isUnavailable":true"""))
    }
}
