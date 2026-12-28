package com.ericedouard.life.pendant

import android.Manifest
import android.companion.DevicePresenceEvent
import androidx.work.ExistingWorkPolicy
import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
        assertEquals("it may have found no pairing", ExistingWorkPolicy.APPEND_OR_REPLACE, UploadWorker.policy(now = true, isUploading = true, mustFollow = true))
        assertEquals(ExistingWorkPolicy.REPLACE, UploadWorker.policy(now = true, isUploading = false, mustFollow = true))
    }

    @Test fun anUploadGoesOnlyWhileSyncIsOnAndWaitsForAPairingItCannotRead() {
        fun turn(
            isSyncOn: Boolean = true,
            isPaired: Boolean = false,
            isUnread: Boolean = false,
            hasPendant: Boolean = true,
            hasWaiting: Boolean = false,
            uploadAfterForget: Boolean = false,
        ) = UploadWorker.turn(
            isSyncOn, isPaired, isUnread,
            hasPendant = hasPendant, hasWaiting = hasWaiting, uploadAfterForget = uploadAfterForget,
        )
        assertEquals(UploadWorker.Turn.Send, turn(isPaired = true))
        assertEquals("sync went off since", UploadWorker.Turn.Nothing, turn(isSyncOn = false, isPaired = true, hasWaiting = true, uploadAfterForget = true))
        assertEquals(UploadWorker.Turn.Later, turn(isUnread = true))
        assertEquals("pairing starts one", UploadWorker.Turn.Nothing, turn())
        // Forgotten pendant: uploads only if sync was on at Forget; held when sync was off or no record exists.
        assertEquals(UploadWorker.Turn.Send, turn(isSyncOn = false, isPaired = true, hasPendant = false, hasWaiting = true, uploadAfterForget = true))
        assertEquals(UploadWorker.Turn.Later, turn(isSyncOn = false, isUnread = true, hasPendant = false, hasWaiting = true, uploadAfterForget = true))
        assertEquals("sync was off at Forget or no record", UploadWorker.Turn.Nothing, turn(isSyncOn = false, isPaired = true, hasPendant = false, hasWaiting = true, uploadAfterForget = false))
        assertEquals(UploadWorker.Turn.Nothing, turn(isSyncOn = false, isPaired = true, hasPendant = false, hasWaiting = false, uploadAfterForget = true))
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

    @Test fun onlyAFailedSaveIsThePhonesDoing() {
        assertTrue(LinkState.Failed(PhoneFull()).isPhones())
        assertTrue(LinkState.Failed(IOException()).isPhones())
        for (other in listOf(LinkState.Waiting, LinkState.LetGo, LinkState.Failed(LinkLost()))) assertFalse(other.isPhones())
    }
}
