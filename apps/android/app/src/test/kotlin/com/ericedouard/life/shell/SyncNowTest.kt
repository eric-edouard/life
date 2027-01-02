package com.ericedouard.life.shell

import com.ericedouard.life.pendant.PendantLink
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.pendant.syncNowWords
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SyncNowTest {
    @Test fun itSaysOnlyWhatIsSo() {
        assertEquals("Syncing your pendant", syncNowWords(PendantStatus(link = PendantLink.Held), canSync = true))
        assertEquals("Life syncs once your pendant is in range", syncNowWords(PendantStatus(), canSync = true))
        assertNull("the page says how to pair", syncNowWords(PendantStatus(link = PendantLink.Held), canSync = false))
        assertNull("the page turns Bluetooth on", syncNowWords(PendantStatus(link = PendantLink.BluetoothOff), canSync = true))
    }
}
