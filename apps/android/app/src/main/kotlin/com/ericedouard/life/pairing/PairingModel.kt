package com.ericedouard.life.pairing

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.maclink.PairLink
import com.ericedouard.life.maclink.MacLink
import com.ericedouard.life.toasts.Toast
import kotlinx.coroutines.CoroutineScope

/** The pairing sheet's state: the link he is asked about, or why there is none. */
class PairingModel(
    private val store: PairingStore, macLink: MacLink, private val scope: CoroutineScope, readThread: suspend () -> String?,
) {
    private val door = AppPairDoor(store, macLink, readThread)

    /** A pairing link waiting for the owner's yes, or on its way: a link never repoints the app alone. */
    var offer by mutableStateOf<PairOffer?>(null)
        private set

    /** He said yes, and it has not ended. */
    val isUnderWay get() = offer?.phase == PairOffer.Phase.Pairing

    /** Why there is nothing to pair with, in words. */
    var problem by mutableStateOf<String?>(null)

    /** When set, `PairingRoute` launches the QR scanner immediately on open (used by "Connect new computer" and move push). */
    var autoScanNext by mutableStateOf(false)

    /** A link scanned, opened or pasted: offered, else false. On first pairing from the in-app scanner, connects at once (B227). */
    fun offer(link: String, autoStartIfFirst: Boolean = false): Boolean {
        val parsed = PairLink.parse(link.trim())
        problem = if (parsed == null) "That isn’t a pairing link." else null
        // One that is no link leaves a pairing under way alone; another link takes its place.
        if (parsed == null) return false
        offer?.cancel()
        val status = store.status.value
        val isFirst = autoStartIfFirst && !status.isPairedWithLife && status.server == null && status.unread.isEmpty() && !store.isElsewhere(parsed)
        offer = PairOffer(parsed, store.isElsewhere(parsed))
        if (isFirst) start()
        return true
    }

    fun start() {
        offer?.start(scope, door)
    }

    fun dismiss() {
        offer?.cancel()
        offer = null
    }

    /** Settings closed: its offer goes. What to say of a pairing that ended behind another page (`wasSeen` false), or null. */
    fun leave(wasSeen: Boolean): Toast? {
        val ending = offer?.takeIf { !wasSeen && it.phase == PairOffer.Phase.Done }?.ending()
        dismiss()
        problem = null
        return ending
    }

    fun forget(half: Half) = try {
        store.forget(half)
    } catch (_: Kept.NotKept) {
        problem = "This phone could not forget it. Try again."
    }
}
