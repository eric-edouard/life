package com.ericedouard.life.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor

/** His own bubble in a network's colours, and his words on it: the iPhone's `ChatColours`. */
class ChatColours(val sent: Brush, val text: Color)

@Composable
fun chatColours(network: String): ChatColours {
    val isDark = isSystemInDarkTheme()
    fun of(sent: Long, text: Long) = ChatColours(SolidColor(Color(sent)), Color(text))
    return when (network) {
        "whatsapp" -> if (isDark) of(0xFF005C4B, 0xFFE9EDEF) else of(0xFFD9FDD3, 0xFF111B21)
        "imessage" -> of(0xFF0A84FF, 0xFFFFFFFF)
        "line" -> of(0xFF06C755, 0xFF111111)
        "telegram" -> if (isDark) of(0xFF2B5278, 0xFFFFFFFF) else of(0xFFDCF2BF, 0xFF000000)
        "messenger" -> of(0xFF0866FF, 0xFFFFFFFF)
        "instagram" -> ChatColours(Brush.verticalGradient(listOf(Color(0xFF7A3CF7), Color(0xFF2F6BFF))), Color.White)
        else -> Brand.current.let { ChatColours(SolidColor(it.tint), it.ink) }
    }
}
