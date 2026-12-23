package com.ericedouard.life.connection

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhoneNetworkTest {
    private val networks = Networks<String>()
    private fun hear(network: String, hasInternet: Boolean = true, isVpn: Boolean = false) = networks.heard(network, hasInternet, isVpn)

    /** Airplane mode with a tunnel kept up: the phone is offline, his computer is not the one that is silent. */
    @Test fun aVpnWithNothingUnderItIsNoNetwork() {
        hear("vpn", isVpn = true)
        assertNull(networks.newest.value)
        hear("wifi")
        assertEquals("wifi", networks.newest.value)
        networks.lost("wifi")
        assertNull(networks.newest.value)
    }

    @Test fun theNewestIsFollowedAndTheOtherTakesItsPlace() {
        hear("mobile")
        hear("wifi")
        hear("mobile")
        assertEquals("said again, it is no newer", "wifi", networks.newest.value)
        networks.lost("wifi")
        assertEquals("mobile", networks.newest.value)
        hear("mobile", hasInternet = false)
        assertNull(networks.newest.value)
    }
}
