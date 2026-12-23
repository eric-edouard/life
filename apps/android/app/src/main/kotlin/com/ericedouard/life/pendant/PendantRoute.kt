package com.ericedouard.life.pendant

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.Store

@Composable
fun PendantRoute(store: Store, sync: SyncSwitch) {
    val status by store.pendant.status.collectAsStateWithLifecycle()
    val pairing by store.pairing.status.collectAsStateWithLifecycle()
    PendantSheet(status, voiceServer = pairing.server, store.pendant, sync = { sync.set(it) })
}
