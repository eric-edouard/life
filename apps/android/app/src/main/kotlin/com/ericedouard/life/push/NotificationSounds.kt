package com.ericedouard.life.push

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.media.AudioAttributes
import androidx.core.content.FileProvider
import androidx.core.content.edit
import com.ericedouard.life.connector.LifeCredentials
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsView
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * What each notification plays (docs/glossary.md, "notification sound"), as Swift's `NotificationSounds`. Android ties a
 * sound to a channel once and for good, so each sound has a channel of its own beside the ordinary one (`messages~snd_…`).
 * The ordinary one stays the owner's switch: whatever he made of it in Android's settings is read again at each
 * notification. A sound is named by its content, so a file once here is kept while the pairing lasts. Whatever goes
 * wrong, the notification plays the ordinary channel's sound.
 */
class NotificationSounds(
    private val context: Context,
    private val prefs: SharedPreferences,
    private val pairing: () -> LifeCredentials?,
    /** Reads sound `id` from Life into a file, whole or not at all; throws when it can't. */
    private val download: suspend (id: String, to: File) -> Unit,
) {
    @Serializable
    private data class Chosen(val origin: String, val clientId: String, val kinds: Map<String, String>, val names: Map<String, String>)

    private val manager = context.getSystemService(NotificationManager::class.java)
    private val directory = File(context.filesDir, "notification-sounds")
    private val downloading = Mutex()

    /** Keeps his choice for each kind (`phone.notificationSounds`) and what each sound is called. */
    fun follow(view: SettingsView, origin: String, clientId: String) {
        val setting = view.setting(SettingsMap.NOTIFICATION_SOUNDS)
        val kinds = (setting?.value as? JsonObject).orEmpty().mapNotNull { (kind, sound) ->
            (sound as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.let { kind to it }
        }.toMap()
        val chosen = Chosen(origin, clientId, kinds, setting?.sounds.orEmpty().associate { it.id to it.name })
        prefs.edit { putString(KEY, Json.encodeToString(chosen)) }
    }

    private fun chosen(): Chosen? {
        val credentials = pairing() ?: return null
        val kept = prefs.getString(KEY, null)?.let { runCatching { Json.decodeFromString<Chosen>(it) }.getOrNull() }
        return kept?.takeIf { it.origin == credentials.endpoint.origin && it.clientId == credentials.endpoint.clientId }
    }

    /** The sound of a notification of `kind` (a push's, or `reminder`): `own`, its card's, reminder's or chat's, before his
     * choice for the kind. Null: none chosen. */
    fun soundOf(own: String?, kind: String?, isDraftReady: Boolean = false): String? {
        if (own != null) return own
        val kinds = chosen()?.kinds ?: return null
        return keysOf(kind, isDraftReady).firstNotNullOfOrNull(kinds::get)
    }

    /** The channel that plays `sound` in place of `ordinary`, which exists: `ordinary` itself when none is chosen, its file is
     * not here, or he turned `ordinary` off or down to silence. */
    fun channel(ordinary: String, sound: String?): String {
        val id = ownChannel(ordinary, sound) ?: return ordinary
        val file = sound?.let(::fileOf) ?: return ordinary
        val base = manager.getNotificationChannel(ordinary) ?: return ordinary
        return runCatching {
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
            // What plays a notification's sound is the system's own screen: a leave that ends with a restart, so given each time.
            context.grantUriPermission(SYSTEM_UI, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            val name = chosen()?.names?.get(sound)
            // Made again, Android takes only the name and a lower importance, and neither over his own change.
            manager.createNotificationChannel(
                NotificationChannel(id, "${base.name}: ${name ?: "own sound"}", base.importance).apply {
                    setSound(
                        uri,
                        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build(),
                    )
                    enableVibration(base.shouldVibrate())
                    lockscreenVisibility = base.lockscreenVisibility
                },
            )
            used(id)
            id
        }.getOrDefault(ordinary)
    }

    /** The id `channel` plays `sound` on beside `ordinary`, made yet or not; null when `ordinary` itself plays. */
    fun ownChannel(ordinary: String, sound: String?): String? {
        if (sound?.let(::fileOf)?.exists() != true) return null
        val base = manager.getNotificationChannel(ordinary) ?: return null
        return if (base.importance < NotificationManager.IMPORTANCE_DEFAULT) null else "$ordinary$MARK$sound"
    }

    /** Only past `MOST_CHANNELS` does the one unused for longest go: with it goes what he changed on it. */
    @Synchronized
    private fun used(id: String) {
        val before = prefs.getString(CHANNELS, null)?.split('\n').orEmpty().filter { it.isNotEmpty() }
        if (before.lastOrNull() == id) return
        val now = before - id + id
        now.dropLast(MOST_CHANNELS).forEach(manager::deleteNotificationChannel)
        prefs.edit { putString(CHANNELS, now.takeLast(MOST_CHANNELS).joinToString("\n")) }
    }

    /** Has the files of `sounds` here, waiting `within` at most: his words never wait longer for a sound. */
    suspend fun fetch(sounds: Collection<String?>, within: Long = WAIT_MILLIS) {
        val missing = sounds.filterNotNull().distinct().mapNotNull(::fileOf).filterNot { it.exists() }
        if (missing.isEmpty()) return
        withTimeoutOrNull(within) {
            downloading.withLock {
                directory.mkdirs()
                for (file in missing) if (!file.exists()) attemptDownload(file)
            }
        }
    }

    /** Sound `id`'s audio, to hear it; throws when it can't be had. */
    suspend fun audio(id: String): ByteArray {
        fetch(listOf(id), within = 20_000)
        return checkNotNull(fileOf(id)).readBytes()
    }

    private suspend fun attemptDownload(file: File) {
        try {
            download(file.nameWithoutExtension, file)
        } catch (stopped: CancellationException) {
            throw stopped
        } catch (_: Exception) {
            // Out of reach, or gone: the ordinary sound plays.
        }
    }

    /** Has the sound of every kind here: some pushes are shown with no read of Life, so theirs must be here before. */
    suspend fun fetchChosen() = fetch(chosen()?.kinds?.values.orEmpty(), within = 60_000)

    /** The pairing is over: its sounds go, and their channels. */
    @Synchronized
    fun clear() {
        prefs.getString(CHANNELS, null)?.split('\n').orEmpty().filter { MARK in it }.forEach(manager::deleteNotificationChannel)
        prefs.edit(commit = true) { remove(KEY); remove(CHANNELS) }
        directory.deleteRecursively()
    }

    /** Only an id Life makes names a file. */
    private fun fileOf(sound: String): File? = if (ID.matches(sound)) File(directory, "$sound.wav") else null

    companion object {
        /** `PushKind`s have their own; this phone's reminders share this one. */
        const val REMINDER = "reminder"
        internal const val KEY = "notificationSounds"
        internal const val CHANNELS = "notificationSoundChannels"
        private const val MARK = "~"
        private const val MOST_CHANNELS = 40
        private const val WAIT_MILLIS = 2_000L
        private const val SYSTEM_UI = "com.android.systemui"
        private val ID = Regex("^snd_[0-9a-f]{16}$")

        internal fun keysOf(kind: String?, isDraftReady: Boolean): List<String> = when (kind) {
            PushKind.CHAT_MESSAGE.wire -> listOf("message")
            PushKind.CARD.wire -> if (isDraftReady) listOf("draftReady", "request") else listOf("request")
            PushKind.ANSWERED.wire -> listOf("answer")
            PushKind.FAILED.wire -> listOf("failure", "answer")
            PushKind.APPOINTMENT.wire -> listOf("calendar")
            PushKind.EXACT_ALERT.wire -> listOf("exactAlert")
            PushKind.PENDANT_WAITS.wire -> listOf("voiceWaiting")
            REMINDER -> listOf("reminder")
            else -> emptyList()
        }
    }
}
