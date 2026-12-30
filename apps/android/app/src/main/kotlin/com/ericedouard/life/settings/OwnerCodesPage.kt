package com.ericedouard.life.settings

import android.view.WindowManager
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SecureTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.PaddingValues
import com.ericedouard.life.messaging.OwnerCodes
import com.ericedouard.life.ui.CopyButton
import com.ericedouard.life.ui.Pill
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun OwnerCodesPage(codes: OwnerCodes, padding: PaddingValues, openMessage: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val time = remember { DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault()) }
    var selected by remember(codes.unlocked) { mutableStateOf<OwnerCodes.Item?>(null) }
    var deleting by remember(codes.unlocked) { mutableStateOf<String?>(null) }
    val window = LocalActivity.current?.window
    DisposableEffect(codes, window) {
        val secure = WindowManager.LayoutParams.FLAG_SECURE
        val alreadySecure = ((window?.attributes?.flags ?: 0) and secure) != 0
        window?.addFlags(secure)
        onDispose {
            codes.lock()
            if (!alreadySecure) window?.clearFlags(secure)
        }
    }
    @Composable fun action(label: String, primary: Boolean = false, perform: suspend () -> Unit) {
        Pill(label, primary, Modifier.inset.padding(vertical = 4.dp)) {
            if (!codes.busy) scope.launch { perform() }
        }
    }
    SettingsColumn(padding) {
        Said("What people sent you, kept locked.", isLarge = true)
        codes.failure?.let { Said(it, isProblem = true) }
        if (codes.pending) {
            Said("Waiting for your computer. This save isn’t confirmed.")
            action("Cancel pending save") { codes.open(remove = true) }
        }
        val recovery = codes.recoveryCode
        when {
            recovery != null -> {
                Said("Keep this recovery key in your password manager. Without it or this device, Life can’t open your saved copies.")
                Text(recovery, Modifier.inset)
                action("I’ve kept my recovery key", true) { codes.open(selected, save = selected != null, acknowledged = true) }
            }
            codes.needsKey -> {
                Said("Your copies are sealed on your computer. Enter your Vault recovery key to open them here.")
                val entry = remember { TextFieldState() }
                SecureTextField(entry, Modifier.fillMaxWidth().inset, label = { Text("Recovery key") },
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password))
                action("Use my recovery key", true) { codes.open(code = entry.text.toString()) }
            }
            !codes.unlocked -> {
                Said("${codes.items.size} on this device · Locked")
                action("Show codes and passwords", true) { codes.open() }
            }
            else -> {
                if (codes.items.isEmpty()) Said("None yet. Open a message with a code to find it here.")
                for (item in codes.items) {
                    val saved = item.record != null
                    PlainRow(item.title, item.row.network + " · " + time.format(item.row.at) + if (saved) " · Saved copy" else " · Linked to message")
                    if (codes.showing == item.id) {
                        codes.revealed?.value?.let {
                            Text(it, Modifier.inset)
                            if (!item.sensitive) CopyButton(it, isSecret = true)
                            Said("Hides automatically within 30 seconds.")
                        }
                        codes.verified?.let { Said("Offline. Last checked " + time.format(it) + ". Later changes may be missing.") }
                        if (!saved && codes.verified == null) action("Open message") { codes.revealed?.let { openMessage("life:" + it.id) } }
                        action("Hide") { codes.hide() }
                    } else action(if (item.sensitive && !saved) "See source" else "Show", true) { codes.open(item) }
                    when {
                        deleting == item.id -> {
                            Said("Delete this saved copy from your devices and computer?")
                            action("Delete") { codes.open(item, remove = true) }
                            action("Cancel") { deleting = null }
                        }
                        saved && !codes.canReplace(item) -> action("Delete saved copy") { deleting = item.id }
                        selected?.id == item.id -> {
                            Said(if (item.sensitive) "Anyone with this can take control. This copy stays after the message is deleted."
                                else "This encrypted copy stays even if the message is deleted.")
                            action(if (saved) "Replace saved copy" else "Save separately") { codes.open(item, save = true) }
                            action("Cancel") { selected = null }
                        }
                        else -> {
                            action(if (saved) "Update from message" else "Keep a separate copy") { selected = item }
                            if (saved) action("Delete saved copy") { deleting = item.id }
                        }
                    }
                }
                if (codes.hasRecoveryKey) action("Show recovery key") {
                    selected = null
                    codes.open(showKey = true)
                }
                action("Lock now") { codes.lock() }
            }
        }
        if (codes.enabled) {
            Said("Linked codes go when their messages are deleted. Copies you save separately stay until you delete them here. One-time codes are never kept.")
            action("Stop keeping new codes") { codes.toggle() }
        } else {
            Said("Keep codes from messages you open on this device. Life only keeps a reference to recovery phrases and private keys unless you save a copy.")
            action("Keep them ready", true) { codes.toggle() }
        }
    }
}
