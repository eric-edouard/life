package com.ericedouard.life.messaging

import com.ericedouard.life.connector.LifeAPI
import kotlinx.serialization.Serializable
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * Persists uncertain unsends per pairing in app-private storage (excluded by `res/xml/no_backup.xml`)
 * so a process restart never re-offers an unsend whose outcome is unknown.
 */
internal class UnsureUnsendsStore(private val file: File?) {
    @Serializable private data class Saved(val pairingId: String, val items: Map<String, String>)

    fun load(pairingId: String): Map<String, String> {
        val target = file ?: return emptyMap()
        if (!target.exists()) return emptyMap()
        val saved = runCatching { LifeAPI.json.decodeFromString<Saved>(target.readText()) }.getOrNull()
        if (saved == null || saved.pairingId != pairingId) {
            target.delete()
            return emptyMap()
        }
        return saved.items
    }

    /** Whether it is on disk (always, with no file to keep it in). */
    fun save(pairingId: String, items: Map<String, String>): Boolean {
        val target = file ?: return true
        if (items.isEmpty()) return target.delete() || !target.exists()
        return runCatching {
            target.parentFile?.mkdirs()
            val tmp = File(target.parentFile, "${target.name}.tmp")
            tmp.writeText(LifeAPI.json.encodeToString(Saved(pairingId, items)))
            try {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            } catch (_: Exception) {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
        }.isSuccess
    }

    fun clear() {
        file?.delete()
    }
}
