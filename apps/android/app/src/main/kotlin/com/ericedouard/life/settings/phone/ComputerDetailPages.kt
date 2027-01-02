package com.ericedouard.life.settings.phone

import com.ericedouard.life.settings.ComputerSleep

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/** The computer: faithful laptop, Mac mini + screen, or headless Mac mini, with open/shut lid, pause bars, lock, or live still. */
@Composable
internal fun LaptopPicture(
    state: ComputerState,
    still: ImageBitmap? = null,
    hostComputer: SettingsView.HostComputer? = null,
    showMark: Boolean = true,
    isPaused: Boolean = false,
    onOpenScreen: (() -> Unit)? = null,
) {
    val brand = Brand.current
    val mark = painterResource(R.drawable.ic_mark)
    val isMini = hostComputer?.shape == "mini"
    val isHeadless = isMini && hostComputer?.hasScreen == false
    val clickable = if (onOpenScreen != null) {
        Modifier
            .clickable(role = Role.Button, onClick = onOpenScreen)
            .semantics { contentDescription = "See my computer" }
    } else Modifier

    Box(Modifier.fillMaxWidth().padding(vertical = 12.dp), Alignment.Center) {
        Box(
            Modifier
                .widthIn(max = 240.dp)
                .fillMaxWidth()
                .aspectRatio(200f / 132f)
                .then(clickable),
            contentAlignment = Alignment.TopCenter,
        ) {
            Canvas(Modifier.fillMaxSize()) {
                val unit = size.width / 200f
                fun bar(x: Float, y: Float, width: Float, height: Float, radius: Float, color: Color) =
                    drawRoundRect(color, Offset(x * unit, y * unit), Size(width * unit, height * unit), CornerRadius(radius * unit))
                val isAwake = state.power == ComputerState.Power.Awake
                val isAsleep = state.power == ComputerState.Power.Asleep
                val frameColor = brand.ink.copy(alpha = if (isAsleep) 0.14f else 0.22f).compositeOver(brand.page)

                if (isHeadless) {
                    // Headless Mac mini: compact body alone + status LED (never a screen or closed lid).
                    bar(28f, 50f, 144f, 54f, 14f, frameColor)
                    if (isAwake && !isPaused) {
                        drawCircle(brand.ink.copy(alpha = 0.85f), 4.5f * unit, Offset(152f * unit, 84f * unit))
                    }
                    return@Canvas
                }

                if (isMini) {
                    // Mac mini + display (screen + stand + mini box beside corner).
                    bar(86f, 104f, 28f, 22f, 0f, brand.tint)
                    bar(62f, 124f, 76f, 6f, 3f, brand.tint)
                    bar(8f, 0f, 184f, 112f, 10f, frameColor)
                    bar(15f, 7f, 170f, 98f, 5f, if (isAsleep) Color.Black else if (isAwake) brand.page else brand.card)
                    bar(142f, 104f, 54f, 26f, 7f, frameColor)
                    if (isAwake && !isPaused) {
                        drawCircle(brand.ink.copy(alpha = 0.85f), 2.8f * unit, Offset(184f * unit, 118f * unit))
                    }
                } else {
                    // Laptop: lid shuts when asleep/offline (Pick #1).
                    if (isAsleep) {
                        bar(18f, 100f, 164f, 12f, 5f, frameColor)
                        bar(0f, 114f, 200f, 16f, 8f, brand.tint)
                        return@Canvas
                    }
                    bar(18f, 0f, 164f, 112f, 11f, frameColor)
                    bar(25f, 7f, 150f, 98f, 5f, if (isAwake) brand.page else brand.card)
                    bar(0f, 114f, 200f, 16f, 8f, brand.tint)
                }

                if (isAsleep) return@Canvas
                if (isPaused) {
                    // Pick #3: two calm bars mean paused.
                    bar(90f, 40f, 7f, 32f, 3f, brand.muted)
                    bar(103f, 40f, 7f, 32f, 3f, brand.muted)
                    return@Canvas
                }
                if (!isAwake) {
                    // Unknown: quiet dot in center, never claims awake or asleep.
                    drawCircle(brand.muted.copy(alpha = 0.45f), 5f * unit, Offset(100f * unit, 56f * unit))
                    return@Canvas
                }
                if (still != null && state.isLocked != true) {
                    val bx = (if (isMini) 15f else 25f) * unit
                    val by = 7f * unit
                    val bw = (if (isMini) 170f else 150f) * unit
                    val bh = 98f * unit
                    val bezel = Path().apply {
                        addRoundRect(RoundRect(bx, by, bx + bw, by + bh, CornerRadius(5f * unit)))
                    }
                    clipPath(bezel) {
                        drawRect(Color.Black, Offset(bx, by), Size(bw, bh))
                        val scale = minOf(bw / still.width.toFloat(), bh / still.height.toFloat())
                        val dw = (still.width * scale).roundToInt().coerceAtLeast(1)
                        val dh = (still.height * scale).roundToInt().coerceAtLeast(1)
                        val dx = (bx + (bw - dw) / 2f).roundToInt()
                        val dy = (by + (bh - dh) / 2f).roundToInt()
                        drawImage(image = still, dstOffset = IntOffset(dx, dy), dstSize = IntSize(dw, dh))
                    }
                } else {
                    if (state.isLocked == true) {
                        bar(84f, 53f, 32f, 26f, 6f, brand.ink)
                        drawArc(
                            brand.ink, startAngle = 180f, sweepAngle = 180f, useCenter = false, topLeft = Offset(90f * unit, 38f * unit),
                            size = Size(20f * unit, 30f * unit), style = Stroke(width = 5f * unit),
                        )
                    } else if (showMark) {
                        translate(left = 76f * unit, top = 32f * unit) {
                            with(mark) { draw(Size(48f * unit, 48f * unit), colorFilter = ColorFilter.tint(brand.ink)) }
                        }
                    }
                    state.battery?.let { pct ->
                        val clamped = pct.coerceIn(0, 100)
                        val fill = if (clamped < 20) brand.flag else brand.ink
                        drawRoundRect(
                            brand.muted, Offset(141f * unit, 14f * unit), Size(24f * unit, 11f * unit),
                            CornerRadius(2.5f * unit), style = Stroke(width = 1.6f * unit),
                        )
                        bar(166f, 17f, 2.5f, 5f, 1f, brand.muted)
                        val inner = (20f * clamped / 100f).coerceAtLeast(2f)
                        bar(143f, 16f, inner, 7f, 1.5f, fill)
                    }
                }
            }
        }
    }
}

/** His choice of when the computer sleeps, on its way: it stands for two switches, so one goes at a time and a tap on
 * another meanwhile does nothing. In the app's scope: leaving the page never leaves it half done. */
class SleepChoices(private val model: SettingsModel, private val scope: CoroutineScope) {
    var pending by mutableStateOf<ComputerSleep.Choice?>(null)
        private set

    fun choose(choice: ComputerSleep.Choice) {
        val view = model.view ?: return
        val never = view.setting(SettingsMap.NEVER_SLEEP) ?: return
        if (pending != null || choice == ComputerSleep.of(view, model::shown).choice) return
        val isNever = JsonPrimitive(choice == ComputerSleep.Choice.Never)
        fun send(confirmed: Boolean) {
            pending = choice
            val picks = model.picksOf(SettingsMap.KEEP_AWAKE)
            scope.launch {
                try {
                    if (model.shown(never) != isNever && model.sent(never, isNever, confirmed) != SettingSave.Saved) return@launch
                    if (choice == ComputerSleep.Choice.Never) return@launch
                    // From the read after the first change, of the same Life. His own tap on this switch meanwhile stands.
                    val keep = model.view?.setting(SettingsMap.KEEP_AWAKE)?.takeIf { it.readFrom == never.readFrom } ?: return@launch
                    val isKept = JsonPrimitive(choice == ComputerSleep.Choice.WhenIdle)
                    if (model.picksOf(keep.key) == picks && model.shown(keep) != isKept) model.sent(keep, isKept, confirmed = false)
                } finally {
                    pending = null
                }
            }
        }
        if (model.shown(never) == isNever) send(confirmed = false) else model.asking(never, isNever, ::send)
    }
}

/** A made-up day in 24 bars, the hours asleep low and grey. */
@Composable
internal fun DayExample(choice: ComputerSleep.Choice) {
    val brand = Brand.current
    Column(Modifier.inset.padding(vertical = 16.dp), Arrangement.spacedBy(8.dp)) {
        BasicText("Example", style = small(brand.muted))
        BasicText("Available ${24 - choice.asleep.size} of 24 hours", style = heading(brand.ink))
        Row(Modifier.fillMaxWidth().height(56.dp), Arrangement.spacedBy(3.dp), Alignment.Bottom) {
            repeat(24) { hour ->
                val isAsleep = hour in choice.asleep
                Box(
                    Modifier.weight(1f).height(if (isAsleep) 8.dp else 56.dp)
                        .background(if (isAsleep) brand.tint else brand.ink, RoundedCornerShape(3.dp)),
                )
            }
        }
        Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
            listOf("Midnight", "Noon", "Midnight").forEach { BasicText(it, style = small(brand.muted)) }
        }
        if (choice != ComputerSleep.Choice.Never) {
            BasicText("While asleep, Life can’t listen, answer or remind you.", style = small(brand.muted))
        }
    }
}
