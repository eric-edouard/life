package com.ericedouard.life.onboarding

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.R
import com.ericedouard.life.messaging.NetworkMark
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.phone.ComputerState
import com.ericedouard.life.settings.phone.KeptAudio
import com.ericedouard.life.settings.phone.KeptVoices
import com.ericedouard.life.settings.phone.LaptopPicture
import com.ericedouard.life.settings.phone.RecordingPrivacyExample
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.springPress
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlinx.coroutines.delay

/** Connection state rendered by [LinkPicture]. */
enum class LinkPictureState { Going, Together, Apart }

/**
 * The day to come (`DayIntroPicture` in `DayPictures.swift`): Life in the middle, six moments on the arc around it,
 * staggered on arrival.
 */
@Composable
fun DayIntroPicture(modifier: Modifier = Modifier) {
    val brand = Brand.current
    val presence = LocalDayPresence.current
    val density = LocalDensity.current

    BoxWithConstraints(
        modifier
            .fillMaxWidth()
            .widthIn(max = 353.dp)
            .aspectRatio(353f / 236f)
            .clearAndSetSemantics { contentDescription = "Your day, from the night to the evening" },
    ) {
        val widthPx = with(density) { maxWidth.toPx() }
        val heightPx = with(density) { maxHeight.toPx() }
        val radius = widthPx * 0.415f
        val centerX = widthPx / 2f
        val centerY = heightPx - with(density) { 18.dp.toPx() }
        val markSize = 46.dp
        val markHalfPx = with(density) { (markSize / 2).toPx() }

        fun place(index: Int): Offset {
            val angle = PI * (1.0 - (index + 0.32) / 5.64)
            return Offset(
                x = centerX + (radius * cos(angle)).toFloat(),
                y = centerY - (radius * sin(angle)).toFloat(),
            )
        }

        Canvas(Modifier.fillMaxSize()) {
            drawArc(
                color = brand.tint,
                startAngle = 180f,
                sweepAngle = 180f,
                useCenter = false,
                topLeft = Offset(centerX - radius, centerY - radius),
                size = Size(radius * 2f, radius * 2f),
                style = Stroke(width = 3.5.dp.toPx(), cap = StrokeCap.Round),
            )
            // Punch clean gaps behind each moment disc.
            for (index in 0 until 6) {
                drawCircle(
                    color = brand.page,
                    radius = markHalfPx + 5.dp.toPx(),
                    center = place(index),
                )
            }
        }

        Icon(
            painterResource(R.drawable.ic_mark),
            contentDescription = null,
            tint = brand.ink,
            modifier = Modifier
                .size(56.dp)
                .align(Alignment.BottomCenter)
                .offset(y = (-26).dp),
        )

        for (index in 0 until 6) {
            val pt = place(index)
            Box(
                Modifier
                    .offset { IntOffset((pt.x - markHalfPx).roundToInt(), (pt.y - markHalfPx).roundToInt()) }
                    .size(markSize)
                    .stageElement(isPresented = presence.isShown, order = index * 2 + 1, direction = presence.direction)
                    .clip(CircleShape)
                    .background(brand.card),
                contentAlignment = Alignment.Center,
            ) {
                IntroMomentGlyph(index, brand)
            }
        }
    }
}

@Composable
private fun IntroMomentGlyph(index: Int, brand: Brand) {
    when (index) {
        0 -> Canvas(Modifier.size(22.dp)) {
            drawCrescentMoon(Offset(size.width / 2f, size.height / 2f), size.minDimension * 0.45f, brand.ink, brand.card)
        }
        1 -> Row(
            horizontalArrangement = Arrangement.spacedBy(2.5.dp),
            verticalAlignment = Alignment.Bottom,
        ) {
            listOf(10.dp, 18.dp, 7.dp, 15.dp, 20.dp).forEach { h ->
                Box(Modifier.width(3.5.dp).height(h).clip(CircleShape).background(brand.ink))
            }
        }
        2 -> Canvas(Modifier.size(width = 18.dp, height = 24.dp)) {
            drawMapPin(brand.ink, brand.card)
        }
        3 -> PendantFace(isSquare = false, modifier = Modifier.size(28.dp))
        4 -> Icon(painterResource(R.drawable.ic_chat), contentDescription = null, tint = brand.ink, modifier = Modifier.size(22.dp))
        else -> Icon(painterResource(R.drawable.ic_mic), contentDescription = null, tint = brand.ink, modifier = Modifier.size(22.dp))
    }
}

/**
 * The computer working through the night, its memory as lit dots, under stars and a crescent moon (`NightPicture`).
 */
@Composable
fun NightPicture(isAwake: Boolean, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val screenAlpha by animateFloatAsState(
        targetValue = if (isAwake) 1f else 0.18f,
        animationSpec = Motion.finiteSpec(tween(420), isReducedMotion),
        label = "nightAwake",
    )
    Canvas(
        modifier
            .fillMaxWidth()
            .widthIn(max = 320.dp)
            .aspectRatio(353f / 220f)
            .clearAndSetSemantics { contentDescription = "Your computer at night, working" },
    ) {
        val sx = size.width / 353f
        val sy = size.height / 220f
        val alphas = floatArrayOf(0.5f, 0.25f, 0.75f)
        val radii = floatArrayOf(1.2f, 1.8f, 1.0f)
        for (star in 0 until 24) {
            val x = ((star * 97 + 31) % 353) * sx
            val y = ((star * 43 + 14) % 115) * sy
            drawCircle(brand.ink.copy(alpha = alphas[star % 3]), radii[star % 3] * sx, Offset(x, y))
        }
        drawCrescentMoon(Offset(286f * sx, 38f * sy), 18f * sx, brand.ink, brand.page)
        drawLaptop(
            topLeft = Offset(94f * sx, 92f * sy),
            width = 165f * sx,
            brand = brand,
            litDots = true,
            screenAlpha = screenAlpha,
        )
    }
}

/**
 * The computer's memory and an encrypted copy in the cloud (`BackupPicture`).
 */
@Composable
fun BackupPicture(isOn: Boolean, modifier: Modifier = Modifier) {
    val brand = Brand.current
    Canvas(
        modifier
            .fillMaxWidth()
            .widthIn(max = 320.dp)
            .aspectRatio(353f / 210f)
            .clearAndSetSemantics { contentDescription = "A locked copy in the cloud" },
    ) {
        val sx = size.width / 353f
        val sy = size.height / 210f
        drawLaptop(
            topLeft = Offset(12f * sx, 76f * sy),
            width = 152f * sx,
            brand = brand,
            litDots = true,
            screenAlpha = 1f,
        )
        for (dot in 0 until 3) {
            drawCircle(
                color = brand.ink.copy(alpha = if (isOn) 1f else 0.3f),
                radius = 4f * sx,
                center = Offset((182f + dot * 13f) * sx, 118f * sy),
            )
        }
        // Cloud body
        val cx = 222f * sx
        val cy = 54f * sy
        drawCircle(brand.card, 24f * sx, Offset(cx + 28f * sx, cy + 68f * sy))
        drawCircle(brand.card, 32f * sx, Offset(cx + 58f * sx, cy + 44f * sy))
        drawCircle(brand.card, 28f * sx, Offset(cx + 96f * sx, cy + 64f * sy))
        drawRect(brand.card, Offset(cx + 28f * sx, cy + 56f * sy), Size(68f * sx, 36f * sy))
        // Padlock
        val lockColor = if (isOn) brand.ok else brand.ink
        drawRoundRect(
            color = lockColor,
            topLeft = Offset(cx + 46f * sx, cy + 56f * sy),
            size = Size(26f * sx, 19f * sy),
            cornerRadius = CornerRadius(4.5f * sx, 4.5f * sx),
        )
        drawArc(
            color = lockColor,
            startAngle = 180f,
            sweepAngle = 180f,
            useCenter = false,
            topLeft = Offset(cx + 52f * sx, cy + 44f * sy),
            size = Size(14f * sx, 14f * sy),
            style = Stroke(width = 3.2f * sx, cap = StrokeCap.Round),
        )
    }
}

/**
 * Ten years of weeks as a 26x20 grid of dots, newest weeks lighting up smoothly (`PastPicture`).
 */
@Composable
fun PastPicture(weeks: Int, unlit: Float = 0.13f, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val presence = LocalDayPresence.current
    val reduceMotion = isReducedMotion
    var landed by remember { mutableStateOf(reduceMotion) }

    LaunchedEffect(presence.isShown) {
        if (presence.isShown && !landed) {
            if (!reduceMotion) delay(240L)
            landed = true
        }
    }

    val all = 520
    val columns = 26
    val lit by animateFloatAsState(
        targetValue = if (landed) weeks.coerceIn(0, all).toFloat() else 0f,
        animationSpec = if (reduceMotion) snap() else tween(durationMillis = 700, easing = FastOutSlowInEasing),
        label = "pastDotsLit",
    )

    Canvas(
        modifier
            .fillMaxWidth()
            .widthIn(max = 320.dp)
            .aspectRatio(353f / 215f)
            .clearAndSetSemantics { contentDescription = "Weeks of your past, one dot each" },
    ) {
        val rows = all / columns
        val stepX = size.width / columns
        val stepY = size.height / rows
        val radius = min(stepX, stepY) * 0.32f
        for (week in 0 until all) {
            val place = all - 1 - week
            val cx = ((place % columns) + 0.5f) * stepX
            val cy = ((place / columns) + 0.5f) * stepY
            val strength = unlit + (1f - unlit) * (lit - week).coerceIn(0f, 1f)
            drawCircle(brand.ink.copy(alpha = strength), radius, Offset(cx, cy))
        }
    }
}

/**
 * A question asked and Life's answer once an AI is connected (`AnswerPicture`).
 */
@Composable
fun AnswerPicture(isAnswered: Boolean, modifier: Modifier = Modifier) {
    val brand = Brand.current
    Column(
        modifier
            .fillMaxWidth()
            .widthIn(max = 320.dp)
            .clearAndSetSemantics {
                contentDescription = if (isAnswered) "A question, answered" else "A question, waiting for an answer"
            },
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
            BasicText(
                "When does Mum’s train arrive?",
                Modifier
                    .clip(RoundedCornerShape(Brand.block))
                    .background(brand.tint)
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                style = TextStyle(fontFamily = Brand.sans, fontSize = 15.sp, color = brand.ink),
            )
        }
        AnimatedContent(
            targetState = isAnswered,
            transitionSpec = { fadeIn(tween(300)) togetherWith fadeOut(tween(180)) },
            label = "answerPicture",
        ) { answered ->
            if (answered) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    BasicText(
                        "18:42, platform 4.",
                        style = TextStyle(fontFamily = Brand.display, fontWeight = FontWeight.SemiBold, fontSize = 22.sp, color = brand.ink),
                    )
                    BasicText(
                        "She wrote it on Tuesday. Leave by 18:15.",
                        style = small(brand.muted),
                    )
                }
            } else {
                Row(
                    Modifier.padding(vertical = 10.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    repeat(3) {
                        Box(Modifier.size(7.dp).clip(CircleShape).background(brand.ink.copy(alpha = 0.35f)))
                    }
                }
            }
        }
    }
}

/**
 * A made-up night of sleep and its stages (`SleepPicture`).
 */
@Composable
fun SleepPicture(modifier: Modifier = Modifier) {
    val brand = Brand.current
    val stages = remember { listOf(2, 1, 3, 3, 2, 1, 0, 1, 3, 2, 2, 1, 0, 2, 1, 1, 0, 2) }
    val alphas = remember { floatArrayOf(0.25f, 0.45f, 0.7f, 1f) }
    Column(
        modifier
            .fillMaxWidth()
            .widthIn(max = 320.dp)
            .clearAndSetSemantics { contentDescription = "A night of sleep, 7 hours 12" },
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        BasicText(
            "7 h 12",
            style = TextStyle(fontFamily = Brand.display, fontWeight = FontWeight.SemiBold, fontSize = 24.sp, color = brand.ink),
        )
        Canvas(Modifier.fillMaxWidth().aspectRatio(340f / 140f)) {
            val sx = size.width / 340f
            val sy = size.height / 166f
            val rowY = floatArrayOf(0f, 44f, 88f, 132f)
            stages.forEachIndexed { index, stage ->
                val w = if (index % 3 == 1) 18.8f else 15f
                drawRoundRect(
                    color = brand.ink.copy(alpha = alphas[stage]),
                    topLeft = Offset(index * 18.8f * sx, rowY[stage] * sy),
                    size = Size(w * sx, 34f * sy),
                    cornerRadius = CornerRadius(7f * sx, 7f * sx),
                )
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            BasicText("23:48", style = TextStyle(fontFamily = Brand.mono, fontSize = 12.sp, color = brand.muted))
            BasicText("07:16", style = TextStyle(fontFamily = Brand.mono, fontSize = 12.sp, color = brand.muted))
        }
    }
}

/**
 * A lock screen at dawn with Life's notification dropping onto it (`DayLockPicture`).
 */
@Composable
fun DayLockPicture(isOn: Boolean = true, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val presence = LocalDayPresence.current
    val reduceMotion = isReducedMotion
    var landed by remember { mutableStateOf(reduceMotion) }

    LaunchedEffect(presence.isShown) {
        if (presence.isShown && !landed) {
            if (!reduceMotion) delay(360L)
            landed = true
        }
    }

    val dropProgress by animateFloatAsState(
        targetValue = if (landed) 1f else 0f,
        animationSpec = if (reduceMotion) snap() else tween(520, easing = FastOutSlowInEasing),
        label = "lockDrop",
    )

    val topShape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)
    val innerShape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp)
    Box(
        modifier
            .width(236.dp)
            .height(188.dp)
            .clip(topShape)
            .background(brand.tint)
            .padding(start = 6.dp, end = 6.dp, top = 6.dp)
            .clearAndSetSemantics {
                contentDescription = if (isOn) "A notification from Life on the lock screen" else "A lock screen with nothing on it"
            },
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .clip(innerShape)
                .background(
                    Brush.verticalGradient(
                        listOf(
                            brand.ai.copy(alpha = 0.42f),
                            brand.card,
                            brand.page,
                        ),
                    ),
                )
                .padding(top = 20.dp, start = 10.dp, end = 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            BasicText(
                "8:40",
                style = TextStyle(fontFamily = Brand.display, fontWeight = FontWeight.SemiBold, fontSize = 30.sp, color = brand.ink),
            )
            if (isOn) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .graphicsLayer {
                            alpha = dropProgress
                            translationY = (1f - dropProgress) * -28f
                            val s = 0.94f + 0.06f * dropProgress
                            scaleX = s
                            scaleY = s
                        }
                        .clip(RoundedCornerShape(16.dp))
                        .background(brand.card)
                        .padding(10.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        Modifier
                            .size(28.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(brand.ink),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(painterResource(R.drawable.ic_mark), contentDescription = null, tint = brand.page, modifier = Modifier.size(16.dp))
                    }
                    Column {
                        BasicText("Leave now for the station", style = TextStyle(fontFamily = Brand.sans, fontWeight = FontWeight.SemiBold, fontSize = 12.sp, color = brand.ink))
                        BasicText("20 min with traffic", style = TextStyle(fontFamily = Brand.sans, fontSize = 11.sp, color = brand.muted))
                    }
                }
            }
        }
    }
}

/**
 * A morning schedule where a mail turns into a calendar item (`MailPicture`).
 */
@Composable
fun MailPicture(modifier: Modifier = Modifier) {
    val brand = Brand.current
    val presence = LocalDayPresence.current
    val reduceMotion = isReducedMotion
    var landed by remember { mutableStateOf(reduceMotion) }

    LaunchedEffect(presence.isShown) {
        if (presence.isShown && !landed) {
            if (!reduceMotion) delay(360L)
            landed = true
        }
    }

    val drop by animateFloatAsState(
        targetValue = if (landed) 1f else 0f,
        animationSpec = if (reduceMotion) snap() else tween(520, easing = FastOutSlowInEasing),
        label = "mailDrop",
    )

    Column(
        modifier
            .fillMaxWidth()
            .widthIn(max = 320.dp)
            .clearAndSetSemantics { contentDescription = "A mail turned into a meeting" },
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        listOf("09:00", "10:00", "11:00").forEachIndexed { idx, hour ->
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.Top,
            ) {
                BasicText(
                    hour,
                    Modifier.width(44.dp).padding(top = 6.dp),
                    style = TextStyle(fontFamily = Brand.mono, fontSize = 12.sp, color = brand.muted),
                )
                when (idx) {
                    0 -> Box(
                        Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(12.dp))
                            .background(brand.card)
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                    ) {
                        BasicText("Market stall, Sam", style = heading(brand.ink))
                    }
                    1 -> Column(
                        Modifier
                            .weight(1f)
                            .graphicsLayer {
                                alpha = drop
                                translationY = (1f - drop) * -18f
                                val s = 0.94f + 0.06f * drop
                                scaleX = s
                                scaleY = s
                            }
                            .clip(RoundedCornerShape(12.dp))
                            .background(brand.ink)
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        BasicText("Call the printer", style = heading(brand.page))
                        BasicText("from their mail this morning", style = small(brand.page.copy(alpha = 0.72f)))
                    }
                    else -> Box(
                        Modifier
                            .weight(1f)
                            .padding(top = 12.dp)
                            .height(1.dp)
                            .background(brand.tint),
                    )
                }
            }
        }
    }
}

/**
 * Stylized map with roads and a conversation pin landing from above (`MapPicture`).
 */
@Composable
fun MapPicture(isOn: Boolean, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val presence = LocalDayPresence.current
    val reduceMotion = isReducedMotion
    var landed by remember { mutableStateOf(reduceMotion) }

    LaunchedEffect(presence.isShown) {
        if (presence.isShown && !landed) {
            if (!reduceMotion) delay(320L)
            landed = true
        }
    }

    val pinDrop by animateFloatAsState(
        targetValue = if (isOn && landed) 1f else 0f,
        animationSpec = if (reduceMotion) snap() else tween(440, easing = FastOutSlowInEasing),
        label = "mapPinDrop",
    )

    Box(
        modifier
            .fillMaxWidth()
            .widthIn(max = 340.dp)
            .aspectRatio(353f / 210f)
            .clearAndSetSemantics { contentDescription = "Conversations on a map" },
        contentAlignment = Alignment.Center,
    ) {
        Canvas(Modifier.fillMaxSize()) {
            val sx = size.width / 353f
            val sy = size.height / 210f
            val roadColor = if (isOn) brand.tint else brand.card
            fun road(width: Float, x0: Float, y0: Float, x1: Float, y1: Float, x2: Float, y2: Float, x3: Float, y3: Float) {
                val p = Path().apply {
                    moveTo(x0 * sx, y0 * sy)
                    cubicTo(x1 * sx, y1 * sy, x2 * sx, y2 * sy, x3 * sx, y3 * sy)
                }
                drawPath(p, roadColor, style = Stroke(width = width * sx, cap = StrokeCap.Round))
            }
            road(15f, -10f, 154f, 120f, 128f, 220f, 180f, 370f, 60f)
            road(9f, 60f, -10f, 80f, 64f, 60f, 128f, 122f, 220f)
            road(9f, 236f, -10f, 226f, 70f, 264f, 134f, 246f, 220f)
            road(9f, -10f, 56f, 110f, 40f, 220f, 88f, 370f, 140f)
            drawRoundRect(
                color = brand.tint.copy(alpha = 0.6f),
                topLeft = Offset(150f * sx, 148f * sy),
                size = Size(64f * sx, 36f * sy),
                cornerRadius = CornerRadius(10f * sx, 10f * sx),
            )
            if (isOn) {
                drawCircle(brand.ink.copy(alpha = 0.35f), 7f * sx, Offset(74f * sx, 142f * sy))
                drawCircle(brand.ink.copy(alpha = 0.35f), 7f * sx, Offset(258f * sx, 48f * sy))
            }
        }
        if (isOn) {
            Column(
                Modifier.graphicsLayer {
                    alpha = pinDrop
                    translationY = (1f - pinDrop) * -28f
                },
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Column(
                    Modifier
                        .clip(RoundedCornerShape(12.dp))
                        .background(brand.card)
                        .padding(horizontal = 14.dp, vertical = 8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    BasicText("Coffee with Sam", style = heading(brand.ink))
                    BasicText("Tuesday, 10:20", style = small(brand.muted))
                }
                Canvas(Modifier.size(width = 30.dp, height = 40.dp)) {
                    drawMapPin(brand.ink, brand.page)
                }
            }
        }
    }
}

/**
 * Pendant hanging on its cord with live light and optional connected ripple (`WornPendantPicture`).
 */
@Composable
fun WornPendantPicture(
    isLit: Boolean,
    isSquare: Boolean,
    isConnected: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val reduceMotion = isReducedMotion
    val rippleProgress by animateFloatAsState(
        targetValue = if (isConnected) 1f else 0f,
        animationSpec = if (reduceMotion) snap() else tween(800, easing = FastOutSlowInEasing),
        label = "pendantRipple",
    )
    Canvas(
        modifier
            .width(120.dp)
            .height(186.dp)
            .clearAndSetSemantics {
                contentDescription = if (isSquare) "Limitless Pendant" else "Omi pendant"
            },
    ) {
        val cx = size.width / 2f
        val bodyCenterY = size.height * 0.68f
        // Cord
        drawLine(
            color = brand.tint,
            start = Offset(cx, 0f),
            end = Offset(cx, bodyCenterY - 34.dp.toPx()),
            strokeWidth = 3.dp.toPx(),
            cap = StrokeCap.Round,
        )
        // Connected ripple
        if (isConnected && !reduceMotion && rippleProgress in 0.01f..0.99f) {
            val rippleColor = if (isSquare) brand.ink else brand.ai
            drawCircle(
                color = rippleColor.copy(alpha = (1f - rippleProgress) * 0.45f),
                radius = 36.dp.toPx() + rippleProgress * 28.dp.toPx(),
                center = Offset(cx, bodyCenterY),
                style = Stroke(width = 2.dp.toPx()),
            )
        }
        // Body
        val ledColor = when {
            !isLit -> brand.muted.copy(alpha = 0.3f)
            isConnected -> brand.ok
            isSquare -> brand.ink
            else -> brand.ai
        }
        if (isSquare) {
            val outer = 62.dp.toPx()
            val inner = 52.dp.toPx()
            drawRoundRect(
                color = brand.tint,
                topLeft = Offset(cx - outer / 2f, bodyCenterY - outer / 2f),
                size = Size(outer, outer),
                cornerRadius = CornerRadius(16.dp.toPx(), 16.dp.toPx()),
            )
            drawRoundRect(
                color = brand.card,
                topLeft = Offset(cx - inner / 2f, bodyCenterY - inner / 2f),
                size = Size(inner, inner),
                cornerRadius = CornerRadius(12.dp.toPx(), 12.dp.toPx()),
            )
            drawRoundRect(
                color = ledColor,
                topLeft = Offset(cx - 11.dp.toPx(), bodyCenterY + 14.dp.toPx()),
                size = Size(22.dp.toPx(), 4.dp.toPx()),
                cornerRadius = CornerRadius(2.dp.toPx(), 2.dp.toPx()),
            )
        } else {
            drawCircle(brand.tint, 34.dp.toPx(), Offset(cx, bodyCenterY))
            drawCircle(brand.card, 29.dp.toPx(), Offset(cx, bodyCenterY))
            drawCircle(ledColor, 6.dp.toPx(), Offset(cx, bodyCenterY))
        }
    }
}

/** Small pendant face icon (`PendantFace` in `DayScenes.swift`). */
@Composable
fun PendantFace(isSquare: Boolean, modifier: Modifier = Modifier) {
    val brand = Brand.current
    Canvas(modifier) {
        val cx = size.width / 2f
        val cy = size.height / 2f
        val d = size.minDimension
        if (isSquare) {
            drawRoundRect(brand.tint, Offset(cx - d * 0.44f, cy - d * 0.46f), Size(d * 0.88f, d * 0.92f), CornerRadius(d * 0.22f))
            drawRoundRect(brand.card, Offset(cx - d * 0.36f, cy - d * 0.38f), Size(d * 0.72f, d * 0.76f), CornerRadius(d * 0.16f))
            drawRoundRect(brand.ink, Offset(cx - d * 0.16f, cy + d * 0.18f), Size(d * 0.32f, d * 0.07f), CornerRadius(d * 0.035f))
        } else {
            drawCircle(brand.tint, d * 0.47f, Offset(cx, cy))
            drawCircle(brand.card, d * 0.40f, Offset(cx, cy))
            drawCircle(brand.ink, d * 0.10f, Offset(cx, cy))
        }
    }
}

/**
 * Three pendant picks hung side by side: Omi, Limitless, and No pendant (`PendantPicks` in `DayScenes.swift`).
 */
@Composable
fun PendantPicks(
    onPick: (PendantKind?) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        PendantPickTile("Omi", PendantKind.Omi, Modifier.weight(1f)) { onPick(PendantKind.Omi) }
        PendantPickTile("Limitless", PendantKind.Limitless, Modifier.weight(1f)) { onPick(PendantKind.Limitless) }
        PendantPickTile("No pendant", null, Modifier.weight(1f)) { onPick(null) }
    }
}

@Composable
private fun PendantPickTile(
    title: String,
    kind: PendantKind?,
    modifier: Modifier,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val interaction = remember { MutableInteractionSource() }
    Column(
        modifier
            .springPress(interaction, pressedScale = 0.97f)
            .clip(RoundedCornerShape(Brand.block))
            .clickable(
                interactionSource = interaction,
                indication = LocalIndication.current,
                role = Role.Button,
                onClick = onClick,
            )
            .padding(vertical = 8.dp, horizontal = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (kind != null) {
            WornPendantPicture(
                isLit = true,
                isSquare = kind == PendantKind.Limitless,
                modifier = Modifier.height(144.dp),
            )
        } else {
            Canvas(Modifier.width(88.dp).height(144.dp)) {
                val cx = size.width / 2f
                val cy = size.height * 0.68f
                drawCircle(
                    color = brand.tint,
                    radius = 30.dp.toPx(),
                    center = Offset(cx, cy),
                    style = Stroke(
                        width = 2.5.dp.toPx(),
                        cap = StrokeCap.Round,
                        pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 14f)),
                    ),
                )
            }
        }
        BasicText(title, style = heading(brand.ink).copy(textAlign = TextAlign.Center))
    }
}

/**
 * Voice rays surrounding a mic or tick badge (`KnownVoicePicture`).
 */
@Composable
fun KnownVoicePicture(isKnown: Boolean, modifier: Modifier = Modifier) {
    val brand = Brand.current
    Box(
        modifier
            .size(164.dp)
            .clearAndSetSemantics {
                contentDescription = if (isKnown) "Your voice, known" else "Your voice, not known yet"
            },
        contentAlignment = Alignment.Center,
    ) {
        Canvas(Modifier.fillMaxSize()) {
            val center = Offset(size.width / 2f, size.height / 2f)
            val inner = size.minDimension * 0.28f
            val outer = size.minDimension * 0.46f
            val rayCount = 24
            for (i in 0 until rayCount) {
                val angle = (i.toDouble() / rayCount) * 2.0 * PI
                val rayLen = if (i % 2 == 0) outer else outer * 0.86f
                drawLine(
                    color = if (isKnown) brand.ok.copy(alpha = 0.85f) else brand.ink.copy(alpha = 0.16f),
                    start = Offset(center.x + (inner * cos(angle)).toFloat(), center.y + (inner * sin(angle)).toFloat()),
                    end = Offset(center.x + (rayLen * cos(angle)).toFloat(), center.y + (rayLen * sin(angle)).toFloat()),
                    strokeWidth = 3.dp.toPx(),
                    cap = StrokeCap.Round,
                )
            }
        }
        Box(
            Modifier
                .size(56.dp)
                .clip(CircleShape)
                .background(if (isKnown) brand.ok.copy(alpha = 0.18f) else brand.card),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                painterResource(if (isKnown) R.drawable.ic_tick else R.drawable.ic_mic),
                contentDescription = null,
                tint = if (isKnown) brand.ok else brand.ink,
                modifier = Modifier.size(26.dp),
            )
        }
    }
}

/**
 * Messaging apps joined to the computer (`ChatsPicture`).
 */
@Composable
fun ChatsPicture(apps: List<Integration>, modifier: Modifier = Modifier) {
    val brand = Brand.current
    Column(
        modifier
            .fillMaxWidth()
            .clearAndSetSemantics { contentDescription = "Your chats, going to your computer" },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        val networks = apps.mapNotNull { it.network }.distinct().take(5)
        if (networks.isNotEmpty()) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                networks.forEach { network ->
                    NetworkMark(network, Modifier.size(36.dp))
                }
            }
        }
        Canvas(Modifier.width(168.dp).height(104.dp)) {
            drawLaptop(Offset(4f, 6f), size.width - 8f, brand, litDots = false, screenAlpha = 0.85f)
        }
    }
}

/**
 * The computer and this phone with three connecting dots (`LinkPicture`).
 */
@Composable
fun LinkPicture(state: LinkPictureState, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val reduceMotion = isReducedMotion
    val activeDot = if (state == LinkPictureState.Going && !reduceMotion) {
        val transition = rememberInfiniteTransition(label = "linkDots")
        val phase by transition.animateFloat(
            initialValue = 0f,
            targetValue = 3f,
            animationSpec = infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Restart),
            label = "linkDotPhase",
        )
        phase.toInt().coerceIn(0, 2)
    } else {
        -1
    }

    Row(
        modifier
            .clearAndSetSemantics {
                contentDescription = when (state) {
                    LinkPictureState.Together -> "Your computer and this phone, connected"
                    LinkPictureState.Going -> "Your computer and this phone, connecting"
                    LinkPictureState.Apart -> "Your computer, not answering"
                }
            },
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        verticalAlignment = Alignment.Bottom,
    ) {
        Canvas(Modifier.width(122.dp).height(82.dp)) {
            drawLaptop(
                topLeft = Offset(2f, 6f),
                width = size.width - 4f,
                brand = brand,
                litDots = state != LinkPictureState.Apart,
                screenAlpha = if (state == LinkPictureState.Apart) 0.25f else 1f,
            )
        }
        Row(
            Modifier.height(78.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            repeat(3) { idx ->
                val dotColor = if (state == LinkPictureState.Together) brand.ok else brand.ink
                val alpha = when (state) {
                    LinkPictureState.Together -> 1f
                    LinkPictureState.Apart -> 0.16f
                    LinkPictureState.Going -> if (reduceMotion || idx == activeDot) 1f else 0.2f
                }
                Box(Modifier.size(7.dp).clip(CircleShape).background(dotColor.copy(alpha = alpha)))
            }
        }
        Box(
            Modifier
                .width(44.dp)
                .height(82.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(brand.tint)
                .padding(4.dp),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier
                    .fillMaxSize()
                    .clip(RoundedCornerShape(8.dp))
                    .background(brand.card),
                contentAlignment = Alignment.Center,
            ) {
                Icon(painterResource(R.drawable.ic_mark), contentDescription = null, tint = brand.ink, modifier = Modifier.size(18.dp))
            }
        }
    }
}

/**
 * A moment's own picture for [DayFinale] (`DayMomentPicture` in `DayFinale.swift`).
 */
@Composable
fun DayMomentPicture(
    page: SetupPage,
    isOn: Boolean,
    walk: SetupWalk,
    pairedKind: PendantKind?,
    modifier: Modifier = Modifier,
) {
    Box(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        when (page) {
            SetupPage.Awake -> NightPicture(isAwake = isOn)
            SetupPage.Backup -> BackupPicture(isOn = isOn)
            SetupPage.Past -> PastPicture(weeks = if (isOn) 260 else 0, unlit = if (isOn) 0.13f else 0.35f)
            SetupPage.Answers -> AnswerPicture(isAnswered = isOn)
            SetupPage.Health -> SleepPicture()
            SetupPage.Notifications -> DayLockPicture(isOn = isOn)
            SetupPage.Google -> MailPicture()
            SetupPage.Place -> MapPicture(isOn = isOn)
            SetupPage.Pendant -> WornPendantPicture(isLit = isOn, isSquare = pairedKind == PendantKind.Limitless, isConnected = isOn)
            SetupPage.Voice -> KnownVoicePicture(isKnown = isOn)
            SetupPage.RecordingPrivacy -> RecordingPrivacyExample(
                voices = if (isOn) KeptVoices.MyConversations else KeptVoices.Everyone,
                audio = KeptAudio.AudioAndWords,
            )
            SetupPage.Logins -> DayLockPicture(isOn = isOn)
            SetupPage.Unlock -> LaptopPicture(ComputerState(ComputerState.Power.Awake, isLocked = !isOn))
            SetupPage.Chats -> ChatsPicture(
                apps = walk.chatApps.filter { if (isOn) it.setup == Integration.Setup.Connected else it.setup != Integration.Setup.Off },
            )
            SetupPage.Plate -> KnownVoicePicture(isKnown = isOn)
        }
    }
}

private fun DrawScope.drawCrescentMoon(center: Offset, radius: Float, ink: Color, cutout: Color) {
    drawCircle(ink, radius, center)
    drawCircle(cutout, radius * 0.90f, Offset(center.x + radius * 0.54f, center.y - radius * 0.34f))
}

private fun DrawScope.drawMapPin(ink: Color, hole: Color) {
    val w = size.width
    val h = size.height
    val r = w * 0.48f
    val pin = Path().apply {
        moveTo(w / 2f, h)
        cubicTo(w * 0.14f, h * 0.68f, 0f, h * 0.54f, 0f, r)
        arcTo(Rect(0f, 0f, w, r * 2f), 180f, 180f, false)
        cubicTo(w, h * 0.54f, w * 0.86f, h * 0.68f, w / 2f, h)
        close()
    }
    drawPath(pin, ink)
    drawCircle(hole, r * 0.36f, Offset(w / 2f, r))
}

private fun DrawScope.drawLaptop(
    topLeft: Offset,
    width: Float,
    brand: Brand,
    litDots: Boolean,
    screenAlpha: Float,
) {
    val screenW = width * 0.84f
    val screenH = width * 0.54f
    val screenLeft = topLeft.x + (width - screenW) / 2f
    drawRoundRect(
        color = brand.tint,
        topLeft = Offset(screenLeft, topLeft.y),
        size = Size(screenW, screenH),
        cornerRadius = CornerRadius(width * 0.055f, width * 0.055f),
    )
    val inset = width * 0.035f
    drawRoundRect(
        color = brand.card,
        topLeft = Offset(screenLeft + inset, topLeft.y + inset),
        size = Size(screenW - inset * 2f, screenH - inset * 2f),
        cornerRadius = CornerRadius(width * 0.03f, width * 0.03f),
    )
    if (litDots) {
        val cols = 5
        val rows = 3
        val innerW = screenW - inset * 4f
        val innerH = screenH - inset * 4f
        val dotR = width * 0.018f
        for (r in 0 until rows) {
            for (c in 0 until cols) {
                val x = screenLeft + inset * 2f + ((c + 0.5f) / cols) * innerW
                val y = topLeft.y + inset * 2f + ((r + 0.5f) / rows) * innerH
                val alpha = screenAlpha * if ((r + c) % 2 == 0) 0.85f else 0.4f
                drawCircle(brand.ink.copy(alpha = alpha), dotR, Offset(x, y))
            }
        }
    }
    // Laptop base
    drawRoundRect(
        color = brand.tint,
        topLeft = Offset(topLeft.x, topLeft.y + screenH + width * 0.02f),
        size = Size(width, width * 0.055f),
        cornerRadius = CornerRadius(width * 0.025f, width * 0.025f),
    )
}
