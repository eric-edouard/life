package com.ericedouard.life

import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.pairing.PairingRoute
import com.ericedouard.life.pendant.PendantRoute
import com.ericedouard.life.pendant.SyncSwitch
import com.ericedouard.life.thread.ThreadRoute
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.OutsideThread
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Life's phone app: his thread with Life, and outside it two sheets, the recorder and pairing. */
class MainActivity : ComponentActivity() {
    private val app by viewModels<App>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val store = app.store
        val sync = SyncSwitch.of(this, store)
        // The opening screen fades into the app; with animations off it just goes.
        splashScreen.setOnExitAnimationListener { it.animate().alpha(0f).withEndAction(it::remove) }
        // Made again, the activity still holds the link that first opened it: offered once.
        if (savedInstanceState == null) offer(intent)
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                // Android's Keystore may fail for a while: he is paired as soon as it answers.
                while (store.pairing.status.value.unread.isNotEmpty()) {
                    delay(UNREAD_MILLIS)
                    withContext(Dispatchers.IO) { store.pairing.look() }
                }
            }
        }
        setContent {
            val pendantStatus by store.pendant.status.collectAsStateWithLifecycle()
            val pairingStatus by store.pairing.status.collectAsStateWithLifecycle()
            Box(Modifier.fillMaxSize().background(Brand.current.page)) {
                Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
                    TopBar(pendantStatus, pairingStatus, open = { app.sheet = it })
                    ThreadRoute(
                        app.thread, pairingStatus, cameForward = sync::follow,
                        openPairing = { app.sheet = Sheet.Pairing }, Modifier.weight(1f),
                    )
                }
                app.sheet?.let { open ->
                    BackHandler { app.sheet = null }
                    OutsideThread(close = { app.sheet = null }) {
                        when (open) {
                            Sheet.Recorder -> PendantRoute(store, sync)
                            Sheet.Pairing -> PairingRoute(store.pairing, app.pairing, close = { app.sheet = null })
                        }
                    }
                }
            }
        }
    }

    /** Dark mode turned on or off with the app open: the system bars follow, as the activity is not made again. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        enableEdgeToEdge()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        offer(intent)
    }

    private fun offer(intent: Intent) {
        intent.dataString?.let {
            app.pairing.offer(it)
            app.sheet = Sheet.Pairing
        }
    }

    override fun onStart() {
        super.onStart()
        app.isInFront = true
    }

    override fun onStop() {
        super.onStop()
        app.isInFront = false
    }

    private companion object {
        const val UNREAD_MILLIS = 2_000L
    }
}
