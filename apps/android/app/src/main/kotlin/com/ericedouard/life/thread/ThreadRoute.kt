package com.ericedouard.life.thread

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.ericedouard.life.pairing.PairingStatus
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val REFRESH_MILLIS = 30_000L

/** His thread, read again every 30 seconds while the app is in front. `cameForward` runs first each time it is. */
@Composable
fun ThreadRoute(model: ThreadModel, pairing: PairingStatus, cameForward: suspend () -> Unit, openPairing: () -> Unit, modifier: Modifier = Modifier) {
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(owner, pairing.life) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) {
            launch { model.answers.settled.collect { model.refresh() } }
            cameForward()
            while (true) {
                model.refresh()
                delay(REFRESH_MILLIS)
            }
        }
    }
    ThreadScreen(model, pairing, openPairing, modifier)
}
