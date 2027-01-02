package com.ericedouard.life.messaging

import com.ericedouard.life.settings.*

import android.app.KeyguardManager
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.key
import com.ericedouard.life.cards.openSecuritySettings
import com.ericedouard.life.ui.SecureWindow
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
    var selected by remember(codes.unlocked) { mutableStateOf<OwnerCodes.Item?>(null) }
    var deleting by remember(codes.unlocked) { mutableStateOf<String?>(null) }
    val activity = LocalActivity.current
    val window = activity?.window
    DisposableEffect(codes, window) {
        val release = SecureWindow.hold(window)
        onDispose {
            codes.lock()
            release()
        }
    }
    @Composable fun action(label: String, primary: Boolean = false, perform: suspend () -> Unit) {
        Pill(label, primary, Modifier.inset.padding(vertical = 4.dp)) {
            if (!codes.busy) scope.launch { perform() }
        }
    }
    SettingsColumn(padding) {
        Said("What people sent you in messages, kept locked.", isLarge = true)
        if (activity?.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == false) {
            Said("Set a screen lock first. Life keeps codes only on a device that locks.")
            action("Open security settings", true) { activity.openSecuritySettings() }
            return@SettingsColumn
        }
        codes.failure?.let { Said(it, isProblem = true) }
        if (codes.checkingDeletions) Said("Open here while connected to confirm deletions on your computer.")
        if (codes.pending) {
            Said("Waiting for your computer. This save isn’t confirmed.")
            action("Cancel pending save") { codes.open(remove = true) }
        }
        val recovery = codes.recoveryCode
        when {
            recovery != null -> {
                Said("Keep this Codes recovery key in your password manager. Without it or this device, Life can’t open your saved copies.")
                Text(recovery, Modifier.inset)
                action("I’ve kept my Codes recovery key", true) { codes.open(selected, save = selected != null, acknowledged = true) }
            }
            codes.needsKey -> {
                Said("Your copies are sealed on your computer. Enter your Codes recovery key to open them here.")
                val entry = remember { TextFieldState() }
                SecureTextField(entry, Modifier.fillMaxWidth().inset, label = { Text("Codes recovery key") },
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password))
                Said("This is not the key for Sync in Your Vault.")
                action("Use my Codes recovery key", true) { codes.open(code = entry.text.toString()) }
            }
            !codes.unlocked -> {
                Said("${codes.items.size} on this device · Locked")
                action("Show codes", true) { codes.open() }
            }
            else -> {
                if (codes.items.isEmpty()) Said("None yet. Open a message with a code to find it here.")
                val sensitive = codes.items.filter { it.sensitive }
                for (item in codes.items.filterNot { it.sensitive } + sensitive) key(item.id) {
                    if (item === sensitive.firstOrNull()) Said("Asks every time", isLarge = true)
                    val saved = item.record != null
                    CodeRevealRow(codes, item, openMessage = openMessage)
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

@Composable
internal fun InlineCodes(codes: OwnerCodes, items: List<OwnerCodes.Item>, search: Boolean = false, openMessage: (String) -> Unit) {
    if (items.isEmpty()) return
    Column {
        if (search) Said("Codes and passwords", isLarge = true)
        for (item in items) key(item.id) {
            CodeRevealRow(codes, item, inlineRow = true, openMessage = openMessage)
        }
    }
}

@Composable
private fun CodeRevealRow(codes: OwnerCodes, item: OwnerCodes.Item, inlineRow: Boolean = false, openMessage: (String) -> Unit) {
    val time = remember { DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault()) }
    val presenter = remember(item.id) { Any() }
    val scope = rememberCoroutineScope()
    val window = LocalActivity.current?.window
    val owns = codes.presenter === presenter
    val shown = owns && codes.showing == item.id
    DisposableEffect(codes, presenter) { onDispose { codes.leave(presenter) } }
    if (inlineRow && owns) DisposableEffect(window) {
        val release = SecureWindow.hold(window)
        onDispose { release() }
    }
    val name = codes.context(item)
    val state = when {
        item.record != null -> "Saved copy"
        item.sensitive -> "Not kept"
        else -> "Linked to message"
    }
    val detail = listOfNotNull(item.title.takeIf { name != null }, item.row.network, time.format(item.row.at), state)
    PlainRow(name ?: item.title, detail.joinToString(" · "), trailing = if (shown) null else ({
        Pill(if (item.sensitive && item.record == null) "See source" else "Show", true) {
            if (!codes.busy) scope.launch { codes.open(item, presenter = presenter) }
        }
    }))
    if (inlineRow && codes.failedPresenter === presenter) codes.failure?.let { Said(it, isProblem = true) }
    if (!shown) return
    codes.revealed?.value?.let { value ->
        if (item.row.kind == VaultMessage.Kind.PhraseCopy) {
            value.split(' ').forEachIndexed { index, word -> Text("${index + 1}. $word", Modifier.inset) }
        } else Text(value, Modifier.inset)
        if (!item.sensitive) CopyButton(value, isSecret = true)
        Said("Hides automatically within 30 seconds.")
    }
    codes.verified?.let { Said("Offline. Last checked " + time.format(it) + ". Later changes may be missing.") }
    if (codes.hasSource) Pill("Open message", false, Modifier.inset) {
        codes.revealed?.let { codes.lock(); openMessage("life:" + it.id) }
    }
    Pill("Hide", false, Modifier.inset) { if (inlineRow) codes.lock() else codes.hide() }
}
