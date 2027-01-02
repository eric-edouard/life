package com.ericedouard.life.pictures

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Test

class EncryptionPictures : Pictures() {
    @Test fun off() = show("off", "Encrypt Life’s files")
    @Test fun waiting() = show("waiting", "Waiting for approval")
    @Test fun oldBackup() = show("old_backup", "Your last backup is too old.")
    @Test fun working() = show("encrypting", "Life comes back by itself")
    @Test fun original() = show("on", "Unencrypted original")
    @Test fun asksAtRestart() = show("asks", "Stop asking")
    @Test fun cannot() = show("cannot", "Your Mac needs macOS 26")
    @Test fun space() = show("space", "Free up")

    private fun show(state: String, words: String) = at("encryption-$state", "Encryption", words, "computer", life = {
        val settings = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val status = buildJsonObject {
            put("mac", true)
            put("state", when (state) { "space", "old_backup", "cannot" -> "off"; "asks" -> "on"; else -> state })
            if (state == "asks") put("asksAtRestart", true)
            if (state == "cannot") {
                put("reason", "unsupported_os")
                put("cannotEncrypt", "Your Mac needs macOS 26 or later to encrypt Life’s files.")
            }
            put("canEncrypt", state == "off" || state == "space")
            if (state == "old_backup") put("reason", state)
            if (state == "on") {
                put("originalBytes", 69000000000L)
                put("swappedAt", 1800000000000L)
            }
            if (state == "space") {
                put("failed", true)
                put("reason", "space")
                put("missingBytes", 32000000000L)
            }
        }
        MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread, "read_settings" to JsonObject(settings + ("storageEncryption" to status)).toString()))
    }) {
        scrollTo("Updates")
        scrollDown()
        tap("Encryption")
        see(words)
    }
}
