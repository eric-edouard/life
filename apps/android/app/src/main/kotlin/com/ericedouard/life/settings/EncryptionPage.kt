package com.ericedouard.life.settings

import android.text.format.Formatter
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import com.ericedouard.life.signin.ComputerPasswordField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.signin.AdminRuns
import com.ericedouard.life.connector.phoneOnly
import com.ericedouard.life.connector.readable
import com.ericedouard.life.signin.MacPassword
import com.ericedouard.life.signin.OutOfPasswordManager
import com.ericedouard.life.signin.OutOfRecents
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

@Serializable
data class StorageEncryption(
    val state: String,
    val mac: Boolean = false,
    val reason: String? = null,
    val failed: Boolean = false,
    val missingBytes: Long? = null,
    val originalBytes: Long? = null,
    val swappedAt: Long? = null,
    val canEncrypt: Boolean = false,
    /** Encrypted, but the Mac shows a password window after each restart until the phone approves once. */
    val asksAtRestart: Boolean = false,
    /** Why this computer can never encrypt, in the words to show. */
    val cannotEncrypt: String? = null,
) {
    val color: Color? @Composable get() = when (state) {
        "on" -> Brand.current.ok
        "off" -> Brand.current.flag
        else -> null
    }
    val words get() = when (state) {
        "on" -> "On"
        "off" -> "Off"
        "partial" -> "Partly encrypted"
        "waiting" -> "Waiting for approval"
        "encrypting" -> "Encrypting"
        else -> "Unknown"
    }
}

@Serializable private data class ResultOfTap(val outcome: String, val freedBytes: Long? = null)


    @OptIn(ExperimentalMaterial3Api::class)
    @Composable internal fun EncryptionContent(view: SettingsView, runs: AdminRuns, link: String?, pairing: String?,
        current: () -> LifeAPI?, refresh: () -> Unit) {
        val status = view.storageEncryption
        if (status == null) {
            PlainRow("Computer", "Unknown")
            return
        }
        val context = LocalContext.current
        fun size(bytes: Long) = Formatter.formatShortFileSize(context, bytes)
        val scope = rememberCoroutineScope()
        var password by remember { mutableStateOf(TextFieldState()) }
        var busy by remember { mutableStateOf(false) }
        var note by remember { mutableStateOf<String?>(null) }
        var confirming by remember { mutableStateOf<Long?>(null) }
        LifecycleEventEffect(Lifecycle.Event.ON_STOP) { password = TextFieldState() }
        LaunchedEffect(status.state, busy) {
            repeat(1800) {
                if (!busy && status.state != "encrypting" && status.state != "waiting") return@LaunchedEffect
                delay(2000)
                refresh()
            }
        }

        fun submit(swap: Long?) {
            if (busy || link == null || pairing == null || pairing != view.readFrom) return
            val typed = password.text.toString().ifEmpty { null }
            password = TextFieldState()
            note = null
            busy = true
            scope.launch {
                try {
                    suspend fun send(secret: String?): ResultOfTap {
                        val api = current()?.takeIf { it.pairingId == pairing } ?: error("Pairing changed")
                        return readable(api.phoneOnly("/storage/encryption", buildJsonObject {
                            if (swap != null) put("deleteOriginal", swap)
                            if (secret != null) put("password", secret)
                        }, 125L, isSecret = true))
                    }
                    if (swap == null) {
                        var reported = false
                        var wasUpdating = false
                        val answer = runs.passwords.approve(typed, link, if (status.asksAtRestart) "Stop your computer asking for a password" else "Encrypt Life’s files", keepTyped = false) {
                            when (send(it).outcome) {
                                "accepted" -> MacPassword.Verdict.Accepted
                                "reported" -> {
                                    reported = true
                                    MacPassword.Verdict.NotAsked
                                }
                                "busy" -> {
                                    wasUpdating = true
                                    MacPassword.Verdict.NotAsked
                                }
                                "wrongPassword" -> MacPassword.Verdict.Refused
                                else -> MacPassword.Verdict.NotAsked
                            }
                        }
                        if (!reported && answer != MacPassword.Approval.Sent(MacPassword.Verdict.Accepted)) {
                            note = when {
                                wasUpdating -> "Life was updating"
                                answer == MacPassword.Approval.Sent(MacPassword.Verdict.Refused) -> "Wrong password"
                                else -> "Not approved"
                            }
                        }
                    } else {
                        val result = send(null)
                        note = result.freedBytes?.let { "Freed ${size(it)}" }
                            ?: if (result.outcome == "busy") "Life was updating" else "Not approved"
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    note = "Not approved"
                } finally {
                    busy = false
                    refresh()
                }
            }
        }
        @Composable fun Approval(label: String) {
            val kept = runs.isPasswordKept()
            fun proceed() {
                if (!status.canEncrypt && !status.asksAtRestart) refresh()
                else if (kept || password.text.isNotEmpty()) submit(null)
            }
            Column(Modifier.inset.padding(top = 24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if ((status.canEncrypt || status.asksAtRestart) && !kept) {
                    OutOfRecents()
                    OutOfPasswordManager(listOf(password))
                    ComputerPasswordField(password, ::proceed)
                }
                Pill(label, true, Modifier.fillMaxWidth(), onClick = ::proceed)
            }
        }
        when (status.state) {
            "on" -> {
                StoragePicture(true)
                Said(if (status.asksAtRestart) "Life’s files are encrypted. After a restart, your computer may show a window asking for a password to open them. You can close it: Life opens them by itself."
                    else "Life’s files are encrypted. Restarts work as before, with nothing to type.", isLarge = true)
                PlainRow("Computer", "On", detailColor = status.color)
                if (status.asksAtRestart) {
                    Said("Approve once with your computer’s password, and it stops asking.")
                    if (!busy) Approval("Stop asking")
                }
                status.originalBytes?.let {
                    PlainRow("Unencrypted original", "Still here, ${size(it)}", isFlagged = true)
                    Said("The original can still be read by anyone who copies it. Delete it once Life has restarted and made a new backup.")
                    if (status.swappedAt != null && !busy) Pill("Delete original", false, Modifier.inset.padding(top = 24.dp).fillMaxWidth()) { confirming = status.swappedAt }
                }
            }
            "waiting" -> PlainRow("Computer", status.words)
            "encrypting" -> PlainRow("Computer", "Encrypting. Life comes back by itself.")
            else -> {
                if (status.reason == null && note == null && status.mac && status.state == "off") {
                    StoragePicture(false)
                    Said("Life’s files on this computer can be read by anyone who copies them.", isLarge = true)
                    Said("Approve once with your computer’s password. Life stops while it encrypts.")
                } else {
                    if (status.failed || note != null) Said("Nothing changed. Life is running as before.")
                    PlainRow("Computer", status.words, detailColor = status.color)
                    note?.let { Said(it, isEmphasized = true) } ?: status.reason?.let { reason ->
                        Said(when (reason) {
                            "unverified" -> "Back up this computer first."
                            "old_backup" -> "Your last backup is too old."
                            "space" -> "Free up ${size(status.missingBytes ?: 0)} on your computer first."
                            "key_not_saved" -> "Save your recovery key first."
                            "no_backup", "no_voice_backup", "key", "key_unreadable" -> "Turn on backup first."
                            "approval" -> "Not approved on your computer"
                            "unsupported_os", "unsupported_filesystem" -> status.cannotEncrypt ?: "Encryption isn’t available on this computer."
                            "pending_restart" -> "Restart your computer first."
                            else -> "Life couldn’t copy its files."
                        }, isEmphasized = true)
                    }
                }
                if (status.mac && status.cannotEncrypt == null && !busy) Approval(if (status.reason == null && note == null) "Encrypt Life’s files" else "Try again")
            }
        }
        if (busy) Said("Confirming…")
        if (status.state == "on") note?.let { Said(it) }
        confirming?.let { swap ->
            AlertDialog(onDismissRequest = { confirming = null }, title = { Text("Delete original? This can’t be undone.") },
                confirmButton = { TextButton({ confirming = null; submit(swap) }) { Text("Delete original") } },
                dismissButton = { TextButton({ confirming = null }) { Text("Cancel") } })
        }
    }

@Composable private fun StoragePicture(locked: Boolean) {
    val brand = Brand.current
    Canvas(Modifier.fillMaxWidth().padding(top = 24.dp).height(112.dp)) {
        val factor = size.height / 132f
        withTransform({ translate((size.width - 200 * factor) / 2, 0f); scale(factor, factor, Offset.Zero) }) {
            fun box(x: Int, y: Int, w: Int, h: Int, r: Float, color: Color) =
                drawRoundRect(color, Offset(x.toFloat(), y.toFloat()), Size(w.toFloat(), h.toFloat()), CornerRadius(r))
            box(18, 0, 164, 112, 11f, brand.muted)
            box(25, 7, 150, 98, 5f, brand.page)
            box(0, 112, 200, 12, 6f, brand.muted)
            if (locked) {
                box(86, 31, 28, 38, 14f, brand.ok)
                box(91, 36, 18, 32, 9f, brand.page)
                box(80, 53, 40, 30, 7f, brand.ok)
            } else listOf(76, 58, 68).forEachIndexed { index, width -> box(62, 34 + index * 15, width, 7, 3.5f, brand.muted) }
        }
    }
}
