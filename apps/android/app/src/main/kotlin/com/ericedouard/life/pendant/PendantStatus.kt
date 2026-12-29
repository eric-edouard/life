package com.ericedouard.life.pendant

import com.ericedouard.life.pendant.PhoneFull as PhoneIsFull
import com.ericedouard.life.pendant.StorageNotReady as StorageDidNotAnswer
import java.io.IOException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.serialization.Serializable

/** Where the phone stands with the pendant's link. */
enum class PendantLink {
    BluetoothOff,

    /** Waiting for it to connect. */
    Away,
    Copying,

    /** Connected between two copies: it records meanwhile. */
    Held,

    /** Let go of between two copies, so it records. */
    Resting;

    val isUp: Boolean get() = this == Copying || this == Held

    /** Connected here, including an Omi resting between syncs. */
    val isConnectedHere: Boolean get() = isUp || this == Resting
}

/** Why the last copy failed, when more than a lost link. */
sealed interface CopyFailure {
    data object NotAnswering : CopyFailure

    /** The phone's bond with a Limitless Pendant is gone (`BondLost`). */
    data object NotBonded : CopyFailure

    /** Its SD card isn't mounted (#4635). */
    data object StorageNotReady : CopyFailure
    data object PhoneFull : CopyFailure
    data object CantSave : CopyFailure

    /** Its firmware is older than its ring (`OmiFirmware.isTooOld`). */
    data class TooOld(val version: String, val canUpdate: Boolean = false) : CopyFailure
    data object Interrupted : CopyFailure

    companion object {
        /** Null: the link dropped, which being out of range says. */
        fun of(cause: Exception): CopyFailure? = when (cause) {
            is LinkLost -> null
            is BondLost -> NotBonded
            is TimeoutCancellationException, is NoAnswer -> NotAnswering
            is StorageDidNotAnswer -> StorageNotReady
            is PhoneIsFull -> PhoneFull
            is FirmwareTooOld -> TooOld(cause.version, cause.canUpdate)
            is IOException -> CantSave
            else -> Interrupted
        }
    }
}

/** What the phone knows of the pendant and its records: facts, kept current by the service and the uploads. `PendantReading` says them. */
data class PendantStatus(
    /** The service runs. */
    val syncing: Boolean = false,
    val link: PendantLink = PendantLink.Away,
    /** Since when the phone waits for it, with no copy ended meanwhile: a link that only comes and goes counts as apart. */
    val apartSince: Long? = null,
    val failure: CopyFailure? = null,
    val failedAt: Long = 0,
    /** A backlog being copied; null on a routine copy. */
    val catchUp: CatchUp? = null,
    val omi: OmiFacts = OmiFacts(),
    /** A Limitless Pendant's: an Omi never says. */
    val recording: RecordingState = RecordingState.Unknown,
    /** The phone's free bytes, as last looked. */
    val phoneFree: Long? = null,
    val lastUpload: Long? = null,
    val uploadError: String? = null,
    val isUploading: Boolean = false,
    /** Records on this phone and not yet on his computer. */
    val queued: Long = 0,
    /** Some of them can't go before the pendant's next page says when they were recorded (`LimitlessClock.holdsBack`). */
    val awaitsNextPage: Boolean = false,
    /** How much one record holds: an Omi's always, a Limitless page on average. */
    val recordMillis: Long = OmiRecord.MILLIS,
    /** True while live audio (`19B10001`) is subscribed and streaming on this Omi connection (C24/C25). */
    val isOmiLive: Boolean = false,
    /** Consecutive completed drains that brought zero new records (#4635). */
    val emptyDrains: Int = 0,
    /** `omi.battery` was read on the link now up, or the last one that was: in memory only. */
    val isBatteryReadOnLink: Boolean = false,
    /** It has been let go of after a copy (an Omi before custody firmware): until it is another pendant. */
    val restsBetweenCopies: Boolean = false,
) {
    /** The level to report as now: one from an earlier link is for the screens alone, with its time. */
    val linkBattery: Int? get() = omi.battery.takeIf { link.isUp && isBatteryReadOnLink }

    /** Whether a level's arrival is worth a report of its own; null where every copy would send one more. */
    val hasLinkBattery: Boolean? get() = if (restsBetweenCopies) null else linkBattery != null

    /** An Omi records while it is linked; a Limitless Pendant says so itself. */
    fun reportedRecording(kind: PendantKind): String = when {
        !link.isUp -> "unknown"
        kind == PendantKind.Omi || recording == RecordingState.Recording -> "recording"
        recording == RecordingState.Paused -> "paused"
        else -> "unknown"
    }

    /**
     * The recording state for the schedule: null while a linked Limitless Pendant hasn't said (asked, or not read yet,
     * as just before a lost link is noticed), which is no change to report.
     */
    fun recordingSaid(kind: PendantKind): String? = reportedRecording(kind).takeUnless {
        link.isUp && kind != PendantKind.Omi && (recording is RecordingState.Asked || recording == RecordingState.Unknown)
    }

    fun after(state: LinkState, now: Long) = when (state) {
        LinkState.LetGo -> copy(
            link = PendantLink.Resting, apartSince = null, catchUp = null, isOmiLive = false,
            isBatteryReadOnLink = false, restsBetweenCopies = true,
        )
        LinkState.Waiting -> copy(
            link = PendantLink.Away, apartSince = apartSince ?: now, catchUp = null, isOmiLive = false, isBatteryReadOnLink = false,
        )
        is LinkState.Failed -> {
            val away = copy(
                link = PendantLink.Away, apartSince = apartSince ?: now, catchUp = null, isOmiLive = false, isBatteryReadOnLink = false,
            )
            CopyFailure.of(state.cause)?.let { away.copy(failure = it, failedAt = now) } ?: away
        }
    }

    /** `left` records are still on the pendant. It answers: what went wrong before is over, or fails again. */
    fun copying(left: Long, now: Long) = copy(
        link = PendantLink.Copying, failure = null,
        catchUp = catchUp?.after(left, now) ?: if (left >= CatchUp.BACKLOG) CatchUp.of(left, now) else null,
    )

    /** A copy ended, all of it stored. */
    fun copied(now: Long, records: Int = 1) = copy(
        link = PendantLink.Held, apartSince = null, failure = null, catchUp = null,
        omi = omi.copy(copiedAt = now),
        emptyDrains = if (records > 0 || omi.isCharging == true || recording is RecordingState.Paused) 0 else emptyDrains + 1,
    )
}

/** What the pendant last said of itself, kept: shown with its time while it is away. */
@Serializable data class OmiFacts(
    val copiedAt: Long? = null,
    /** 0 to 1. */
    val storageFree: Double? = null,
    val battery: Int? = null,
    val isCharging: Boolean? = null,
    val batteryAt: Long = 0,
    /** As its firmware writes it: "3.0.24". */
    val firmware: String? = null,
    val model: String? = null,
    val firmwareAt: Long = 0,
)
