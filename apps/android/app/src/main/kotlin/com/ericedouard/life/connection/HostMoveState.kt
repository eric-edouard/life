package com.ericedouard.life.connection

import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.time.Instant

/**
 * Persisted phone-side state while the paired computer is moving to a new computer (twin of iOS `HostMoveState`).
 * Never inferred from a brief outage or timer: entered only on an explicit `hostMove.started` push or an
 * authenticated `Life-Host-Moving` header from the parked host, and cleared once a replacement host verifies
 * through pairing (`PairingStore.OF_PAIRING`) or the original host verifies active again.
 */
class HostMoveState(
    private val prefs: SharedPreferences,
    private val pairingId: () -> String?,
    private val now: () -> Long = System::currentTimeMillis,
) {
    @Serializable
    data class Record(
        val pairingId: String,
        val startedAtMs: Long,
        val lastConfirmedAtMs: Long? = null,
    )

    var record by mutableStateOf<Record?>(loadMatching(pairingId()))
        private set

    val isMoving: Boolean get() = record != null
    val startedAtMs: Long? get() = record?.startedAtMs
    val lastConfirmedAtMs: Long? get() = record?.lastConfirmedAtMs

    /** Re-aligns state with the currently active pairing (called on relaunch, unpair, or verified replacement). */
    fun syncPairing(activePairingId: String? = pairingId()) {
        synchronized(prefs) {
            if (activePairingId == null) {
                clearLocked()
                return
            }
            val saved = loadRaw()
            if (saved == null) {
                record = null
            } else if (saved.pairingId == activePairingId) {
                record = saved
            } else {
                clearLocked()
            }
        }
    }

    /** Marks the active pairing as moving (from `hostMove.started` push or `Life-Host-Moving` header). */
    fun markMoving(
        forPairingId: String? = pairingId(),
        parkedAtMs: Long? = null,
        atMs: Long = now(),
    ) {
        val target = forPairingId ?: return
        synchronized(prefs) {
            val active = pairingId()
            if (active != null && active != target) return
            val existing = loadRaw()?.takeIf { it.pairingId == target }
            val updated = Record(
                pairingId = target,
                startedAtMs = existing?.startedAtMs ?: parkedAtMs ?: atMs,
                lastConfirmedAtMs = parkedAtMs ?: atMs,
            )
            prefs.edit(commit = true) { putString(NAME, Json.encodeToString(updated)) }
            record = updated
        }
    }

    /** Applies the authenticated `Life-Host-Moving` response header from `GET /host-update`:
     * non-blank enters/refreshes moving state; null/blank clears it when the original host verified active again. */
    fun applyHostHeader(movingSince: String?, forPairingId: String, atMs: Long = now()) {
        val trimmed = movingSince?.trim().orEmpty()
        if (trimmed.isNotEmpty()) {
            val parsedMs = runCatching { Instant.parse(trimmed).toEpochMilli() }.getOrNull()
            markMoving(forPairingId = forPairingId, parkedAtMs = parsedMs, atMs = atMs)
        } else {
            noteHostActive(forPairingId)
        }
    }

    /** Clears moving state when the original host verifies active again (move cancelled and resumed). */
    fun noteHostActive(forPairingId: String) {
        synchronized(prefs) {
            val saved = loadRaw()
            if (saved != null && saved.pairingId == forPairingId) {
                clearLocked()
            }
        }
    }

    /** Brief or prolonged outages never enter or clear moving state. */
    fun noteOutage() = Unit

    fun clear() = synchronized(prefs) { clearLocked() }

    private fun clearLocked() {
        prefs.edit(commit = true) { remove(NAME) }
        record = null
    }

    private fun loadMatching(activePairingId: String?): Record? {
        if (activePairingId == null) return null
        return loadRaw()?.takeIf { it.pairingId == activePairingId }
    }

    private fun loadRaw(): Record? {
        val raw = prefs.getString(NAME, null) ?: return null
        return runCatching { Json.decodeFromString<Record>(raw) }.getOrNull()
    }

    companion object {
        const val NAME = "hostMoveState"

        fun pausedMessage(isMac: Boolean): String =
            if (isMac) "Ask Life is paused until you connect your new Mac."
            else "Ask Life is paused until you connect your new computer."

        fun connectActionTitle(isMac: Boolean): String =
            if (isMac) "Connect new Mac" else "Connect new computer"
    }
}
