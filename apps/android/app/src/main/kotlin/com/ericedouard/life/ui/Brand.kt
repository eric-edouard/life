package com.ericedouard.life.ui

import com.ericedouard.life.R
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/**
 * Life's brand, copied from `assets/brand/tokens.css` (eric-edouard/life, `docs/brand.md`): mostly black and cream,
 * colour only where it means something (`flag` needs him, `ai` is Life's or a link, `ok` worked). The system sans
 * reads; IBM Plex Mono counts. No borders: fills only.
 */
class Brand(dark: Boolean) {
    val page = Color(if (dark) 0xFF000000 else 0xFFF3F4F5)
    /** In the dark `--raised`, not `--card`: that one is all but the page's own black. */
    val card = Color(if (dark) 0xFF1A1C20 else 0xFFE8E9EB)
    val ink = Color(if (dark) 0xFFFFF8EA else 0xFF0D0E11)
    val muted = Color(if (dark) 0xFF8A867E else 0xFF57544F)
    val flag = Color(if (dark) 0xFFF0896F else 0xFFB3412B)
    val ai = Color(if (dark) 0xFF9AA8EC else 0xFF33468F)
    val ok = Color(if (dark) 0xFF78B88A else 0xFF2C7A4B)

    /** A face's hue, for someone with no picture (`--face-*`, in their order). */
    val faces = if (dark) DARK_FACES else LIGHT_FACES

    /** Cream at a strength: his bubble and quiet pills (`--tint`), plus subtle/selected choice fills (`wash`/`glass`). */
    val tint = ink.copy(alpha = 0.10f)
    val wash = ink.copy(alpha = 0.05f)
    val glass = ink.copy(alpha = 0.14f)

    companion object {
        private val LIGHT_FACES = listOf(0xFFA3345E, 0xFF8F5510, 0xFF7A5A24, 0xFF3F6B35, 0xFF126E66, 0xFF1F5F8B, 0xFF6A3BA6, 0xFF555963).map { Color(it) }
        private val DARK_FACES = listOf(0xFFEE8FB1, 0xFFF2AD5B, 0xFFE3C48F, 0xFFA7CF96, 0xFF6CD0C4, 0xFF86C5F0, 0xFFC59BF0, 0xFFC4C7CF).map { Color(it) }

        val control = 12.dp
        val block = 18.dp
        val panel = 22.dp
        val sans = FontFamily.Default
        @OptIn(ExperimentalTextApi::class)
        val display = FontFamily(
            Font(R.font.dm_sans, FontWeight.Medium, variationSettings = FontVariation.Settings(FontVariation.weight(500))),
            Font(R.font.dm_sans, FontWeight.SemiBold, variationSettings = FontVariation.Settings(FontVariation.weight(600))),
        )
        val mono = FontFamily(
            Font(R.font.ibm_plex_mono_regular, FontWeight.Normal),
            Font(R.font.ibm_plex_mono_medium, FontWeight.Medium),
        )

        val current: Brand @Composable get() = Brand(isSystemInDarkTheme())

        /** The other look's colours, for what stands over a page and its cards (a toast), as Material's inverse surface. */
        val inverse: Brand @Composable get() = Brand(!isSystemInDarkTheme())
    }
}
