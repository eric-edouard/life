package com.ericedouard.life.pendant

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.ericedouard.life.SCAN_MILLIS
import com.ericedouard.life.nearbyOmis
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.withTimeoutOrNull

/** The Omis nearby, his to pick from: only the one he picks is ever drained. Nearby devices is allowed by now. */
@SuppressLint("MissingPermission")
@Composable
fun OmiPicker(store: PendantStore, picked: () -> Unit) {
    val context = LocalContext.current
    var isBluetoothOn by remember { mutableStateOf(context.isBluetoothOn()) }
    val turnOn = rememberLauncherForActivityResult(StartActivityForResult()) { isBluetoothOn = context.isBluetoothOn() }
    // Turned on or off from Android's own panel.
    LifecycleResumeEffect(Unit) {
        isBluetoothOn = context.isBluetoothOn()
        onPauseOrDispose {}
    }
    if (!isBluetoothOn) {
        QuietNote("Bluetooth is off, so Life can’t find your Omi.")
        Pill("Turn on Bluetooth", primary = true, Modifier.fillMaxWidth()) { turnOn.launch(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE)) }
        return
    }
    var found by remember { mutableStateOf(emptyMap<String, String>()) }
    var isLooking by remember { mutableStateOf(true) }
    LaunchedEffect(isLooking) {
        if (!isLooking) return@LaunchedEffect
        found = emptyMap()
        withTimeoutOrNull(SCAN_MILLIS) {
            nearbyOmis(context).catch { }.collect { found += it.address to omiName(it.name, it.address) }
        }
        isLooking = false
    }
    found.forEach { (address, name) ->
        Pill("Pair $name", primary = found.size == 1, Modifier.fillMaxWidth()) {
            store.recorder = address
            picked()
        }
    }
    if (isLooking) {
        QuietNote("Looking for your Omi… Keep it on and close to this phone.")
    } else {
        if (found.isEmpty()) QuietNote("No Omi found. Check that it is charged, and that no other phone’s Omi app holds it.")
        Pill("Look again", primary = false, Modifier.fillMaxWidth()) { isLooking = true }
    }
}

/** Its own name and the end of its address, which tells two alike apart. */
internal fun omiName(name: String?, address: String) = "${name?.takeIf { it.isNotBlank() } ?: "Omi"} (${address.takeLast(5)})"

private fun Context.isBluetoothOn() = getSystemService(BluetoothManager::class.java).adapter?.isEnabled == true
