package com.ericedouard.life.ui

import android.provider.Settings
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R

/** Minimum interactive touch target (Material / Android accessibility guideline). */
const val MIN_TOUCH_TARGET_DP = 48

/** Font scale from which side-by-side rows stack vertically (`B212`). */
const val LARGE_TEXT_FONT_SCALE = 1.3f

/** Maximum font scale for tab bar labels kept on one line side by side (`B211`). */
const val MAX_TAB_FONT_SCALE = 1.5f

fun shouldStackRow(fontScale: Float, hasTrailing: Boolean): Boolean =
    hasTrailing && fontScale >= LARGE_TEXT_FONT_SCALE

fun clampedTabFontScale(fontScale: Float): Float = fontScale.coerceAtMost(MAX_TAB_FONT_SCALE)

/** A full pill: the primary one filled with ink, the others quiet. Labels of three words at most. Busy, it keeps its size,
 * place and colour around a spinner; [mark] is a drawable after the words. */
@Composable
fun Pill(
    text: String,
    primary: Boolean,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    isBusy: Boolean = false,
    mark: Int? = null,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val interactionSource = remember { MutableInteractionSource() }
    Box(
        modifier
            .springPress(interactionSource, enabled = enabled && !isBusy)
            .alpha(if (enabled || isBusy) 1f else 0.45f)
            .clip(RoundedCornerShape(50))
            .background(if (primary) brand.ink else brand.tint)
            .clickable(
                interactionSource = interactionSource,
                indication = LocalIndication.current,
                enabled = enabled && !isBusy,
                role = Role.Button,
                onClick = onClick,
            )
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(horizontal = 20.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        val ink = if (primary) brand.page else brand.ink
        Row(
            Modifier.alpha(if (isBusy) 0f else 1f),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BasicText(
                text,
                style = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 16.sp, textAlign = TextAlign.Center, color = ink),
            )
            if (mark != null) Icon(painterResource(mark), contentDescription = null, Modifier.size(16.dp), tint = ink)
        }
        if (isBusy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = ink)
    }
}

/** An action beside other words, quieter than [Pill]. */
@Composable
fun QuietChip(label: String, modifier: Modifier = Modifier, enabled: Boolean = true, fill: Color = Brand.current.card, onClick: () -> Unit) {
    val brand = Brand.current
    val interactionSource = remember { MutableInteractionSource() }
    Box(
        modifier
            .springPress(interactionSource, enabled = enabled)
            .clip(RoundedCornerShape(50))
            .background(fill)
            .alpha(if (enabled) 1f else 0.45f)
            .clickable(
                interactionSource = interactionSource,
                indication = LocalIndication.current,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick,
            )
            .heightIn(min = 36.dp)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            label,
            style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold),
        )
    }
}

fun body(color: Color) = TextStyle(fontFamily = Brand.sans, fontSize = 17.sp, lineHeight = 24.sp, color = color)
fun small(color: Color) = TextStyle(fontFamily = Brand.sans, fontSize = 14.sp, lineHeight = 20.sp, color = color)
fun heading(color: Color) = TextStyle(fontFamily = Brand.sans, fontWeight = FontWeight.SemiBold, fontSize = 17.sp, color = color)
fun title(color: Color) = TextStyle(fontFamily = Brand.sans, fontWeight = FontWeight.SemiBold, fontSize = 28.sp, color = color)

/** Large DM Sans headline (`>= 24 pt`, true brand display type). */
fun headline(color: Color) = TextStyle(
    fontFamily = Brand.display,
    fontWeight = FontWeight.SemiBold,
    fontSize = 29.sp,
    lineHeight = 34.sp,
    letterSpacing = (-0.5).sp,
    color = color,
)

/** True when Android's animator scale is 0 (Remove animations / reduced motion). */
val isReducedMotion: Boolean
    @Composable get() = Settings.Global.getFloat(LocalContext.current.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

/** `size` points with `spacing` more between lines than the system's own, as the design catalog counts them. */
fun TextStyle.sized(size: Float, spacing: Float, weight: Float) =
    copy(fontSize = size.sp, lineHeight = (size * 1.2f + spacing).sp, fontWeight = FontWeight(weight.toInt()))

/** What a page says when it has nothing to show, or while it reads. */
@Composable
fun QuietNote(words: String) = BasicText(words, style = body(Brand.current.muted))

@Composable
fun SectionHeading(words: String) = BasicText(words, Modifier.semantics { heading() }, style = heading(Brand.current.ink))

/** From this text size on, what stands side by side is stacked. */
val isLargeText: Boolean @Composable get() = LocalDensity.current.fontScale >= LARGE_TEXT_FONT_SCALE

@Composable
fun Panel(content: @Composable () -> Unit) {
    Column(
        Modifier.fillMaxWidth().background(Brand.current.card, RoundedCornerShape(Brand.block)).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) { content() }
}

/** A label, then a status dot paired with its word: side by side, or stacked in large text. */
@Composable
fun Line(label: String, tone: Color, value: String, isCount: Boolean = false) {
    val brand = Brand.current
    val words = @Composable { modifier: Modifier ->
        // A long value wraps beside its dot.
        Row(modifier, Arrangement.End, Alignment.CenterVertically) {
            Box(Modifier.size(8.dp).background(tone, CircleShape))
            BasicText(
                value, Modifier.padding(start = 8.dp).weight(1f, fill = false),
                style = TextStyle(fontFamily = if (isCount) Brand.mono else Brand.sans, fontWeight = FontWeight.Medium, fontSize = 13.sp, color = brand.ink),
            )
        }
    }
    // Read as one: "Queue, 0 records".
    val spoken = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}
    if (isLargeText) {
        Column(spoken, Arrangement.spacedBy(4.dp)) {
            BasicText(label, style = body(brand.muted))
            words(Modifier)
        }
    } else {
        Row(spoken, verticalAlignment = Alignment.CenterVertically) {
            BasicText(label, style = body(brand.muted))
            words(Modifier.weight(1f).padding(start = 16.dp))
        }
    }
}

/** The draft's dashed outline: the one outline Life draws. */
fun Modifier.dashedOutline(color: Color, shape: Shape = RoundedCornerShape(Brand.control)) = drawBehind {
    drawOutline(
        shape.createOutline(size, layoutDirection, this), color,
        style = Stroke(width = 1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(8f, 6f))),
    )
}

const val PICK_ONE_OR_MORE = "Pick one or more"

fun confirmChoiceLabel(count: Int): String = if (count > 1) "Confirm ($count)" else "Confirm"

/** Multi-select square checkbox shared by Level 1 thread questions and Level 2 requests. */
@Composable
fun ChoiceCheckbox(isOn: Boolean, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val shape = RoundedCornerShape(6.dp)
    Box(
        modifier.size(22.dp).clip(shape)
            .then(if (isOn) Modifier.background(brand.ink) else Modifier.border(2.dp, brand.muted, shape)),
        contentAlignment = Alignment.Center,
    ) {
        if (isOn) {
            Icon(painterResource(R.drawable.ic_tick), contentDescription = null, tint = brand.page, modifier = Modifier.size(14.dp))
        }
    }
}

/** Primary Confirm pill for multi-select questions and requests; calm sage is reserved for confirmed state. */
@Composable
fun ConfirmPill(
    count: Int,
    enabled: Boolean = true,
    isBusy: Boolean = false,
    busyStatus: String? = null,
    isConfirmed: Boolean = false,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val active = enabled && count > 0 && !isBusy && !isConfirmed
    val interactionSource = remember { MutableInteractionSource() }
    val fill = when {
        isConfirmed -> brand.ok
        active || isBusy -> brand.ink
        else -> brand.tint
    }
    Box(
        modifier
            .springPress(interactionSource, enabled = active)
            .clip(RoundedCornerShape(50))
            .background(fill)
            .alpha(if (active || isBusy || isConfirmed) 1f else 0.4f)
            .clickable(
                interactionSource = interactionSource,
                indication = LocalIndication.current,
                enabled = active,
                role = Role.Button,
                onClick = onClick,
            )
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(horizontal = 18.dp, vertical = 12.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            confirmChoiceLabel(count),
            modifier = Modifier.alpha(if (isBusy || isConfirmed) 0f else 1f),
            style = TextStyle(
                fontWeight = FontWeight.SemiBold, fontSize = 16.sp, textAlign = TextAlign.Center,
                color = if (active || isBusy || isConfirmed) brand.page else brand.ink,
            ),
        )
        if (isBusy) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = brand.page)
                if (!busyStatus.isNullOrEmpty()) {
                    BasicText(
                        busyStatus,
                        style = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 16.sp, textAlign = TextAlign.Center, color = brand.page),
                    )
                }
            }
        } else if (isConfirmed) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(painterResource(R.drawable.ic_tick), contentDescription = null, tint = brand.page, modifier = Modifier.size(16.dp))
                BasicText(
                    "Done",
                    style = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 16.sp, textAlign = TextAlign.Center, color = brand.page),
                )
            }
        }
    }
}
