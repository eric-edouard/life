package com.ericedouard.life.pendant

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.Store
import com.ericedouard.life.SyncService

@Composable
fun PendantRoute(store: Store, sync: SyncSwitch) {
    val status by store.pendant.status.collectAsStateWithLifecycle()
    val pairing by store.pairing.status.collectAsStateWithLifecycle()
    val context = LocalContext.current
    LaunchedEffect(pairing) { SyncService.count(context) }
    val paired = remember(pairing) { store.pairing.pairing }
    PendantSheet(
        status, voiceServer = paired?.host, store.pendant,
        sendHere = { unlinked -> paired?.let { SyncService.claim(context, it.computer, unlinked) } }, sync = { sync.set(it) },
    )
}
