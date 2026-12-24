package com.ericedouard.life.onboarding

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.ericedouard.life.App
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote

/** The button of a step that is one permission; `with`: another Android wants asked beside it. */
@Composable
fun AskPermission(app: App, permission: String, allow: String, name: String, with: String? = null) {
    val activity = LocalActivity.current
    val refusals = app.store.refusals
    fun isExplained() = activity?.shouldShowRequestPermissionRationale(permission) == true
    var isRefused by rememberSaveable { mutableStateOf(false) }
    val ask = rememberLauncherForActivityResult(RequestMultiplePermissions()) { answers ->
        isRefused = refusals.isForGood(permission, answers[permission] == true, isExplained())
        app.setup.refresh()
    }
    if (isRefused) OpenSettings(name) else Pill(allow, primary = true, Modifier.fillMaxWidth()) {
        refusals.asking(permission, isExplained())
        ask.launch(listOfNotNull(permission, with).toTypedArray())
    }
}

/** Android asks twice, then never again: only its Settings can allow `name`. Setup sees the change as he comes back. */
@Composable
fun OpenSettings(name: String) {
    val context = LocalContext.current
    QuietNote("Allow $name for Life in Settings, then come back.")
    Pill("Open Settings", primary = true, Modifier.fillMaxWidth()) { context.openAppSettings() }
}

private fun Context.openAppSettings() =
    startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
