package com.ericedouard.life.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale

/** A calendar day shown on the left of a dated row (`PersonPage`, `MatterPage`, `MatterHistoryPage`). */
data class RowDay(val number: String, val month: String?, val spoken: String)

private val MONTH_FORMAT = DateTimeFormatter.ofPattern("MMM", Locale.ENGLISH)
private val SPOKEN_DAY_FORMAT = DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.ENGLISH)

fun rowDayOf(date: LocalDate, showMonth: Boolean = true): RowDay = RowDay(
    number = date.dayOfMonth.toString(),
    month = if (showMonth) date.format(MONTH_FORMAT) else null,
    spoken = date.format(SPOKEN_DAY_FORMAT),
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

/** Day numeral in DM Sans Medium with optional month below (stacked horizontally at large text). */
@Composable
fun DayNumeral(day: RowDay, emphasized: Boolean = false, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val color = if (emphasized) brand.ink else brand.muted
    val numberStyle = TextStyle(
        fontFamily = Brand.display,
        fontWeight = FontWeight.Medium,
        fontSize = 27.sp,
        lineHeight = 27.sp,
        letterSpacing = (-0.5).sp,
        fontFeatureSettings = "tnum",
        color = color,
    )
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
            BasicText(day.number, style = numberStyle)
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
 * - At large font scale, puts the day above the words.
 * - When `spokenDescription` is provided, merges semantics so TalkBack reads the day with the words.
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
            if (day != null) DayNumeral(day, emphasized = emphasizedDay)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
                Box(Modifier.weight(1f)) { content() }
                trailing?.invoke()
            }
        }
    } else {
        Row(semanticsModifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.Top) {
            if (hasDayColumn) {
                Box(Modifier.width(46.dp).padding(top = 1.dp)) {
                    if (day != null) DayNumeral(day, emphasized = emphasizedDay)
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

/** One quiet full-width navigation row with a trailing chevron ("History ›", matter row under a request). */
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
        BasicText(
            "›",
            style = TextStyle(fontFamily = Brand.sans, fontSize = 18.sp, lineHeight = 20.sp, color = brand.muted),
        )
    }
}
