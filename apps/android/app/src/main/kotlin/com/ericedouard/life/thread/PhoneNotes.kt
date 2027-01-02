package com.ericedouard.life.thread

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.pairing.PairingStore
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.settings.hub.SettingsPage
import com.ericedouard.life.shell.TabbedPages
import kotlinx.coroutines.flow.first

/** What the phone tells Life of itself: a page he opened and a permission that changed, with his next words; and that
 * he opened the app on the thread, when Life may speak first. */
@Composable
fun PhoneNotes(
    pairingStore: PairingStore,
    topPage: TabbedPages.Shown,
    thread: ThreadModel,
    isAtRest: () -> Boolean,
) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val pairing by pairingStore.status.collectAsStateWithLifecycle()
    val opened = when (topPage.page) {
        SettingsPage -> "settings"
        PendantPage -> "pendant"
        else -> null
    }
    LaunchedEffect(topPage.id, pairing.life) { if (opened != null) thread.note("opened", opened) }
    LaunchedEffect(owner, pairing.life) {
        if (pairing.life == null) return@LaunchedEffect
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            phoneAccess(context).forEach { (key, value) -> thread.noteState(key, value) }
            // What the thread holds first: Life says nothing over an ask still under way.
            snapshotFlow { thread.page != null }.first { it }
            thread.opened(isAtRest = isAtRest())
        }
    }
}

/** The permissions Life knows by name, as they stand. */
private fun phoneAccess(context: Context): Map<String, String> {
    fun said(isOn: Boolean) = if (isOn) "allowed" else "off"
    val nearby = listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
    return mapOf(
        "notifications" to said(context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()),
        "bluetooth" to said(nearby.all { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }),
    )
}
