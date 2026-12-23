package com.ericedouard.life.connection

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** The network this phone has, or none: what tells "You’re offline" from a computer that does not answer. */
class PhoneNetwork(context: Context) {
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val networks = Networks<Network>()

    /** The newest one that leads somewhere, followed: another one is a new value. */
    val network: StateFlow<Network?> get() = networks.newest

    /** Asked now: a phone asleep may keep a network this app cannot use. */
    val isThere: Boolean get() = connectivity.activeNetwork != null && network.value != null

    init {
        // A VPN's too, so that `Networks` alone says what counts.
        val request = NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build()
        // What it hears waits for the look below: a loss is never undone by it.
        synchronized(networks) {
            connectivity.registerNetworkCallback(request, object : ConnectivityManager.NetworkCallback() {
                override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = heard(network, capabilities)
                override fun onLost(network: Network) = networks.lost(network)
            })
            // The callback comes a moment later: until then an app just started would be offline.
            @Suppress("DEPRECATION")
            for (network in connectivity.allNetworks) connectivity.getNetworkCapabilities(network)?.takeIf(request::canBeSatisfiedBy)?.let { heard(network, it) }
        }
    }

    private fun heard(network: Network, capabilities: NetworkCapabilities) = networks.heard(
        network, hasInternet = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET),
        isVpn = !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN),
    )
}

/** The networks that reach the internet by themselves. A VPN needs one under it, and may stay up with none. */
internal class Networks<T : Any> {
    private val there = linkedSetOf<T>()
    val newest = MutableStateFlow<T?>(null)

    @Synchronized fun heard(network: T, hasInternet: Boolean, isVpn: Boolean) {
        if (hasInternet && !isVpn) there += network else there -= network
        newest.value = there.lastOrNull()
    }

    @Synchronized fun lost(network: T) {
        there -= network
        newest.value = there.lastOrNull()
    }
}
