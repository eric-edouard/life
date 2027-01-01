package com.ericedouard.life

import java.security.AlgorithmParameters
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RobolectricCryptoTest {
    /**
     * Every test shares one JVM. With Robolectric's Conscrypt first, Java's own TLS fails to load when a Robolectric test
     * ran before the first connection, and a plain test that connects fails with it (PairOfferTest, 6 main runs in a day).
     */
    @Test fun robolectricLeavesJavasOwnCryptoFirst() {
        assertEquals("SunEC", AlgorithmParameters.getInstance("EC").provider.name)
    }
}
