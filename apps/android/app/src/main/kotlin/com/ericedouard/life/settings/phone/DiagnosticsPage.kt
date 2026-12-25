package com.ericedouard.life.settings.phone

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.os.Build
import android.os.PersistableBundle
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.BuildConfig
import com.ericedouard.life.connection.ConnectionCheck
import com.ericedouard.life.connection.checkConnection
import com.ericedouard.life.maclink.AppMacLink
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pendant.PendantStatus
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Pure diagnostics row and report builder for `PhonePage.Diagnostics` (rows B208, B209, B210). */
internal data class DiagnosticsRow(
    val title: String,
    val word: String,
    val isFlagged: Boolean = false,
    val isOk: Boolean = false,
)

internal object DiagnosticsReport {
    const val NEEDS_ATTENTION = "Needs attention"
    const val EVERYTHING_WORKS = "Everything works"

    private val BEARER_TOKEN = Regex("""(?i)\bbearer\s+\S+""")
    private val URL_TOKEN = Regex("""(?i)(?:https?|life)://\S+""")
    private val EMAIL = Regex("""[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}""")
    private val IPV4 = Regex("""\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b""")
    private val MAC = Regex("""\b(?:[0-9A-Fa-f]{2}[:\-]){5}[0-9A-Fa-f]{2}\b""")
    private val JWT_TOKEN = Regex("""\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b""")
    private val LONG_HEX = Regex("""\b[0-9A-Fa-f]{24,}\b""")
    private val BASE64URL_TOKEN = Regex("""(?<![A-Za-z0-9_.-])(?=[A-Za-z0-9_-]*[0-9_-])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_.-])""")

    /** Strips secrets, tokens, addresses, URLs, `life://` URIs, JWTs, emails, IPs, and MACs before copying or reporting. */
    fun redact(text: String): String = text
        .replace(BEARER_TOKEN, "Bearer [redacted]")
        .replace(URL_TOKEN, "[address]")
        .replace(EMAIL, "[email]")
        .replace(MAC, "[device]")
        .replace(IPV4, "[ip]")
        .replace(JWT_TOKEN, "[token]")
        .replace(LONG_HEX, "[id]")
        .replace(BASE64URL_TOKEN, "[token]")

    fun build(
        lifeCheck: ConnectionCheck?,
        voiceCheck: ConnectionCheck?,
        isChecking: Boolean,
        pendant: PendantStatus,
        hasKnownPendant: Boolean,
        version: String,
    ): List<DiagnosticsRow> {
        val rows = mutableListOf(
            connectionRow("Life answers", lifeCheck, isChecking),
            connectionRow("Pendant server", voiceCheck, isChecking),
            pendantRow(pendant, hasKnownPendant),
        )
        if (hasKnownPendant) {
            rows += uploadsRow(pendant)
            rows += waitingRow(pendant)
        }
        rows += DiagnosticsRow("Build", version)
        return rows
    }

    fun summary(rows: List<DiagnosticsRow>): String? {
        if (rows.any { it.isFlagged }) return NEEDS_ATTENTION
        val core = rows.filter { (it.title == "Life answers" || it.title == "Pendant server") && it.word != "Not paired" }
        return if (core.isNotEmpty() && core.all { it.isOk }) EVERYTHING_WORKS else null
    }

    /** Formats a clipboard-safe report with no token, URL, email, IP, or Bluetooth address (row B210). */
    fun copyText(version: String, rows: List<DiagnosticsRow>): String {
        val lines = buildList {
            add(version)
            rows.filter { it.title != "Build" }.forEach { add("${it.title}: ${it.word}") }
        }
        return redact(lines.joinToString("\n"))
    }

    fun durationWords(millis: Long): String {
        if (millis <= 0L) return "None"
        val minutes = (millis / 60_000L).toInt()
        if (minutes < 1) return "Under 1 min"
        val hours = minutes / 60
        val remMin = minutes % 60
        return when {
            hours == 0 -> "$minutes min"
            remMin == 0 -> if (hours == 1) "1 hour" else "$hours hours"
            else -> "${hours}h ${remMin}m"
        }
    }

    private fun connectionRow(title: String, check: ConnectionCheck?, isChecking: Boolean): DiagnosticsRow = when {
        isChecking -> DiagnosticsRow(title, "Checking…")
        check == null -> DiagnosticsRow(title, "Not paired")
        check.found == ConnectionCheck.Found.Works -> DiagnosticsRow(title, "Works", isOk = true)
        else -> DiagnosticsRow(title, check.found.word, isFlagged = true)
    }

    private fun pendantRow(status: PendantStatus, hasKnownPendant: Boolean): DiagnosticsRow = when {
        !hasKnownPendant -> DiagnosticsRow("Pendant connection", "None paired")
        status.link.isUp -> DiagnosticsRow("Pendant connection", "Connected", isOk = true)
        status.omi.copiedAt != null -> DiagnosticsRow("Pendant connection", "Between syncs", isOk = true)
        else -> DiagnosticsRow("Pendant connection", "Not connected")
    }

    private fun uploadsRow(status: PendantStatus): DiagnosticsRow = when {
        status.uploadError != null -> DiagnosticsRow("Uploads", "Failing", isFlagged = true)
        status.queued > 0L -> DiagnosticsRow("Uploads", "Waiting to send")
        status.lastUpload != null -> DiagnosticsRow("Uploads", "Fine", isOk = true)
        else -> DiagnosticsRow("Uploads", "Not started")
    }

    private fun waitingRow(status: PendantStatus): DiagnosticsRow {
        val word = when {
            status.queued == 0L -> "None"
            status.recordMillis <= 0L -> "Unknown"
            else -> durationWords(status.queued * status.recordMillis)
        }
        return DiagnosticsRow("Audio waiting on the phone", word)
    }
}

/** Single checks page combining Life, voice server, pendant, pending audio, and app version (B208, B209, B210). */
@Composable
internal fun DiagnosticsContent(app: App) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val pendant by app.store.pendant.status.collectAsStateWithLifecycle()
    val chosenPendant by app.store.pendant.chosen.collectAsStateWithLifecycle()
    val hasKnownPendant = chosenPendant != null
    val version = remember { "Build ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE}) · Android ${Build.VERSION.RELEASE}" }

    var lifeCheck by remember { mutableStateOf<ConnectionCheck?>(null) }
    var voiceCheck by remember { mutableStateOf<ConnectionCheck?>(null) }
    var isChecking by remember { mutableStateOf(false) }
    var isCopied by remember { mutableStateOf(false) }

    suspend fun runAll() {
        if (isChecking) return
        isChecking = true
        isCopied = false
        try {
            coroutineScope {
                val macLink = AppMacLink.of(context)
                val lifeJob = async {
                    checkConnection(Half.Life, app.store::api, { app.store.pairing.pairing }, macLink, { app.store.network.isThere })
                }
                val voiceJob = async {
                    checkConnection(Half.Voice, app.store::api, { app.store.pairing.pairing }, macLink, { app.store.network.isThere })
                }
                lifeCheck = lifeJob.await()
                voiceCheck = voiceJob.await()
            }
        } finally {
            isChecking = false
        }
    }

    WhileInFront { runAll() }

    val rows = remember(lifeCheck, voiceCheck, isChecking, pendant, hasKnownPendant, version) {
        DiagnosticsReport.build(lifeCheck, voiceCheck, isChecking, pendant, hasKnownPendant, version)
    }
    val summary = remember(rows) { DiagnosticsReport.summary(rows) }

    PageFrame(app, "Diagnostics") { padding ->
        ScrollingColumn(padding) {
            summary?.let {
                Said(it, isLarge = true, isProblem = it == DiagnosticsReport.NEEDS_ATTENTION)
            }
            SettingsHeading("Checks")
            for (row in rows) {
                PlainRow(row.title, row.word, isFlagged = row.isFlagged)
            }
            Pill(
                if (isChecking) "Checking…" else "Run all checks",
                primary = summary == DiagnosticsReport.NEEDS_ATTENTION,
                Modifier.inset.padding(vertical = 4.dp),
            ) {
                if (!isChecking) scope.launch { runAll() }
            }
            Pill(
                if (isCopied) "Copied" else "Copy report",
                primary = false,
                Modifier.inset.padding(vertical = 4.dp),
            ) {
                val clip = ClipData.newPlainText("Life diagnostics", DiagnosticsReport.copyText(version, rows)).apply {
                    // Explicit non-sensitive mark: redacted report contains no token, address, or personal data.
                    description.extras = PersistableBundle().apply {
                        putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, false)
                    }
                }
                context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(clip)
                isCopied = true
                scope.launch {
                    delay(1_500L)
                    isCopied = false
                }
            }
            QuietNote("Reports leave out tokens, addresses, and anything personal.")
        }
    }
}
