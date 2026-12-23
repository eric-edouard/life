package com.ericedouard.life.pendant

import android.Manifest
import android.companion.DevicePresenceEvent
import androidx.work.ExistingWorkPolicy
import java.io.IOException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the service, the upload and the companion wake-up decide; Android does the rest. */
class SyncDecisionsTest {
    @Test fun syncRunsOnlyWhileOnAndGranted() {
        assertTrue(SyncService.mayRun(isSyncOn = true) { true })
        assertFalse(SyncService.mayRun(isSyncOn = false) { true })
        assertFalse(SyncService.mayRun(isSyncOn = true) { it != Manifest.permission.BLUETOOTH_CONNECT })
        assertFalse(SyncService.mayRun(isSyncOn = true) { it != Manifest.permission.BLUETOOTH_SCAN })
    }

    @Test fun anUploadUnderWayIsNeverBrokenOff() {
        assertEquals(ExistingWorkPolicy.KEEP, UploadWorker.policy(now = true, isUploading = true))
        assertEquals("a failed one's wait ends", ExistingWorkPolicy.REPLACE, UploadWorker.policy(now = true, isUploading = false))
        assertEquals(ExistingWorkPolicy.KEEP, UploadWorker.policy(now = false, isUploading = false))
    }

    @Test fun anUploadGoesOnlyWhileSyncIsOnAndWaitsForAPairingItCannotRead() {
        fun turn(isSyncOn: Boolean = true, isPaired: Boolean = false, isUnread: Boolean = false) = UploadWorker.turn(isSyncOn, isPaired, isUnread)
        assertEquals(UploadWorker.Turn.Send, turn(isPaired = true))
        assertEquals("sync went off since", UploadWorker.Turn.Nothing, turn(isSyncOn = false, isPaired = true))
        assertEquals(UploadWorker.Turn.Later, turn(isUnread = true))
        assertEquals("pairing starts one", UploadWorker.Turn.Nothing, turn())
    }

    @Test fun onlyAPendantThatIsHereStartsSync() {
        assertTrue(PendantPresence.isHere(DevicePresenceEvent.EVENT_BLE_APPEARED))
        assertTrue(PendantPresence.isHere(DevicePresenceEvent.EVENT_BT_CONNECTED))
        for (gone in listOf(
            DevicePresenceEvent.EVENT_BLE_DISAPPEARED, DevicePresenceEvent.EVENT_BT_DISCONNECTED, DevicePresenceEvent.EVENT_ASSOCIATION_REMOVED,
        )) assertFalse(PendantPresence.isHere(gone))
    }

    @Test fun onlyTheOmiHeChoseIsWatchedFor() {
        assertTrue(PendantPresence.isChosen("c0:ff:ee:00:00:01", "C0:FF:EE:00:00:01"))
        assertFalse(PendantPresence.isChosen("c0:ff:ee:00:00:02", "C0:FF:EE:00:00:01"))
        assertFalse(PendantPresence.isChosen(null, "C0:FF:EE:00:00:01"))
    }

    @Test fun theScreenSaysWhatTheLinkIsDoing() = runBlocking {
        assertEquals("Bluetooth is off", whyNoLink(isBluetoothOn = false))
        assertEquals("Choose your Omi below", whyNoLink(isBluetoothOn = true))
        assertEquals("Looking for your Omi", LinkState.Waiting.words())
        assertNull("what was copied stays said", LinkState.LetGo.words())
        assertEquals("Your Omi disconnected", LinkState.Failed(LinkLost()).words())
        val silence = runCatching { withTimeout(1) { awaitCancellation() } }.exceptionOrNull() as TimeoutCancellationException
        assertEquals("Your Omi didn’t answer", LinkState.Failed(silence).words())
        assertEquals(PhoneFull().message, LinkState.Failed(PhoneFull()).words())
        assertEquals("Copying failed", LinkState.Failed(IOException()).words())
    }

    @Test fun onlyAFailedSaveIsThePhonesDoing() {
        assertTrue(LinkState.Failed(PhoneFull()).isPhones())
        assertTrue(LinkState.Failed(IOException()).isPhones())
        for (other in listOf(LinkState.Waiting, LinkState.LetGo, LinkState.Failed(LinkLost()))) assertFalse(other.isPhones())
    }

    @Test fun aCopyThatBringsNothingSaysSinceWhen() {
        assertEquals("Copied 12 records", copiedWords(12, "Dec 23, 9:00"))
        assertEquals("Nothing new since Dec 23, 9:00", copiedWords(0, "Dec 23, 9:00"))
        assertEquals("Nothing recorded yet", copiedWords(0, null))
    }
}
