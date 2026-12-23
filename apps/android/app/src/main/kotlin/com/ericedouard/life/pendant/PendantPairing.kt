package com.ericedouard.life.pendant

/** A pendant heard nearby. `signal` in dBm: nearer zero is closer. */
data class HeardPendant(val kind: PendantKind, val address: String, val name: String?, val signal: Int)

/** The list with one more heard, closest first. Once he sees it (`isShown`) nothing moves under his finger: a new one goes last. */
fun List<HeardPendant>.hearing(pendant: HeardPendant, isShown: Boolean): List<HeardPendant> = when {
    isShown -> if (any { it.address == pendant.address }) this else this + pendant
    else -> (filter { it.address != pendant.address } + pendant).sortedByDescending { it.signal }
}

/** Where pairing a pendant stands, as the iPhone's `PendantPairing`. He always picks: a neighbour's heard alone is never taken. */
sealed interface PendantPairing {
    /** Android hasn't let Life use Nearby devices yet. */
    data object Asking : PendantPairing
    data object Looking : PendantPairing
    data class Choosing(val heard: List<HeardPendant>) : PendantPairing
    data object Pairing : PendantPairing
    data object Paired : PendantPairing
    data class Failed(val reason: Reason) : PendantPairing

    /** Why it gave up: what to do about it, in words. */
    sealed class Reason(val words: String, val fix: PendantFix? = null) {
        data object NotAllowed : Reason(
            "Nearby devices is off for Life. Open settings, allow it, then come back.", PendantFix.OpenSettings,
        )

        data object BluetoothOff : Reason("Bluetooth is off on this phone.", PendantFix.TurnOnBluetooth)

        data object NoneHeard : Reason(
            "No pendant found.\n\n" +
                "Omi: a steady red light, or blinking slowly? Charge it beside this phone and scan again. " +
                "No light? Press its button or set it on its dock. " +
                "Short red flash each second? Hold its button 3 seconds to restart. " +
                "Blue? Disconnect it from the other app or phone first.\n\n" +
                "Limitless Pendant: its light must be steady blue. Not blue? Unpair it on the phone that has it. $NEVER_RESET",
        )

        data object NothingAnswered : Reason("It did not answer. Keep it close and charged. Close its app on other phones, then try again.")

        data object DidNotPair : Reason("This phone reached the pendant, but it didn’t answer in time. Restart it, then try again.")

        data object NotBonded : Reason(
            "Android didn’t pair with it. Its light must be steady blue, and any other phone must have let go of it. Then try again. $NEVER_RESET",
        )

        data class TooOld(val version: String) : Reason("This Omi runs firmware $version, too old for Life. Update it with Life on an iPhone, then try again.")
    }

    companion object {
        /** A factory reset turns its light blue too: never the way there. */
        private const val NEVER_RESET = "Never hold its button until purple, and don’t factory reset it: that erases what hasn’t synced."

        /** How long it may take from his pick on. */
        const val GIVES_UP_MILLIS = 60_000L

        /** `isPicked`: he chose one, and `status` is about that one. */
        fun of(
            access: NearbyAccess, isBluetoothOn: Boolean, heard: List<HeardPendant>, isScanning: Boolean,
            isPicked: Boolean, status: PendantStatus, hasGivenUp: Boolean,
        ): PendantPairing {
            val failure = status.failure
            return when {
                access == NearbyAccess.Refused -> Failed(Reason.NotAllowed)
                access == NearbyAccess.NotAsked -> Asking
                // It answered: whatever goes wrong with its copy after that is the Pendant page's to say.
                isPicked && status.hasAnswered -> Paired
                !isBluetoothOn -> Failed(Reason.BluetoothOff)
                isPicked -> when {
                    failure is CopyFailure.TooOld -> Failed(Reason.TooOld(failure.version))
                    failure == CopyFailure.NotBonded -> Failed(Reason.NotBonded)
                    !hasGivenUp -> Pairing
                    failure == CopyFailure.NotAnswering -> Failed(Reason.DidNotPair)
                    else -> Failed(Reason.NothingAnswered)
                }
                heard.isNotEmpty() -> Choosing(heard)
                isScanning -> Looking
                else -> Failed(Reason.NoneHeard)
            }
        }
    }
}

/** Whether it said how its storage is, since it was chosen. */
internal val PendantStatus.hasAnswered: Boolean
    get() = omi.copiedAt != null || omi.storageFree != null || link == PendantLink.Copying || failure == CopyFailure.StorageNotReady
