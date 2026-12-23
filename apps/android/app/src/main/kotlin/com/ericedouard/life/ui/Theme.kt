package com.ericedouard.life.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback

/** Life's brand over Material: the system's parts (bars, rail, buttons) take its colours, never Material's own. */
@Composable
fun LifeTheme(design: Design, hasHaptics: () -> Boolean, content: @Composable () -> Unit) {
    val brand = Brand.current
    val tint = brand.tint.compositeOver(brand.page)
    val base = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()
    val colors = base.copy(
        primary = brand.ink, onPrimary = brand.page,
        secondary = brand.ink, onSecondary = brand.page, secondaryContainer = tint, onSecondaryContainer = brand.ink,
        background = brand.page, onBackground = brand.ink,
        surface = brand.page, onSurface = brand.ink, surfaceVariant = brand.card, onSurfaceVariant = brand.muted,
        surfaceContainer = brand.page, surfaceContainerLow = brand.page, surfaceContainerHigh = brand.card,
        error = brand.flag, onError = brand.page, outline = brand.muted,
    )
    val system = LocalHapticFeedback.current
    val haptics = remember(system) {
        object : HapticFeedback {
            override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) {
                if (hasHaptics()) system.performHapticFeedback(hapticFeedbackType)
            }
        }
    }
    MaterialTheme(colorScheme = colors) {
        CompositionLocalProvider(LocalDesign provides design, LocalHapticFeedback provides haptics, content = content)
    }
}
