package com.ericedouard.life

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import com.ericedouard.life.pairing.PairingModel
import com.ericedouard.life.pairing.PairingRoute
import com.ericedouard.life.pendant.PendantRoute
import com.ericedouard.life.pendant.SyncSwitch
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.thread.ThreadRoute
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.OutsideThread

/** Life's phone app: his thread with Life, and outside it two sheets, the recorder and pairing. */
class MainActivity : ComponentActivity() {
    private val sheet = mutableStateOf<Sheet?>(null)
    private val store by lazy { Store.of(this) }
    private val thread by lazy {
        ThreadModel(store::api, store.answerKeys, lifecycleScope) { pairingId, page ->
            // An ask may end after he left the app, or behind a sheet: only the thread in front tells him.
            if (sheet.value == null && lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) store.told.shown(pairingId, page)
        }
    }
    private val settings by lazy { SettingsModel(store::api, lifecycleScope, store.settings::follow) }
    private val pairing by lazy { PairingModel(store.pairing, lifecycleScope, paired = thread::refresh) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val sync = SyncSwitch(this, store.pendant, settings)
        offer(intent)
        setContent {
            val pendantStatus by store.pendant.status.collectAsStateWithLifecycle()
            val pairingStatus by store.pairing.status.collectAsStateWithLifecycle()
            Box(Modifier.fillMaxSize().background(Brand.current.page)) {
                Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
                    TopBar(pendantStatus, pairingStatus, open = { sheet.value = it })
                    ThreadRoute(
                        thread, pairingStatus.life, cameForward = sync::follow,
                        openPairing = { sheet.value = Sheet.Pairing }, Modifier.weight(1f),
                    )
                }
                sheet.value?.let { open ->
                    BackHandler { sheet.value = null }
                    OutsideThread(close = { sheet.value = null }) {
                        when (open) {
                            Sheet.Recorder -> PendantRoute(store, sync)
                            Sheet.Pairing -> PairingRoute(store.pairing, pairing)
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
        intent.dataString?.let {
            pairing.offer(it)
            sheet.value = Sheet.Pairing
        }
    }
}
