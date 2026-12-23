package com.ericedouard.life

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.ericedouard.life.maclink.AppMacLink
import com.ericedouard.life.pairing.PairingModel
import com.ericedouard.life.thread.ThreadModel

/** What the app holds while it runs, kept when Android makes its activity again (another font size, display size or
 * language): a pairing or an ask under way goes on, and its sheet stays open. */
class App(application: Application) : AndroidViewModel(application) {
    val store = Store.of(application)
    var sheet by mutableStateOf<Sheet?>(null)
    /** The activity is on screen. */
    var isInFront = false

    val thread = ThreadModel(store::api, store.answers, viewModelScope) { pairingId, page ->
        // An ask may end after he left the app, or behind a sheet: only the thread in front tells him.
        if (sheet == null && isInFront) store.told.shown(pairingId, page)
    }
    val pairing = PairingModel(store.pairing, AppMacLink.of(application), viewModelScope, readThread = { thread.refresh(); thread.problem })
}
