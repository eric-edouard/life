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
    return when (val spec = NetworkCatalog.bubble(network)) {
        is NetworkCatalog.BubbleSpec.Solid -> ChatColours(
            SolidColor(Color(if (isDark) spec.darkBg else spec.lightBg)),
            Color(if (isDark) spec.darkText else spec.lightText),
        )
        is NetworkCatalog.BubbleSpec.Gradient -> ChatColours(
            Brush.verticalGradient(spec.stops.map(::Color)),
            Color(spec.text),
        )
        null -> Brand.current.let { ChatColours(SolidColor(it.tint), it.ink) }
    }
}
