package com.ericedouard.life.pairing

import android.app.Activity
import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning

@Composable
fun PairingRoute(store: PairingStore, model: PairingModel) {
    val status by store.status.collectAsStateWithLifecycle()
    val activity = LocalActivity.current
    PairingSheet(
        status, model.offered, model.note,
        scan = { activity?.let { scan(it, model::offer) } }, paste = model::offer, confirm = model::pair, dismiss = model::dismiss,
    )
}

private fun scan(activity: Activity, found: (String) -> Unit) {
    val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
    GmsBarcodeScanning.getClient(activity, options).startScan()
        .addOnSuccessListener { code -> code.rawValue?.let(found) }
}
