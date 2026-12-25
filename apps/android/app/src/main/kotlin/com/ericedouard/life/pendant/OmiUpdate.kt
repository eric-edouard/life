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

    /** One more try after an update that didn't install, then none. */
    private const val TRIES = 2

    /** Null: nothing to say, its version unread, new enough, or one that can't be updated safely. `notInstalled`: how many
     * updates ended with this Omi on its old firmware. */
    fun offerOf(model: String?, revision: String?, notInstalled: Int = 0): Offer? {
        val version = OmiFirmware.version(revision) ?: return null
        // No model read: a 3.x revision is a CV1's. DevKits report 1.x and 2.x, Omi Glass another model.
        val isCv1 = if (model.isNullOrBlank()) version.major == 3 else OmiFirmware.isCv1(model)
        return when {
            !isCv1 -> null
            version < OLDEST -> Offer.Unsupported
            version in OmiFirmware.SKIPPED || version >= OmiImage.VERSION -> null
            version < OmiFirmware.SKIPPED.start -> if (notInstalled < TRIES) Offer.UpdateLosingRecordings else Offer.Unsupported
            else -> Offer.Update.takeIf { notInstalled < TRIES }
        }
    }

    /** What the Omi answered at his tap, on the link that is up. Null: it didn't, and nothing remembered stands in. */
    data class AtTap(
        val model: String?,
        val revision: String?,
        val battery: Int?,
        val isCharging: Boolean?,
        /** A whole copy ended on this link: all it held then is on the phone. Never "nothing left on it", which custody firmware
         * can't say, as it records while the phone holds it. What it records after that stays in its ring over the update. */
        val hasCopied: Boolean,
        /** He said yes to losing what is on it. */
        val acceptsLoss: Boolean,
        val notInstalled: Int = 0,
    )

    enum class Refusal {
        NotOffered,

        /** It didn't say its model or its version. An offer may go by the version alone, a start may not. */
        ModelUnread,
        BatteryUnread, BatteryLow, NotCopied, LossNotAccepted,

        /** It didn't answer in time. */
        NotReached,

        /** The app's copy of the image isn't the released one. */
        ImageDamaged,
    }

    /** Why this update may not start; null lets it. */
    fun refusal(at: AtTap): Refusal? {
        val offer = offerOf(at.model, at.revision, at.notInstalled)
        return when {
            at.model.isNullOrBlank() || OmiFirmware.version(at.revision) == null -> Refusal.ModelUnread
            offer == null || offer == Offer.Unsupported -> Refusal.NotOffered
            offer == Offer.UpdateLosingRecordings && !at.acceptsLoss -> Refusal.LossNotAccepted
            offer == Offer.Update && !at.hasCopied -> Refusal.NotCopied
            at.isCharging == true -> null
            at.battery == null -> Refusal.BatteryUnread
            at.battery < MINIMUM_BATTERY -> Refusal.BatteryLow
            else -> null
        }
    }
}

/** The one image Life sends: `omi.signed.bin` of BasedHardware/omi's release `Omi_CV1_v3.0.26`, the iPhone app's file. One
 * exists only of the released bytes, so nothing else can be handed to the uploader. */
class OmiImage private constructor(val bytes: ByteArray) {
    companion object {
        internal val VERSION = OmiFirmware.Version(3, 0, 26)
        private const val SHA_256 = "69ce6c482ee27216e8cd3ed153c0873af1747362d61aea8dd8e7611c3a6ffcfa"

        /** Null when `bytes` are not the released file's. */
        fun of(bytes: ByteArray): OmiImage? {
            val own = bytes.copyOf()
            val hash = MessageDigest.getInstance("SHA-256").digest(own).joinToString("") { "%02x".format(it) }
            return if (hash == SHA_256) OmiImage(own) else null
        }
    }
}

/** What the uploader and the link report during an update. */
sealed interface OmiUpdateEvent {
    data class Sent(val bytes: Int, val total: Int) : OmiUpdateEvent

    /** The image is on the Omi, and the uploader moves on to have it installed: from here on it may be. */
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

    /** It says it runs its old firmware. Whether it restarted, nothing tells. */
    data class NotInstalled(val revision: String) : OmiUpdateState

    /** It stopped before this uploader told the Omi to install. */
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

    /** Its version on a link made from now on says how it ended. */
    val awaitsVersion get() = hasUploaderEnded && (state == OmiUpdateState.Restarting || state == OmiUpdateState.Unreachable)

    fun after(event: OmiUpdateEvent, at: Long): OmiUpdateRun = when (event) {
        is OmiUpdateEvent.Sent ->
            if (state is OmiUpdateState.Uploading && event.bytes > state.sent) copy(state = OmiUpdateState.Uploading(event.bytes, event.total), changedAt = at) else this
        OmiUpdateEvent.Uploaded -> if (state is OmiUpdateState.Uploading) copy(state = OmiUpdateState.Restarting, changedAt = at) else this
        is OmiUpdateEvent.UploaderEnded -> when {
            hasUploaderEnded -> this
            state is OmiUpdateState.Uploading && event.failed -> copy(state = OmiUpdateState.UploadFailed(timedOut = false))
            isRunning -> copy(state = OmiUpdateState.Restarting, hasUploaderEnded = true, changedAt = at)
            // Out of time while the uploader still ran: once it let go, a new link may tell.
            state == OmiUpdateState.Unreachable -> copy(hasUploaderEnded = true)
            else -> this
        }
        is OmiUpdateEvent.RevisionRead -> {
            val version = OmiFirmware.version(event.revision)
            when {
                // Before the uploader ended, it is the old link's. One that reads as no version proves nothing.
                version == null || !awaitsVersion -> this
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
