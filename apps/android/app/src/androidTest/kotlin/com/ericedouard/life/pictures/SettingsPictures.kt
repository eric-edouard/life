package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import org.junit.Test

class SettingsPictures : Pictures() {
    @Test fun home() = at("settings", "Settings", "What needs him first, with its button, then the seven areas.", "", Light, Dark, LargeText, Wide) { see("Pendant") }

    @Test fun ask() = at("settings-ask", "Settings, Ask for any change", "What he can ask, before he types.", "") {
        tap("Ask for any change")
        see("dimmer")
    }

    @Test fun all() = at("settings-all", "All settings", "Every setting, A to Z, with what each is now.", "", Light, LargeText) {
        tap("Ask for any change")
        tap("All settings")
        see("Search settings")
    }

    @Test fun choice() = at("settings-choice", "Settings, Interruptions", "One of a few choices, then its other settings.", "interruptions") { see("More") }
}
