package com.ericedouard.life.pictures

import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import org.junit.Test

class PairingPictures : Pictures() {
    /** Google Play services really off, as on a phone without them: Google's scanner cannot open. */
    @Test fun noScanner() {
        val device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation())
        try {
            device.executeShellCommand("pm disable-user --user 0 $PLAY_SERVICES")
            check(PLAY_SERVICES in device.executeShellCommand("pm list packages -d")) { "Play services are still on" }
            at("pairing-no-scanner", "Pairing, on a phone without Google Play services", "The two other ways to pair.", "connector") {
                scrollTo("What this phone is paired with")
                tap("Pairing")
                tap("Scan the code")
                see("Point your phone’s camera app at the code")
            }
        } finally {
            device.executeShellCommand("pm enable $PLAY_SERVICES")
        }
    }

    private companion object {
        const val PLAY_SERVICES = "com.google.android.gms"
    }
}
