package com.ericedouard.life.ui

import androidx.compose.animation.ContentTransform
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.SpringSpec
import androidx.compose.animation.core.TweenSpec
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.sin

/**
 * Centralized motion tokens and 120 FPS-safe primitives mirroring iOS `LifeUI/Motion.swift` and `SpringPressStyle.swift`.
 * Every animated modifier reads animated values in the draw/layer phase (`graphicsLayer` / `drawWithCache`) and respects
 * `isReducedMotion`.
 */
object Motion {
    const val STANDARD_DURATION_MS = 300
    private const val LEAVE_DURATION_MS = 200
    const val SHIMMER_DURATION_MS = 2_000
    const val ASK_SHIMMER_DURATION_MS = 3_000
    const val TYPING_CYCLE_MS = 1_200
    const val PRESSED_SCALE = 0.94f
    const val PRESSED_ALPHA = 0.86f

    private const val RISE_DAMPING = 0.88f
    private const val RISE_STIFFNESS = Spring.StiffnessMediumLow
    private const val REACT_DAMPING = 0.55f
    private const val REACT_STIFFNESS = Spring.StiffnessMedium
    private const val TOAST_DAMPING = 0.82f
    private const val TOAST_STIFFNESS = 320f
    private const val PILL_PRESS_DAMPING = 0.80f
    private const val PILL_PRESS_STIFFNESS = 600f

    /** State changes in place: selection, badges, subtle fades (`Motion.standard`). */
    val Standard: TweenSpec<Float> = tween(durationMillis = STANDARD_DURATION_MS)

    /** Something arriving: cards, selection bars (`Motion.rise`). */
    val Rise: SpringSpec<Float> = spring(dampingRatio = RISE_DAMPING, stiffness = RISE_STIFFNESS)

    /** A reaction landing on a bubble: quick, springy pop (`Motion.react`). */
    val React: SpringSpec<Float> = spring(dampingRatio = REACT_DAMPING, stiffness = REACT_STIFFNESS)

    /** A toast entering, leaving, or resizing (`Motion.toast`). */
    val Toast: SpringSpec<Float> = spring(dampingRatio = TOAST_DAMPING, stiffness = TOAST_STIFFNESS)

    /** Tactile pill compression under the thumb (`Motion.pillPress`). */
    val PillPress: SpringSpec<Float> = spring(dampingRatio = PILL_PRESS_DAMPING, stiffness = PILL_PRESS_STIFFNESS)

    fun <T> standardSpec(): TweenSpec<T> = tween(durationMillis = STANDARD_DURATION_MS)
    fun <T> riseSpec(): SpringSpec<T> = spring(dampingRatio = RISE_DAMPING, stiffness = RISE_STIFFNESS)
    fun <T> reactSpec(): SpringSpec<T> = spring(dampingRatio = REACT_DAMPING, stiffness = REACT_STIFFNESS)
    fun <T> toastSpec(): SpringSpec<T> = spring(dampingRatio = TOAST_DAMPING, stiffness = TOAST_STIFFNESS)
    fun <T> pillPressSpec(): SpringSpec<T> = spring(dampingRatio = PILL_PRESS_DAMPING, stiffness = PILL_PRESS_STIFFNESS)

    /** Returns an instant `snap()` spec under reduced motion; otherwise `spec`. */
    fun <T> finiteSpec(spec: FiniteAnimationSpec<T>, reducedMotion: Boolean): FiniteAnimationSpec<T> =
        if (reducedMotion) snap() else spec

    /** One state taking another's place where it stood: the old fades out first, then the new fades in, never both at once
     * (`Motion.replaces`), the room following. */
    fun replaces(reducedMotion: Boolean): ContentTransform = ContentTransform(
        targetContentEnter = fadeIn(tween(STANDARD_DURATION_MS, delayMillis = LEAVE_DURATION_MS)),
        initialContentExit = fadeOut(tween(LEAVE_DURATION_MS)),
        sizeTransform = SizeTransform(clip = false) { _, _ ->
            finiteSpec(tween(STANDARD_DURATION_MS + LEAVE_DURATION_MS), reducedMotion)
        },
    )

    /** Target scale for `springPress`: still (`1f`) under reduced motion. */
    fun pressScale(pressed: Boolean, reducedMotion: Boolean, pressedScale: Float = PRESSED_SCALE): Float =
        if (pressed && !reducedMotion) pressedScale else 1f

    /** Target alpha for `springPress`. */
    fun pressAlpha(pressed: Boolean, pressedAlpha: Float = PRESSED_ALPHA): Float =
        if (pressed) pressedAlpha else 1f

    /** Smooth staggered half-sine wave in `[0f, 1f]` for a typing indicator dot (`index` in `0..2`, `phase` in `0f..1f`). */
    fun typingDotWave(phase: Float, index: Int): Float {
        val shifted = ((phase - index * 0.2f) % 1f + 1f) % 1f
        return if (shifted < 0.5f) sin(shifted * 2f * PI.toFloat()).coerceAtLeast(0f) else 0f
    }

    /** Symmetric 5-bar profile matching iOS `HeyLifeMark.profile`. */
    val HEY_LIFE_PROFILE: FloatArray = floatArrayOf(0.5f, 0.8f, 1.0f, 0.8f, 0.5f)

    /** Height fraction in `(0f, 1f]` for one bar (`index` in `0..4`) of the Hey Life waveform mark. */
    fun heyLifeBarFraction(index: Int, phaseRadians: Float, reducedMotion: Boolean): Float {
        val profile = HEY_LIFE_PROFILE[index.coerceIn(0, HEY_LIFE_PROFILE.lastIndex)]
        val wave = if (reducedMotion) 1f else 0.55f + 0.45f * sin(phaseRadians + index * 0.95f)
        return (0.20f + 0.72f * 0.65f * wave * profile).coerceIn(0.15f, 1f)
    }
}

/** Takes its room and nothing else while `isOn`: not drawn, not tappable, not read out. */
internal fun Modifier.keepsRoomOnly(isOn: Boolean): Modifier = if (!isOn) this else clearAndSetSemantics {}.layout { measurable, constraints ->
    val placeable = measurable.measure(constraints)
    layout(placeable.width, placeable.height) {}
}

/** After `matchParentSize`: drawn over a button's words and into its sides, so the button keeps its size under his thumb. */
internal fun Modifier.overItsLabel(): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(Constraints(maxWidth = constraints.maxWidth + 24.dp.roundToPx()))
    layout(constraints.maxWidth, constraints.maxHeight) {
        placeable.place((constraints.maxWidth - placeable.width) / 2, (constraints.maxHeight - placeable.height) / 2)
    }
}

/** Words beside a mark, 8 dp after it, when all of them fit: else the mark alone says it, and they are only read out. */
internal fun Modifier.ifItFits(): Modifier = layout { measurable, constraints ->
    val gap = 8.dp.roundToPx()
    val wanted = measurable.maxIntrinsicWidth(constraints.maxHeight)
    val fits = wanted + gap <= constraints.maxWidth
    val placeable = measurable.measure(Constraints(maxWidth = wanted))
    layout(if (fits) placeable.width + gap else 0, if (fits) placeable.height else 0) { if (fits) placeable.place(gap, 0) }
}

/** Never shorter than it last stood while `isHeld`: what leaves inside it moves nothing under it. */
@Composable
fun Modifier.holdsHeight(isHeld: Boolean): Modifier {
    val resting = remember { intArrayOf(0) }
    return layout { measurable, constraints ->
        val placeable = measurable.measure(
            if (isHeld) constraints.copy(minHeight = constraints.constrainHeight(resting[0])) else constraints,
        )
        if (!isHeld) resting[0] = placeable.height
        layout(placeable.width, placeable.height) { placeable.place(0, 0) }
    }
}

/**
 * Tactile spring press feedback (scale `0.94f`, alpha `0.86f`) mirroring iOS `SpringPressStyle`.
 * Reads animated scale and alpha inside `graphicsLayer` for zero per-frame recompositions and respects `isReducedMotion`.
 */
@Composable
fun Modifier.springPress(
    interactionSource: MutableInteractionSource,
    enabled: Boolean = true,
    pressedScale: Float = Motion.PRESSED_SCALE,
): Modifier {
    val pressed by interactionSource.collectIsPressedAsState()
    val reducedMotion = isReducedMotion
    val active = pressed && enabled
    val scaleState = animateFloatAsState(
        targetValue = Motion.pressScale(active, reducedMotion, pressedScale),
        animationSpec = Motion.finiteSpec(Motion.PillPress, reducedMotion),
        label = "springPressScale",
    )
    val alphaState = animateFloatAsState(
        targetValue = Motion.pressAlpha(active),
        animationSpec = Motion.finiteSpec(Motion.PillPress, reducedMotion),
        label = "springPressAlpha",
    )
    return this.graphicsLayer {
        val s = scaleState.value
        scaleX = s
        scaleY = s
        alpha = alphaState.value
    }
}

/**
 * 120 FPS-safe horizontal shimmer sweep using `drawWithCache` + canvas translation (zero per-frame `Brush` allocation,
 * zero per-frame recompositions). Disabled under `isReducedMotion`.
 */
@Composable
fun Modifier.shimmer(durationMillis: Int = Motion.SHIMMER_DURATION_MS): Modifier {
    if (isReducedMotion) return this
    val brand = Brand.current
    val muted = brand.muted
    val ink = brand.ink
    val progress = rememberInfiniteTransition(label = "shimmer").animateFloat(
        initialValue = -0.3f,
        targetValue = 1.3f,
        animationSpec = infiniteRepeatable(tween(durationMillis, easing = LinearEasing), RepeatMode.Restart),
        label = "shimmerProgress",
    )
    return this
        .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
        .drawWithCache {
            val halfBand = (size.width * 0.25f).coerceAtLeast(1f)
            val brush = Brush.horizontalGradient(
                colors = listOf(muted, ink, muted),
                startX = -halfBand,
                endX = halfBand,
                tileMode = TileMode.Clamp,
            )
            onDrawWithContent {
                drawContent()
                val dx = progress.value * size.width.coerceAtLeast(1f)
                translate(left = dx) {
                    drawRect(
                        brush = brush,
                        topLeft = Offset(-dx, 0f),
                        size = size,
                        blendMode = BlendMode.SrcIn,
                    )
                }
            }
        }
}

/** Muted text with a bright sweep across it every `durationMillis` ms (still under `isReducedMotion`). */
@Composable
fun ShimmerText(
    text: String,
    modifier: Modifier = Modifier,
    style: TextStyle = body(Brand.current.muted),
    durationMillis: Int = Motion.SHIMMER_DURATION_MS,
) {
    BasicText(
        text = text,
        modifier = modifier.shimmer(durationMillis = durationMillis),
        style = style,
    )
}
