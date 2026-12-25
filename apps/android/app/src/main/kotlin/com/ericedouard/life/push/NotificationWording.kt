package com.ericedouard.life.push

import android.content.SharedPreferences
import androidx.core.content.edit
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsView
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * Owner-chosen notification templates (`phone.notificationWording`), matching Swift's `NotificationWording.swift`.
 * Kept on disk per pairing `(origin, clientId)` and cleared on unpair or pairing change. Only the paired phone expands
 * `{original}`, after choosing the real preview or generic fallback.
 */
@Serializable
data class NotificationWording(val title: String? = null, val body: String? = null) {
    fun titleOf(original: String): String = expand(title, original)
    fun bodyOf(original: String): String = expand(body, original)

    companion object {
        fun expand(template: String?, original: String): String {
            val trimmed = template?.trim()
            if (trimmed.isNullOrEmpty()) return original
            return trimmed.replace("{original}", original)
        }

        /** Maps a wire push kind (`PushKind.wire`) to its `phone.notificationWording` key. */
        fun keyOf(kind: String?, isDraftReady: Boolean = false): String? = when (kind) {
            PushKind.ANSWERED.wire -> "answer"
            PushKind.FAILED.wire -> "failure"
            PushKind.HEARD.wire -> "heard"
            PushKind.APPOINTMENT.wire -> "calendar"
            PushKind.EXACT_ALERT.wire -> "exactAlert"
            PushKind.CARD.wire -> if (isDraftReady) "draftReady" else "requestPreviewUnavailable"
            PushKind.PENDANT_WAITS.wire -> "voiceWaiting"
            else -> null
        }

        fun fieldsOf(view: SettingsView): Map<String, NotificationWording> {
            val root = view.setting(SettingsMap.NOTIFICATION_WORDING)?.value
                ?.takeIf { it != JsonNull } as? JsonObject ?: return emptyMap()
            return root.mapNotNull { (key, value) ->
                val row = value as? JsonObject ?: return@mapNotNull null
                val title = (row["title"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
                val body = (row["body"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
                if (title == null && body == null) null else key to NotificationWording(title, body)
            }.toMap()
        }
    }
}

/** In-memory + SharedPreferences store for `NotificationWording`, isolated by `(origin, clientId)`. */
class NotificationWordingStore(private val prefs: SharedPreferences) {
    @Serializable
    private data class Cache(
        val origin: String,
        val clientId: String,
        val fields: Map<String, NotificationWording>,
    )

    @Synchronized
    fun follow(view: SettingsView, origin: String, clientId: String) {
        val fields = NotificationWording.fieldsOf(view)
        if (fields.isEmpty()) {
            clear()
            return
        }
        val cache = Cache(origin, clientId, fields)
        prefs.edit(commit = true) { putString(KEY, Json.encodeToString(cache)) }
    }

    @Synchronized
    fun save(fields: Map<String, NotificationWording>, origin: String, clientId: String) {
        if (fields.isEmpty()) {
            clear()
            return
        }
        val cache = Cache(origin, clientId, fields)
        prefs.edit(commit = true) { putString(KEY, Json.encodeToString(cache)) }
    }

    @Synchronized
    fun read(kind: String?, origin: String, clientId: String, isDraftReady: Boolean = false): NotificationWording? {
        val key = NotificationWording.keyOf(kind, isDraftReady) ?: return null
        val raw = prefs.getString(KEY, null) ?: return null
        val cache = runCatching { Json.decodeFromString<Cache>(raw) }.getOrNull() ?: return null
        if (cache.origin != origin || cache.clientId != clientId) return null
        return cache.fields[key]
    }

    @Synchronized
    fun clear() {
        prefs.edit(commit = true) { remove(KEY) }
    }

    companion object {
        const val KEY = "notificationWording"
    }
}
