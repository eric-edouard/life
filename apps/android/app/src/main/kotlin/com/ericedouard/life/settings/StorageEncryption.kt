package com.ericedouard.life.settings

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import com.ericedouard.life.ui.Brand
import kotlinx.serialization.Serializable

@Serializable
data class StorageEncryption(
    val state: String,
    val mac: Boolean = false,
    val reason: String? = null,
    val failed: Boolean = false,
    val missingBytes: Long? = null,
    val originalBytes: Long? = null,
    val swappedAt: Long? = null,
    val canEncrypt: Boolean = false,
    /** Encrypted, but the Mac shows a password window after each restart until the phone approves once. */
    val asksAtRestart: Boolean = false,
    /** Why this computer can never encrypt, in the words to show. */
    val cannotEncrypt: String? = null,
) {
    val color: Color? @Composable get() = when (state) {
        "on" -> Brand.current.ok
        "off" -> Brand.current.flag
        else -> null
    }
    val words get() = when (state) {
        "on" -> "On"
        "off" -> "Off"
        "partial" -> "Partly encrypted"
        "waiting" -> "Waiting for approval"
        "encrypting" -> "Encrypting"
        else -> "Unknown"
    }
}
