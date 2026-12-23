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
import com.ericedouard.life.App
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.settings.SettingsPage
import kotlinx.coroutines.flow.first

/** What the phone tells Life of itself: a page he opened and a permission that changed, with his next words; and that
 * he opened the app on the thread, when Life may speak first. */
@Composable
fun PhoneNotes(app: App) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val pairing by app.store.pairing.status.collectAsStateWithLifecycle()
    val opened = when (app.pages.top.page) {
        SettingsPage -> "settings"
        PendantPage -> "pendant"
        else -> null
    }
    LaunchedEffect(app.pages.top.id, pairing.life) { if (opened != null) app.thread.note("opened", opened) }
    LaunchedEffect(owner, pairing.life) {
        if (pairing.life == null) return@LaunchedEffect
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            phoneAccess(context).forEach { (key, value) -> app.thread.noteState(key, value) }
            // What the thread holds first: Life says nothing over an ask still under way.
            snapshotFlow { app.thread.page != null }.first { it }
            app.thread.opened(
                isAtRest = app.pages.isThreadInFront && !app.setup.record.isOpen && app.entryToShow == null && app.thread.isAtRest && app.draft("").text.isEmpty(),
            )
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
