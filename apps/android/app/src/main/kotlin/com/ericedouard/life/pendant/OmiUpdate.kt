package com.ericedouard.life.pendant

import com.ericedouard.life.pendant.OmiFirmware.Version
import java.security.MessageDigest

/**
 * Updating an Omi's firmware: which Omi may take the image, what lets one start, and how one runs. The iPhone's
 * `OmiFirmwareUpdate`, which holds the evidence for each version. The Omi's MCUboot overwrites the firmware it runs:
 * there is no way back once it restarts, and power lost during that copy can leave it dead.
 */
object OmiUpdate {
    const val MINIMUM_BATTERY = 30

    /** Omi's own floor: older ones carry a loader that can't read an uploaded image. */
    private val OLDEST = Version(3, 0, 6)

    enum class Offer {
        Update,

        /** 3.0.6 to 3.0.19 keep their audio in files that 3.0.20 and later don't read: what is on it is lost. */
        UpdateLosingRecordings,

        /** Life can neither read nor update it. */
        Unsupported,
    }

    /** Null: nothing to say, its version unread, new enough, or one that can't be updated safely. */
    fun offerOf(model: String?, revision: String?): Offer? {
        val version = OmiFirmware.version(revision) ?: return null
        // No model read: a 3.x revision is a CV1's. DevKits report 1.x and 2.x, Omi Glass another model.
        if (if (model.isNullOrBlank()) version.major != 3 else !OmiFirmware.isCv1(model)) return null
        return when {
            version < OLDEST -> Offer.Unsupported
            version in OmiFirmware.SKIPPED || version >= OmiImage.VERSION -> null
            version < OmiFirmware.SKIPPED.start -> Offer.UpdateLosingRecordings
            else -> Offer.Update
        }
    }

    /** What the Omi answered at his tap, on the link that is up. Null: it didn't, and nothing remembered stands in. */
    data class AtTap(
        val model: String?,
        val revision: String?,
        val battery: Int?,
        val isCharging: Boolean?,
        /** Records still on it, counted after a whole copy on this link. */
        val left: Long?,
        /** He said yes to losing what is on it. */
        val acceptsLoss: Boolean,
    )

    enum class Refusal { NotOffered, BatteryUnread, BatteryLow, RecordingsLeft, LossNotAccepted }

    /** Why this update may not start; null lets it. */
    fun refusal(at: AtTap): Refusal? {
        val offer = offerOf(at.model, at.revision)
        return when {
            // An offer may go by the version alone; a start may not.
            offer == null || offer == Offer.Unsupported || !OmiFirmware.isCv1(at.model) -> Refusal.NotOffered
            offer == Offer.UpdateLosingRecordings && !at.acceptsLoss -> Refusal.LossNotAccepted
            offer == Offer.Update && at.left != 0L -> Refusal.RecordingsLeft
            at.isCharging == true -> null
            at.battery == null -> Refusal.BatteryUnread
            at.battery < MINIMUM_BATTERY -> Refusal.BatteryLow
            else -> null
        }
    }
}

/** The one image Life sends: `omi.signed.bin` of BasedHardware/omi's release `Omi_CV1_v3.0.26`, the iPhone app's file. */
object OmiImage {
    internal val VERSION = Version(3, 0, 26)
    private const val SHA_256 = "69ce6c482ee27216e8cd3ed153c0873af1747362d61aea8dd8e7611c3a6ffcfa"

    /** Asked of the very bytes about to be sent. */
    fun isReleased(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) } == SHA_256
}

/** What the uploader and the link report during an update. */
sealed interface OmiUpdateEvent {
    data class Sent(val bytes: Int, val total: Int) : OmiUpdateEvent

    /** The image is on the Omi, and the uploader moved on: it is marked, and the Omi restarts into it. */
    data object Uploaded : OmiUpdateEvent

    /** Whether it says it succeeded or not, only the version read afterwards tells. */
    data class UploaderEnded(val failed: Boolean) : OmiUpdateEvent

    /** Read on a link made after the uploader ended. */
    data class RevisionRead(val revision: String) : OmiUpdateEvent
}

sealed interface OmiUpdateState {
    data class Uploading(val sent: Int, val total: Int) : OmiUpdateState

    /** Sent: the Omi installs it, restarts, and Life reads its version again. */
    data object Restarting : OmiUpdateState
    data object Installed : OmiUpdateState

    /** It restarted on its old firmware. */
    data class NotInstalled(val revision: String) : OmiUpdateState

    /** It stopped before the Omi was told to install: its old firmware is untouched. */
    data class UploadFailed(val timedOut: Boolean) : OmiUpdateState

    /** It didn't come back in time. Looking again reads its version; nothing is sent again. */
    data object Unreachable : OmiUpdateState
}

/** One update, from its events and the milliseconds since it began. Every wait is bounded. */
data class OmiUpdateRun(
    val state: OmiUpdateState,
    private val hasUploaderEnded: Boolean = false,
    private val changedAt: Long = 0,
) {
    constructor(total: Int) : this(OmiUpdateState.Uploading(0, total))

    val isRunning get() = state is OmiUpdateState.Uploading || state == OmiUpdateState.Restarting

    fun after(event: OmiUpdateEvent, at: Long): OmiUpdateRun = when (event) {
        is OmiUpdateEvent.Sent ->
            if (state is OmiUpdateState.Uploading && event.bytes > state.sent) copy(state = OmiUpdateState.Uploading(event.bytes, event.total), changedAt = at) else this
        OmiUpdateEvent.Uploaded -> if (state is OmiUpdateState.Uploading) copy(state = OmiUpdateState.Restarting, changedAt = at) else this
        is OmiUpdateEvent.UploaderEnded -> when {
            state is OmiUpdateState.Uploading && event.failed -> copy(state = OmiUpdateState.UploadFailed(timedOut = false))
            isRunning -> copy(state = OmiUpdateState.Restarting, hasUploaderEnded = true, changedAt = at)
            else -> this
        }
        is OmiUpdateEvent.RevisionRead -> {
            val version = OmiFirmware.version(event.revision)
            when {
                // Before the uploader ended, it is the old link's. One that reads as no version proves nothing.
                version == null || !(state == OmiUpdateState.Restarting && hasUploaderEnded || state == OmiUpdateState.Unreachable) -> this
                version >= OmiImage.VERSION -> copy(state = OmiUpdateState.Installed)
                else -> copy(state = OmiUpdateState.NotInstalled(event.revision))
            }
        }
    }

    /** Time passed with no event. */
    fun at(now: Long): OmiUpdateRun = when (state) {
        is OmiUpdateState.Uploading ->
            if (now - changedAt >= STALL_MILLIS || now >= UPLOAD_MILLIS) copy(state = OmiUpdateState.UploadFailed(timedOut = true)) else this
        OmiUpdateState.Restarting -> if (now - changedAt >= RESTART_MILLIS) copy(state = OmiUpdateState.Unreachable) else this
        else -> this
    }

    companion object {
        /** No byte sent for this long, connecting included. */
        const val STALL_MILLIS = 60_000L

        /** The whole upload: about a minute at Bluetooth's pace. */
        const val UPLOAD_MILLIS = 300_000L

        /** The Omi copies the image, restarts, and its version is read. */
        const val RESTART_MILLIS = 180_000L
    }
}
