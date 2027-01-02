package com.ericedouard.life.onboarding

import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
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
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.ui.NetworkMark
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.phone.ComputerState
import com.ericedouard.life.settings.phone.KeptAudio
import com.ericedouard.life.settings.phone.KeptVoices
import com.ericedouard.life.settings.phone.LaptopPicture
import com.ericedouard.life.settings.phone.RecordingPrivacyExample
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.springPress
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import kotlinx.coroutines.delay

/** Connection state rendered by [LinkPicture]. */
enum class LinkPictureState { Going, Together, Apart }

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
