package com.ericedouard.life.pairing

import com.ericedouard.life.ui.scanQrCode

import android.app.Activity
import android.widget.Toast
import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle

/** `offer` takes a link scanned, and shows this page again with it: the scanner is another app's screen, and he may come
 * back to the thread. False: it is no link of Life's. `close` leaves for the thread, once paired. */
@Composable
fun PairingRoute(store: PairingStore, model: PairingModel, offer: (String, Boolean) -> Boolean, close: () -> Unit) {
    val status by store.status.collectAsStateWithLifecycle()
    val activity = LocalActivity.current
    LaunchedEffect(model.autoScanNext, activity) {
        if (model.autoScanNext && model.offer == null && activity != null) {
            model.autoScanNext = false
            scan(activity, model, offer)
        }
    }
    PairingSheet(status, model, scan = { activity?.let { scan(it, model, offer) } }, paired = { model.dismiss(); close() })
}

/** Google's scanner, open again after a code that is not Life's. In-app scan auto-connects on first pairing (B227). */
private fun scan(activity: Activity, model: PairingModel, offer: (String, Boolean) -> Boolean) {
    scanQrCode(activity, found = { code ->
        if (!offer(code, true)) {
            model.problem = "That isn’t a Life pairing code"
            Toast.makeText(activity, model.problem, Toast.LENGTH_SHORT).show()
            scan(activity, model, offer)
        }
    }, failed = { model.problem = NO_SCANNER })
}

private const val NO_SCANNER = "The scanner did not open. Point your phone’s camera app at the code, or paste the pairing link."

