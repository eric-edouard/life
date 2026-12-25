package com.ericedouard.life.settings.privacy

import android.content.SharedPreferences
import com.ericedouard.life.maclink.Seal
import java.security.MessageDigest
import java.util.Base64
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * Hardware-backed sealed store for the computer's backup recovery keys (`BackupKeys.swift`, B221/B238).
 * Intentionally NOT listed in `PairingStore.OF_PAIRING`: a recovery key must survive unpairing a dead computer.
 * Never logs, prints, or returns keys from `list()`.
 */
class BackupKeys(
    private val prefs: SharedPreferences,
    private val seal: Seal,
    private val nowMillis: () -> Long = System::currentTimeMillis,
) {
    /** Metadata only: never carries the recovery key itself. */
    @Serializable
    data class Kept(
        val id: String,
        val place: String,
        val keptAtMillis: Long? = null,
    )

    /** Seals `key`, writes it, checks `commit()`, and verifies exact read-back. Heals a corrupted slot on retry. */
    fun keep(key: String, place: String): Boolean = synchronized(prefs) {
        if (key.isBlank()) return false
        val id = idOf(key)
        val existing = loadMeta()
        val hasMeta = existing.any { it.id == id }
        if (hasMeta && read(id) == key) return true
        val prevValue = prefs.getString(keyPref(id), null)
        val prevMeta = prefs.getString(META_KEY, null)
        val sealedKey = runCatching { Base64.getEncoder().encodeToString(seal.close(key.toByteArray(Charsets.UTF_8))) }
            .getOrNull() ?: return false
        val updated = if (hasMeta) existing
        else listOf(Kept(id = id, place = place.ifBlank { "Backup" }, keptAtMillis = nowMillis())) + existing
        val committed = prefs.edit()
            .putString(keyPref(id), sealedKey)
            .putString(META_KEY, Json.encodeToString(updated))
            .commit()
        if (!committed) {
            prefs.edit().apply {
                if (prevValue == null) remove(keyPref(id)) else putString(keyPref(id), prevValue)
                if (prevMeta == null) remove(META_KEY) else putString(META_KEY, prevMeta)
            }.commit()
            return false
        }
        return read(id) == key
    }

    /** Every stored backup metadata row, newest first; never decrypts or returns the keys. */
    fun list(): List<Kept> = synchronized(prefs) {
        loadMeta().sortedByDescending { it.keptAtMillis ?: Long.MIN_VALUE }
    }

    /** Decrypts and returns the recovery key for `id`. Call ONLY after authenticating the device owner. */
    fun read(id: String): String? = synchronized(prefs) {
        val raw = prefs.getString(keyPref(id), null) ?: return null
        val bytes = runCatching { Base64.getDecoder().decode(raw) }.getOrNull() ?: return null
        return runCatching { String(seal.open(bytes), Charsets.UTF_8) }.getOrNull()
    }

    private fun loadMeta(): List<Kept> =
        prefs.getString(META_KEY, null)?.let { runCatching { Json.decodeFromString<List<Kept>>(it) }.getOrNull() }.orEmpty()

    companion object {
        internal const val META_KEY = "backupKeys.meta"
        private const val VALUE_PREFIX = "backupKeys.val."

        private fun keyPref(id: String) = "$VALUE_PREFIX$id"

        /** Names a key without revealing it (first 8 bytes of SHA-256 hex, matching iOS `BackupKeys.id(of:)`). */
        fun idOf(key: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(key.toByteArray(Charsets.UTF_8))
            return digest.take(8).joinToString("") { "%02x".format(it) }
        }
    }
}
