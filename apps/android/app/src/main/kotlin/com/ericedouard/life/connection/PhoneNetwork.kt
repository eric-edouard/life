package com.ericedouard.life.connection

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** The network this phone has, or none: what tells "You’re offline" from a computer that does not answer. */
class PhoneNetwork(context: Context) {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val held = MutableStateFlow(connectivity.activeNetwork)

    /** The one in use, followed: another one is a new value. */
    val network: StateFlow<Network?> get() = held

    /** Asked now: a phone asleep may keep a network this app cannot use. */
    val isThere: Boolean get() = connectivity.activeNetwork != null

    init {
        connectivity.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { held.value = network }
            override fun onLost(network: Network) { if (held.value == network) held.value = null }
        })
    }
}
