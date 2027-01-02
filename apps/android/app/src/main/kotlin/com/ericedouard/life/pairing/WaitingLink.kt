package com.ericedouard.life.pairing

/** The newest link opened (a notification's too) while the phone cannot read its pairing: followed once it can. Dropped
 * when there is no pairing after all, when he pairs again meanwhile, and once it is too old to be what he is waiting for. */
class WaitingLink(private val now: () -> Long = System::currentTimeMillis) {
    private var link: String? = null
    private var keptAt = 0L

    fun keep(link: String, status: PairingStatus) {
        if (Half.Life !in status.unread) return
        this.link = link
        keptAt = now()
    }

    /** The link to follow now, once; `isPairing`: `status` comes from a pairing under way. */
    fun due(status: PairingStatus, isPairing: Boolean): String? {
        if (isPairing) link = null
        if (Half.Life in status.unread) return null
        return link.takeIf { status.life != null && now() - keptAt in 0..KEPT_MILLIS }.also { link = null }
    }

    private companion object {
        const val KEPT_MILLIS = 5 * 60_000L
    }
}
