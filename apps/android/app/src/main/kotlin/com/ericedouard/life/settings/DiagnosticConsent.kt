package com.ericedouard.life.settings

import android.content.SharedPreferences
import androidx.core.content.edit
import java.io.File
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

const val CRASH_OUTBOX_DIR = "crash-outbox"

/** Bounded app-private outbox for crash/error diagnostics; cleared immediately on pairing change or consent off. */
class CrashOutbox(private val directory: File, private val maxFiles: Int = 20) {
    private val json = Json { encodeDefaults = true; explicitNulls = false; ignoreUnknownKeys = true }

    @Serializable
    data class Entry(
        val id: String,
        val path: String,
        val bodyJson: String,
        val occurredAtMillis: Long = 0L,
    )

    @Synchronized fun enqueue(
        id: String,
        path: String,
        bodyJson: String,
        occurredAtMillis: Long = System.currentTimeMillis(),
    ) {
        directory.mkdirs()
        val existing = directory.listFiles()?.filter { it.isFile && it.name.endsWith(".json") }
            ?.sortedBy { it.lastModified() }.orEmpty()
        if (existing.size >= maxFiles) {
            existing.take(existing.size - maxFiles + 1).forEach { runCatching { it.delete() } }
        }
        val safeId = id.replace(Regex("[^A-Za-z0-9_-]"), "_")
        val file = File(directory, "$safeId.json")
        runCatching { file.writeText(json.encodeToString(Entry(id, path, bodyJson, occurredAtMillis))) }
    }

    @Synchronized fun list(): List<Entry> =
        directory.listFiles()?.filter { it.isFile && it.name.endsWith(".json") }
            ?.sortedBy { it.lastModified() }
            ?.mapNotNull { runCatching { json.decodeFromString<Entry>(it.readText()) }.getOrNull() }
            .orEmpty()

    @Synchronized fun remove(id: String) {
        val safeId = id.replace(Regex("[^A-Za-z0-9_-]"), "_")
        runCatching { File(directory, "$safeId.json").delete() }
    }

    @Synchronized fun clear() {
        if (directory.exists()) directory.deleteRecursively()
    }
}

/** A live paired answer grants permission. Persist stops and the local crash cutoff, never permission. */
class DiagnosticConsent(
    private val prefs: SharedPreferences,
    private val outbox: CrashOutbox,
    private val nowMillis: () -> Long = System::currentTimeMillis,
) {
    class Period(val start: Long, val since: Long = start)
    @Volatile var diagnosticsPeriod: Period? = null
        private set
    @Volatile var usagePeriod: Period? = null
        private set
    val isDiagnosticsOn get() = diagnosticsPeriod != null
    val isAnalyticsOn get() = usagePeriod != null
    val diagnosticsSinceMs get() = diagnosticsPeriod?.since ?: 0L

    var lastExitTimestampMs: Long
        get() = prefs.getLong(KEY_LAST_EXIT, 0L)
        set(value) = prefs.edit { putLong(KEY_LAST_EXIT, value) }

    private val pending = mutableSetOf<String>()

    @Synchronized fun choosing(key: String, on: Boolean) {
        pending.add(key)
        if (on) return
        val errors = key == ERRORS
        val period = if (errors) diagnosticsPeriod else usagePeriod
        if (errors) diagnosticsPeriod = null else usagePeriod = null
        prefs.edit {
            putLong("paused.$key", period?.start ?: prefs.getLong("paused.$key", Long.MAX_VALUE))
            if (errors) remove(KEY_PERIOD)
        }
        discard(if (errors) "/diagnostics" else "/events")
    }

    @Synchronized fun answered(key: String, enabled: Boolean) {
        pending.remove(key)
        if (enabled) prefs.edit { remove("paused.$key") }
    }

    private fun discard(path: String) {
        outbox.list().filter { it.path == path }.forEach { outbox.remove(it.id) }
    }

    private fun current(key: String, held: Period?, on: Boolean?, start: Long?): Period? {
        if (key in pending) return held
        val blocked = prefs.getLong("paused.$key", 0L)
        val valid = on == true && start != null && start > blocked
        if (blocked != 0L && (on == false || valid)) prefs.edit { remove("paused.$key") }
        if (!valid || start == null) return null
        if (held?.start == start) return held
        if (key == USAGE) return Period(start)
        // Historical exits can predate our first live permission, even on a newly paired phone.
        if (prefs.getLong(KEY_PERIOD, 0L) == start && prefs.getLong(KEY_SINCE, 0L) >= start) {
            return Period(start, prefs.getLong(KEY_SINCE, 0L))
        }
        val since = maxOf(start, nowMillis())
        prefs.edit {
            putLong(KEY_PERIOD, start)
            putLong(KEY_SINCE, since)
        }
        return Period(start, since)
    }

    @Synchronized fun update(errors: Boolean?, diagnosticsSince: Long?, usage: Boolean?, analyticsSince: Long?) {
        diagnosticsPeriod = current(ERRORS, diagnosticsPeriod, errors, diagnosticsSince)
        usagePeriod = current(USAGE, usagePeriod, usage, analyticsSince)
        if (diagnosticsPeriod == null && prefs.contains(KEY_PERIOD)) prefs.edit { remove(KEY_PERIOD) }
        if (errors == false) discard("/diagnostics")
        if (usage == false) discard("/events")
    }

    @Synchronized fun enqueue(period: Period, id: String, body: String, at: Long) {
        if (period === diagnosticsPeriod && at >= period.since) {
            outbox.enqueue(id, "/diagnostics", body, occurredAtMillis = at)
        }
    }

    @Synchronized fun clear() {
        diagnosticsPeriod = null
        usagePeriod = null
        pending.clear()
        prefs.edit {
            remove("paused.$ERRORS")
            remove("paused.$USAGE")
            remove(KEY_LAST_EXIT)
            remove(KEY_PERIOD)
            remove(KEY_SINCE)
        }
        outbox.clear()
    }

    companion object {
        private const val KEY_PERIOD = "crashDiagnosticsPeriod"
        private const val KEY_SINCE = "crashDiagnosticsSinceMs"
        const val ERRORS = "reporting.diagnostics"
        const val USAGE = "reporting.analytics"
        const val KEY_LAST_EXIT = "crashLastExitMs"
    }
}
