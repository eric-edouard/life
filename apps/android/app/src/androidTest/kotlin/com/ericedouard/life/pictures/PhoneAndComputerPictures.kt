package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import org.junit.Test

class PhoneAndComputerPictures : Pictures() {
    @Test fun phone() = at("settings-phone", "Settings, Phone", "The appearance with its picture, then haptics.", "phone", Light, Dark, Wide) { see("Appearance") }

    @Test fun phoneMore() = at("settings-phone-more", "Settings, Phone, More", "Text, permissions and the rest.", "phone") {
        tap("More")
        see("Permissions")
    }

    @Test fun permissions() = at("settings-permissions", "Settings, Permissions", "What Android lets Life use, each with its way to allow it.", "permissions") { see("Nearby devices") }

    @Test fun textAndSpacing() = at("settings-text", "Settings, Text size and spacing", "A live example, then each kind of text.", "phone", Light, Dark, LargeText) {
        tap("More")
        tap("Text size and spacing")
        see("Greeting")
    }

    @Test fun textPart() = at("settings-text-answers", "Settings, Text size and spacing, Answers", "One kind of text: its size, weight and spacing.", "phone") {
        tap("More")
        tap("Text size and spacing")
        tap("Answers")
        see("Weight")
    }

    @Test fun wording() = at("settings-wording", "Settings, notification wording", "Each kind of notification with its words.", "phone.notificationWording") { see("Android") }

    @Test fun computer() = at("settings-computer", "Settings, Computer", "Awake and unlocked, Sleep now, then its settings.", "computer", Light, Dark, LargeText, Wide) { see("Awake and unlocked") }

    @Test fun sleepNow() = at("settings-sleep-now", "Settings, Computer, Sleep now", "The question before the computer sleeps.", "computer") {
        tap("Sleep now")
        see("Put your computer to sleep?")
    }

    @Test fun computerSleep() = at("settings-computer-sleep", "Settings, Computer sleep", "When it can sleep, and an example day.", "host.neverSleep", Light, Dark, LargeText) { see("When can it sleep?") }

    @Test fun connection() = at("settings-connection", "Settings, Connection", "Connected, its two settings, and an assistant's address.", "connector") { see("Connect an assistant") }

    @Test fun setup() = at("settings-setup", "Settings, Computer setup", "The steps left at the computer.", "computer") {
        tap("More")
        tap("Computer setup")
        see("These steps finish")
    }
}
