package com.ericedouard.life.pendant

/** Pendant warning thresholds from phone settings so `pendant/` stays decoupled from `settings/`. */
interface PendantThresholds {
    val pendantBatteryWarning: Int?
    val pendantStorageWarning: Int?
}

/**
 * What the Pendant page says of the pendant at one moment: its state in one line, and each problem once with what to do.
 * Nothing unknown is said as fine. The iPhone's `PendantReading` and `CaptureCondition`, for what an Omi can say.
 */
data class PendantReading(val line: Line, val problems: List<PendantProblem>) {
    sealed interface Line {
        data object NoPendant : Line
        data object SyncOff : Line

        /** Nothing confirmed yet. */
        data object Checking : Line
        data class Syncing(val percent: Int) : Line
        data class SyncedAt(val at: Long) : Line
        data object OutOfRange : Line

        /** For a reason on this side, or its own fault: a problem below says it. */
        data object NotConnected : Line
        data object Full : Line

        /** With no time: nothing says when it paused, only when it last said so. */
        data object Paused : Line
    }

    /** On Settings' home and over the tabs: the page's own line, and what he can do about it, if anything. A pause is his choice,
     * and a pendant left in another room is nothing to fix: neither needs him. */
    internal fun inShort(uploadError: String?, isSyncOn: Boolean, clock: (Long) -> String): InShort {
        val todo = if (!isSyncOn) null else problems.firstOrNull { it != PendantProblem.OutOfRange }?.todo ?: "The last upload failed.".takeIf { uploadError != null }
        val said = line.words(clock)
        return InShort(if (todo == null) said else "$said. $todo", needsHim = todo != null, isOn = isSyncOn)
    }

    data class InShort(val words: String, val needsHim: Boolean, val isOn: Boolean)

    companion object {
        /** A shorter loss stays quiet. */
        const val OUT_OF_RANGE_MILLIS = 2 * 60_000L

        /** Consecutive zero-record drains before warning that the pendant may have stopped recording (#4635). */
        const val EMPTY_DRAINS_WARNING = 3

        /** Free, 0 to 1: from here it has no room left. */
        private const val FULL = 0.01
        private const val PHONE_LOW_BYTES = 1L shl 30

        /** One that still connects fails again within this: tries are at most `COPY_EVERY_MILLIS` apart. */
        private const val FAILURE_FRESH_MILLIS = 2 * LinkKeeper.COPY_EVERY_MILLIS

        fun of(
            status: PendantStatus, hasPendant: Boolean, isSyncOn: Boolean, access: NearbyAccess, settings: PendantThresholds, now: Long,
            hasUnheardForADay: Boolean = false,
        ): PendantReading {
            val needsSettings = access.needsSettings(isSyncOn)
            if (!isSyncOn) {
                val line = if (hasPendant) Line.SyncOff else Line.NoPendant
                return PendantReading(line, listOfNotNull(PendantProblem.NotAllowed.takeIf { needsSettings }))
            }
            if (needsSettings) return PendantReading(if (hasPendant) Line.NotConnected else Line.NoPendant, listOf(PendantProblem.NotAllowed))
            if (!hasPendant) return PendantReading(Line.NoPendant, listOfNotNull(PendantProblem.BluetoothOff.takeIf { status.link == PendantLink.BluetoothOff }))
            val isFar = status.apartSince?.let { now - it >= OUT_OF_RANGE_MILLIS } == true
            val isFailureOver = when (status.failure) {
                // While it is away for hours, a try that went wrong before is no longer the reason.
                CopyFailure.NotAnswering, CopyFailure.Interrupted, CopyFailure.CantSave -> isFar && now - status.failedAt >= FAILURE_FRESH_MILLIS
                // He made room since: no copy has to tell.
                CopyFailure.PhoneFull -> status.phoneFree?.let { it > Outbox.MIN_FREE_BYTES } == true
                else -> false
            }
            val free = status.omi.storageFree
            val storageLevel = settings.pendantStorageWarning ?: PendantAlerts.STORAGE_WARNING
            val link = when {
                status.link == PendantLink.BluetoothOff -> PendantProblem.BluetoothOff
                status.link == PendantLink.Copying -> null
                status.failure != null && !isFailureOver -> PendantProblem.Copy(status.failure)
                isFar -> PendantProblem.OutOfRange
                else -> null
            }
            val problems = listOfNotNull(
                link,
                PendantProblem.NoAudioArriving.takeIf {
                    link == null &&
                        status.emptyDrains >= EMPTY_DRAINS_WARNING &&
                        status.omi.isCharging != true &&
                        status.recording !is RecordingState.Paused
                },
                PendantProblem.RecordingUnconfirmed(isHere = status.link.isUp).takeIf { status.recording is RecordingState.Failed },
                PendantProblem.PhoneStorageLow.takeIf { status.phoneFree?.let { it < PHONE_LOW_BYTES } == true && link != PendantProblem.Copy(CopyFailure.PhoneFull) },
                when {
                    // How full it was is no news of a storage that doesn't answer.
                    free == null || status.failure == CopyFailure.StorageNotReady -> null
                    free < FULL -> PendantProblem.PendantFull
                    storageLevel > 0 && free * 100 < 100 - storageLevel -> PendantProblem.PendantStorageLow
                    else -> null
                },
                PendantProblem.UnheardVoices.takeIf { hasUnheardForADay },
            )
            val line = when {
                status.catchUp != null -> Line.Syncing((status.catchUp.done * 100).toInt().coerceAtMost(99))
                link == PendantProblem.OutOfRange -> Line.OutOfRange
                link != null -> Line.NotConnected
                free != null && free < FULL -> Line.Full
                status.recording is RecordingState.Paused -> Line.Paused
                status.omi.copiedAt != null -> Line.SyncedAt(status.omi.copiedAt)
                else -> Line.Checking
            }
            return PendantReading(line, problems)
        }
    }
}

/** Whether Android lets Life use Nearby devices. `NotAsked`: not now, but Android still asks, also once he said no. `Refused`:
 * for good, it asks no more. */
enum class NearbyAccess {
    Allowed, NotAsked, Refused;

    /** Whether he is sent to Android's Settings. With sync off, turning it on asks, while Android still does. */
    fun needsSettings(isSyncOn: Boolean) = if (isSyncOn) this != Allowed else this == Refused
}

/** What a button can do about a problem. */
enum class PendantFix(val label: String) {
    OpenSettings("Open settings"),
    TurnOnBluetooth("Turn on Bluetooth"),
    FreeSpace("Free some space"),
    SyncNow("Try again"),
    PairAgain("Pair again"),
    OpenNewVoices("New voices"),
}

/** A problem: what it means, and what to do about it. */
sealed class PendantProblem(val means: String, val todo: String, val fix: PendantFix? = null) {
    data object NotAllowed : PendantProblem(
        "Nearby devices is off for Life, so it can’t reach your pendant.", "Allow Nearby devices for Life.", PendantFix.OpenSettings,
    )

    data object BluetoothOff : PendantProblem(
        "Bluetooth is off, so Life can’t reach your pendant.", "Turn on Bluetooth.", PendantFix.TurnOnBluetooth,
    )

    data object OutOfRange : PendantProblem("Your phone can’t reach your pendant.", "Bring it within a few metres.")

    /** `isHere`: its link is up, so the page has the Recording switch. */
    data class RecordingUnconfirmed(val isHere: Boolean) : PendantProblem(
        "Your pendant never confirmed that it paused or resumed.",
        if (isHere) "Try the Recording switch again." else "Bring it near your phone, then try again.",
    )

    data object PhoneStorageLow : PendantProblem(
        "Life needs space on this phone to save new recordings.", "Free some space.", PendantFix.FreeSpace,
    )

    data object PendantStorageLow : PendantProblem("Your pendant’s storage is almost full.", "Keep it near your phone so it can sync.")

    data object PendantFull : PendantProblem(
        "Your pendant’s storage is full. It can’t hold new audio without losing some.", "Keep it near your phone until it syncs.",
    )

    /** Several drains in a row connected and brought zero new records while worn (#4635). */
    data object NoAudioArriving : PendantProblem(
        "Your pendant connected several times in a row with no new audio, so it may have stopped recording.",
        "Turn the pendant off and on.",
    )

    /** Oldest unheard conversation under "My conversations" ended over 24 hours ago. */
    data object UnheardVoices : PendantProblem(
        "Life couldn’t check some voices for a day.",
        "Open New voices to keep or delete them.",
        PendantFix.OpenNewVoices,
    )

    /** The last copy failed. */
    data class Copy(val failure: CopyFailure) : PendantProblem(
        when (failure) {
            CopyFailure.NotAnswering -> "Your pendant connected but didn’t answer in time."
            CopyFailure.NotBonded -> "This phone is no longer paired with your pendant."
            CopyFailure.StorageNotReady -> "Your Omi’s storage didn’t answer, so it may not be recording."
            CopyFailure.PhoneFull -> "This phone is full, so Life can’t save your recordings."
            CopyFailure.CantSave -> "Life couldn’t save a recording on this phone."
            is CopyFailure.TooOld -> "This Omi runs firmware ${failure.version}, too old for Life to read its recordings."
            CopyFailure.Interrupted -> "The last sync stopped before the end."
        },
        when (failure) {
            CopyFailure.NotAnswering -> "Keep it close and try again."
            CopyFailure.NotBonded -> "Pair it again."
            CopyFailure.StorageNotReady -> "Turn the Omi off and on."
            CopyFailure.PhoneFull, CopyFailure.CantSave -> "Free some space on this phone."
            is CopyFailure.TooOld -> if (failure.canUpdate) "Update it on the Pendant page." else "Life can’t use or update this one."
            CopyFailure.Interrupted -> "Keep your pendant close and try again. If it stops each time, restart it."
        },
        when (failure) {
            CopyFailure.PhoneFull, CopyFailure.CantSave -> PendantFix.FreeSpace
            CopyFailure.NotBonded -> PendantFix.PairAgain
            is CopyFailure.TooOld -> null
            else -> PendantFix.SyncNow
        },
    )
}
