package com.ericedouard.life

import android.Manifest
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.LifeOAuth
import com.ericedouard.life.connector.MCPClient
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** Life's phone app: his thread with Life, and outside it two sheets, the recorder and pairing. */
class MainActivity : ComponentActivity() {
    /** A pairing link waiting for the owner's yes: a link never repoints the app alone. */
    private val offered = mutableStateOf<PairLink?>(null)
    private val sheet = mutableStateOf<Sheet?>(null)

    /** What the last pairing did, in words. */
    private val pairNote = mutableStateOf<PairNote?>(null)
    private val store by lazy { Store.of(this) }
    private val client by lazy { MCPClient(store) }
    private val thread by lazy {
        ThreadModel({ store.load()?.let { LifeAPI(client, it.pairingId) } }, store, lifecycleScope)
    }

    private var notifyLifeOnPermission = true

    private val permissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        // Notifications are optional: the service runs without its notification showing.
        val isGranted = it[Manifest.permission.BLUETOOTH_SCAN] == true && it[Manifest.permission.BLUETOOTH_CONNECT] == true
        if (isGranted) {
            store.isSyncOn = true
            startForegroundService(Intent(this, SyncService::class.java))
        }
        // Life hears sync on only once it runs; Nearby devices refused, it is off there too, so no open asks again.
        if (SyncSetting.shouldNotifyLife(notifyLifeOnPermission, permissionRefused = !isGranted)) tellLife(isGranted)
        notifyLifeOnPermission = true
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        offer(intent)
        setContent {
            val status by store.status.collectAsStateWithLifecycle()
            val brand = Brand.current
            val owner = LocalLifecycleOwner.current
            LaunchedEffect(owner, status.life) {
                owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
                    followSyncSetting()
                    while (true) {
                        thread.refresh()
                        delay(REFRESH_MILLIS)
                    }
                }
            }
            Box(Modifier.fillMaxSize().background(brand.page)) {
                Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
                    TopBar(status, open = { sheet.value = it })
                    ThreadScreen(thread, isPaired = status.life != null, openPairing = { sheet.value = Sheet.Pairing }, Modifier.weight(1f))
                }
                sheet.value?.let { open ->
                    BackHandler { sheet.value = null }
                    OutsideThread(close = { sheet.value = null }) {
                        when (open) {
                            Sheet.Recorder -> RecorderSheet(status, sync = { sync(it) })
                            Sheet.Pairing -> PairingSheet(
                                status, offered.value, pairNote.value,
                                scan = ::scan, paste = ::paste, confirm = ::pair, dismiss = { offered.value = null },
                            )
                        }
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        offer(intent)
    }

    private fun offer(intent: Intent) {
        intent.dataString?.let(::paste)
    }

    /** A link scanned, opened or pasted: offered on the pairing sheet, or why it is no link. */
    private fun paste(link: String) {
        val parsed = PairLink.parse(link.trim())
        offered.value = parsed
        pairNote.value = if (parsed == null) PairNote("That is not a pairing link from Life.", isProblem = true) else null
        sheet.value = Sheet.Pairing
    }

    private fun scan() {
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        GmsBarcodeScanning.getClient(this, options).startScan()
            .addOnSuccessListener { code -> code.rawValue?.let(::paste) }
    }

    /** His yes: each half this phone can reach is kept; a half it cannot is said, never tried. */
    private fun pair(link: PairLink) {
        offered.value = null
        pairNote.value = PairNote("Pairing…", isProblem = false)
        lifecycleScope.launch {
            val notes = mutableListOf<String>()
            link.server?.let { server ->
                LifeTransport.refusal(server.server, link.macLink)?.let(notes::add) ?: run { store.pairing = server }
            }
            link.life?.let { life ->
                val refusal = LifeTransport.refusal(life.origin, link.macLink)
                if (refusal != null) {
                    notes += refusal
                } else {
                    try {
                        store.save(withContext(Dispatchers.IO) { LifeOAuth().pair(life) })
                        thread.refresh()
                    } catch (e: LifeError) {
                        notes += e.reason
                    }
                }
            }
            pairNote.value = PairNote(notes.distinct().joinToString("\n").ifEmpty { "Paired." }, isProblem = notes.isNotEmpty())
        }
    }

    /** Life's `phone.androidSyncOn`, his switch kept on the Mac, followed whenever the app comes forward. The first time, a phone already syncing
     * tells Life so; a new or reinstalled one takes Life's. Unreachable, the phone keeps its own. */
    private suspend fun followSyncSetting() {
        val api = store.load()?.let { LifeAPI(client, it.pairingId) } ?: return
        try {
            val on = (api.readSetting(SYNC_ON) as? JsonPrimitive)?.booleanOrNull
            val decision = SyncSetting.of(store.isSyncOnKept, store.isSyncOn, on)
            decision.tellLife?.let { api.changeSetting(SYNC_ON, JsonPrimitive(it)) }
            decision.syncHere?.let { sync(it, notifyLife = false) }
            store.isSyncOnKept = true
        } catch (_: LifeError) {
        }
    }

    /** Life told his switch now stands at `on`; unreachable, the next open follows Life's. */
    private fun tellLife(on: Boolean) {
        lifecycleScope.launch {
            store.load()?.let { LifeAPI(client, it.pairingId) }?.let { api ->
                try {
                    api.changeSetting(SYNC_ON, JsonPrimitive(on))
                } catch (_: LifeError) {
                }
            }
        }
    }

    /** His switch: the service on (once Nearby devices is granted, then Life told) or off here, and Life told. */
    private fun sync(on: Boolean, notifyLife: Boolean = true) {
        if (on) {
            notifyLifeOnPermission = notifyLife
            permissions.launch(
                arrayOf(
                    Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT,
                    Manifest.permission.POST_NOTIFICATIONS,
                ),
            )
        } else {
            store.isSyncOn = false
            stopService(Intent(this, SyncService::class.java))
            if (SyncSetting.shouldNotifyLife(notifyLife)) tellLife(false)
        }
    }

    private companion object {
        const val REFRESH_MILLIS = 30_000L

        /** His sync switch, as Life keeps it. */
        const val SYNC_ON = "phone.androidSyncOn"
    }
}
