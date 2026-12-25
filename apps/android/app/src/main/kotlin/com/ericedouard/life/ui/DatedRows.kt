package com.ericedouard.life.ui

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

/** A calendar day shown on the left of a dated row (`PersonPage`, `MatterPage`, `MatterHistoryPage`). */
data class RowDay(val number: String, val month: String?, val spoken: String, val spokenDate: String = spoken)

private val MONTH_FORMAT = DateTimeFormatter.ofPattern("MMM", Locale.ENGLISH)
private val SPOKEN_DAY_FORMAT = DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.ENGLISH)
private val SPOKEN_DATE_FORMAT = DateTimeFormatter.ofPattern("d MMMM", Locale.ENGLISH)

fun rowDayOf(date: LocalDate, showMonth: Boolean = true): RowDay = RowDay(
    number = date.dayOfMonth.toString(),
    month = if (showMonth) date.format(MONTH_FORMAT) else null,
    spoken = date.format(SPOKEN_DAY_FORMAT),
    spokenDate = date.format(SPOKEN_DATE_FORMAT),
)

fun rowDayOf(isoDate: String?, showMonth: Boolean = true): RowDay? {
    val trimmed = isoDate?.trim().orEmpty()
    if (trimmed.isEmpty()) return null
    val parsed = try {
        LocalDate.parse(trimmed)
    } catch (_: DateTimeParseException) {
        return null
    }
    return rowDayOf(parsed, showMonth)
}

fun rowDayOf(instant: Instant?, zone: ZoneId, showMonth: Boolean = true): RowDay? =
    instant?.atZone(zone)?.toLocalDate()?.let { rowDayOf(it, showMonth) }

private fun dayNumberStyle(color: Color) = TextStyle(
    fontFamily = Brand.display,
    fontWeight = FontWeight.SemiBold,
    fontSize = 27.sp,
    lineHeight = 27.sp,
    letterSpacing = (-0.5).sp,
    fontFeatureSettings = "tnum",
    color = color,
)

/** Day numeral in DM Sans SemiBold with optional month below, fixed to at least the width of "00" so every section aligns. */
@Composable
fun DayNumeral(day: RowDay, emphasized: Boolean = false, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val color = if (emphasized) brand.ink else brand.muted
    val numberStyle = dayNumberStyle(color)
    val monthStyle = TextStyle(
        fontFamily = Brand.sans,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 15.sp,
        color = color,
    )
    if (isLargeText) {
        Row(modifier, horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.Bottom) {
            BasicText(day.number, style = numberStyle)
            if (!day.month.isNullOrBlank()) BasicText(day.month, Modifier.padding(bottom = 2.dp), style = monthStyle)
        }
    } else {
        Column(modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Box(contentAlignment = Alignment.CenterStart) {
                BasicText("00", Modifier.alpha(0f).clearAndSetSemantics {}, style = numberStyle)
                BasicText(day.number, style = numberStyle)
            }
            if (!day.month.isNullOrBlank()) BasicText(day.month, style = monthStyle)
        }
    }
}

/** Shared row title and quiet one-sentence body (`PersonTop.swift`'s `RowWords`). */
@Composable
fun RowWords(
    title: String,
    text: String? = null,
    titleColor: Color = Brand.current.ink,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        BasicText(title, style = heading(titleColor).copy(lineHeight = 22.sp))
        if (!text.isNullOrBlank()) {
            BasicText(text, style = TextStyle(fontFamily = Brand.sans, fontSize = 15.sp, lineHeight = 21.sp, color = brand.muted))
        }
    }
}

/**
 * Shared dated row (`PersonPage`, `MatterPage`, `MatterHistoryPage`):
 * - When `hasDayColumn` is false (no row in the list has a day), reserves no empty left column.
 * - When `hasDayColumn` is true, reserves the exact width of "00" so every section's words share one left edge, gap 16 dp.
 * - At large font scale, puts the day above the words.
 * - When `spokenDescription` is provided, merges semantics so TalkBack reads the day with the words. The numeral alone is
 *   never read: the words beside it say the day.
 */
@Composable
fun DatedRow(
    day: RowDay?,
    hasDayColumn: Boolean,
    emphasizedDay: Boolean = false,
    spokenDescription: String? = null,
    trailing: (@Composable () -> Unit)? = null,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val semanticsModifier = if (spokenDescription != null) {
        modifier.semantics(mergeDescendants = true) { contentDescription = spokenDescription }
    } else {
        modifier
    }
    if (isLargeText) {
        Column(semanticsModifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (day != null) DayNumeral(day, emphasized = emphasizedDay, modifier = Modifier.clearAndSetSemantics {})
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
                Box(Modifier.weight(1f)) { content() }
                trailing?.invoke()
            }
        }
    } else {
        Row(semanticsModifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.Top) {
            if (hasDayColumn) {
                Box(Modifier.padding(top = 1.dp), contentAlignment = Alignment.TopStart) {
                    if (day != null) {
                        DayNumeral(day, emphasized = emphasizedDay, modifier = Modifier.clearAndSetSemantics {})
                    } else {
                        BasicText("00", Modifier.alpha(0f).clearAndSetSemantics {}, style = dayNumberStyle(Brand.current.muted))
                    }
                }
            }
            Box(Modifier.weight(1f)) { content() }
            trailing?.invoke()
        }
    }
}

/** Quiet section label over rows ("Needs you", "Also open", "Still open"). */
@Composable
fun QuietSectionLabel(words: String, modifier: Modifier = Modifier) {
    val brand = Brand.current
    BasicText(
        words,
        modifier.semantics { heading() },
        style = TextStyle(fontFamily = Brand.sans, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, lineHeight = 18.sp, color = brand.muted),
    )
}

/** One quiet full-width navigation row with the app's muted chevron icon ("History", matter row under a request). */
@Composable
fun QuietLinkRow(label: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val brand = Brand.current
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = 10.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BasicText(
            label,
            Modifier.weight(1f).padding(end = 16.dp),
            style = TextStyle(fontFamily = Brand.sans, fontSize = 15.sp, lineHeight = 20.sp, color = brand.muted),
        )
        Icon(
            painterResource(R.drawable.ic_chevron_right),
            contentDescription = null,
            modifier = Modifier.size(16.dp),
            tint = brand.muted,
        )
    }
}

/** A real messaging network mark from `assets/marks/networks`, or nothing if unknown (never a generic bubble). */
@Composable
fun NetworkMarkIcon(network: String, size: Dp = 16.dp, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val mark = remember(network) { networkMarkBitmap(context, network) }
    if (mark != null) Image(mark, contentDescription = null, modifier = modifier.size(size))
}

private val networkMarkCache = ConcurrentHashMap<String, ImageBitmap>()

private fun networkMarkBitmap(context: android.content.Context, network: String): ImageBitmap? =
    networkMarkCache[network] ?: try {
        context.assets.open("${network.lowercase(Locale.ROOT)}.png").use { BitmapFactory.decodeStream(it) }
            ?.asImageBitmap()?.also { networkMarkCache[network] = it }
    } catch (_: IOException) {
        null
    }
