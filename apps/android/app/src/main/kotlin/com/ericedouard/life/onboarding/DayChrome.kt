package com.ericedouard.life.onboarding

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.FastOutLinearInEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.settings.readReporting
import com.ericedouard.life.settings.setReporting
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.headline
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.springPress
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** How a Day setup page exits: moving on to the next, or deferred until the finale. */
enum class DayLeave { Next, Later }

/**
 * Centered layout shell shared by every moment in the Day setup walk (`DayPage.swift`).
 * Staggers `dayPart(0)` picture, `dayPart(1)` title, `dayPart(2)` lead, `dayPart(3)` middle, and `dayPart(4)` footBar.
 */
@Composable
fun DayPage(
    heading: String,
    lead: String = "",
    isDim: Boolean = false,
    picture: (@Composable () -> Unit)? = null,
    middle: (@Composable () -> Unit)? = null,
    foot: @Composable () -> Unit,
) {
    val brand = Brand.current
    Column(
        Modifier.fillMaxWidth().padding(vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        if (picture != null) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .dayPart(0)
                    .graphicsLayer { alpha = if (isDim) 0.4f else 1f },
                contentAlignment = Alignment.Center,
            ) {
                picture()
            }
        }
        if (heading.isNotEmpty()) {
            BasicText(
                heading,
                Modifier
                    .dayPart(1)
                    .semantics { heading() },
                style = headline(brand.ink).copy(textAlign = TextAlign.Center),
            )
        }
        if (lead.isNotEmpty()) {
            BasicText(
                lead,
                Modifier.dayPart(2),
                style = TextStyle(
                    fontFamily = Brand.sans,
                    fontSize = 17.sp,
                    lineHeight = 24.sp,
                    color = brand.muted,
                    textAlign = TextAlign.Center,
                ),
            )
        }
        if (middle != null) {
            Column(
                Modifier.fillMaxWidth().dayPart(3),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Spacer(Modifier.height(2.dp))
                middle()
            }
        }
        Spacer(Modifier.height(6.dp))
        Column(
            Modifier.fillMaxWidth().dayPart(4),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            foot()
        }
    }
}

/** Intro shown after pairing before the first moment of the day (`DayIntro` in `PairPage.swift`). */
@Composable
fun DayIntro(onStart: () -> Unit) {
    DayPage(
        heading = "Let’s switch on your day",
        lead = "Hour by hour, from the night on.\nStop anytime. Life keeps your place.",
        picture = { DayIntroPicture() },
        foot = {
            Pill("Start with the night", primary = true, Modifier.fillMaxWidth(), onClick = onStart)
        },
    )
}

/** Quiet indeterminate status while the page waits on the computer or a lookup. */
@Composable
fun DayWait(words: String) {
    val brand = Brand.current
    Row(
        Modifier.padding(vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CircularProgressIndicator(Modifier.size(18.dp), color = brand.muted, strokeWidth = 2.dp)
        BasicText(words, style = small(brand.muted))
    }
}

/**
 * The finale (`DayFinale.swift`): plays through the day once on the arc, shows each moment's picture and what is on or
 * off with "Set this up", brand-styled developer reporting toggle, and "Open Life". Without the computer's answer it
 * waits and never guesses.
 */
@Composable
fun DayFinale(
    api: () -> LifeAPI?,
    walk: SetupWalk,
    hasPlayed: Boolean,
    onPlayed: () -> Unit,
    onSetUp: (SetupPage) -> Unit,
    onFinish: () -> Unit,
    onFinishLater: () -> Unit,
    onReread: suspend () -> Unit,
    pairedKind: PendantKind? = null,
) {
    if (!walk.canEnd) {
        NoAnswerFromComputer(onReread = onReread, onFinishLater = onFinishLater)
        return
    }
    val brand = Brand.current
    val reduceMotion = isReducedMotion
    val presence = LocalDayPresence.current
    val pages = walk.dayPages
    val off = pages.filter { walk.standing(it) != SetupWalk.Standing.Lit }
    var selected by remember(pages) { mutableStateOf(off.firstOrNull() ?: pages.firstOrNull() ?: SetupPage.Awake) }
    var isPlaying by remember { mutableStateOf(false) }

    LaunchedEffect(pages, presence.isShown) {
        if (!presence.isShown || pages.size <= 1) return@LaunchedEffect
        if (hasPlayed) {
            selected = off.firstOrNull() ?: pages.last()
            return@LaunchedEffect
        }
        onPlayed()
        if (reduceMotion) {
            selected = off.firstOrNull() ?: pages.first()
            return@LaunchedEffect
        }
        isPlaying = true
        selected = pages.first()
        for (next in pages.dropFirst()) {
            delay(1_100L)
            if (!isPlaying) return@LaunchedEffect
            selected = next
        }
        delay(1_100L)
        isPlaying = false
    }

    val isOn = walk.standing(selected) == SetupWalk.Standing.Lit
    Column(
        Modifier.fillMaxWidth().padding(vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        // Moment picture (`Motion.nextPicture`: outgoing exits before incoming enters, never overlapping).
        AnimatedContent(
            targetState = selected,
            modifier = Modifier.fillMaxWidth().dayPart(0),
            transitionSpec = {
                if (reduceMotion) {
                    fadeIn(tween(Motion.STANDARD_DURATION_MS)) togetherWith fadeOut(tween(Motion.STANDARD_DURATION_MS))
                } else {
                    fadeIn(tween(360, delayMillis = 180, easing = FastOutSlowInEasing)) togetherWith
                        fadeOut(tween(200, easing = FastOutLinearInEasing))
                }
            },
            label = "dayFinalePicture",
        ) { shown ->
            val shownOn = walk.standing(shown) == SetupWalk.Standing.Lit
            Box(
                Modifier
                    .fillMaxWidth()
                    .graphicsLayer { alpha = if (shownOn) 1f else 0.42f },
                contentAlignment = Alignment.Center,
            ) {
                DayMomentPicture(page = shown, isOn = shownOn, walk = walk, pairedKind = pairedKind)
            }
        }

        // Animated numeric time + moment description.
        Column(
            Modifier.fillMaxWidth().dayPart(1),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            AnimatedContent(
                targetState = selected.time,
                transitionSpec = {
                    if (reduceMotion) {
                        fadeIn(tween(Motion.STANDARD_DURATION_MS)) togetherWith fadeOut(tween(Motion.STANDARD_DURATION_MS))
                    } else {
                        (slideInVertically(tween(260)) { it / 3 } + fadeIn(tween(260))) togetherWith
                            (slideOutVertically(tween(180)) { -it / 3 } + fadeOut(tween(180)))
                    }
                },
                label = "dayFinaleTime",
            ) { timeText ->
                BasicText(
                    timeText,
                    Modifier.semantics { heading() },
                    style = TextStyle(
                        fontFamily = Brand.mono,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 26.sp,
                        color = brand.ink,
                        textAlign = TextAlign.Center,
                    ),
                )
            }
            AnimatedContent(
                targetState = selected to isOn,
                transitionSpec = {
                    fadeIn(tween(260, delayMillis = 80)) togetherWith fadeOut(tween(160))
                },
                label = "dayFinaleCopy",
            ) { (shown, shownOn) ->
                BasicText(
                    if (shownOn) shown.whenOn else shown.whenOff,
                    style = TextStyle(
                        fontFamily = Brand.sans,
                        fontSize = 17.sp,
                        lineHeight = 24.sp,
                        color = brand.muted,
                        textAlign = TextAlign.Center,
                    ),
                )
            }
        }

        // Interactive day arc scrubber.
        Column(
            Modifier.fillMaxWidth().dayPart(2),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            DayScrubber(
                pages = pages,
                selected = selected,
                isOn = { walk.standing(it) == SetupWalk.Standing.Lit },
                onSelect = {
                    isPlaying = false
                    selected = it
                },
            )
            BasicText(
                selected.label,
                style = small(if (isOn) brand.ok else brand.muted),
            )
        }

        // Footer actions & brand-styled reporting line.
        Column(
            Modifier.fillMaxWidth().dayPart(3),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (off.isEmpty()) {
                Pill("Open Life", primary = true, Modifier.fillMaxWidth(), onClick = onFinish)
            } else {
                val primaryLabel = if (!isPlaying && !isOn) "Set this up" else "See what’s off"
                Box(Modifier.fillMaxWidth().graphicsLayer { alpha = if (isPlaying) 0f else 1f }) {
                    Pill(primaryLabel, primary = true, Modifier.fillMaxWidth()) {
                        if (isPlaying) return@Pill
                        if (!isOn) onSetUp(selected)
                        else off.firstOrNull()?.let {
                            isPlaying = false
                            selected = it
                        }
                    }
                }
                Pill("Open Life", primary = false, Modifier.fillMaxWidth(), onClick = onFinish)
            }
            Box(Modifier.fillMaxWidth().graphicsLayer { alpha = if (isPlaying) 0f else 1f }) {
                ReportingLine(api, enabled = !isPlaying)
            }
        }
    }
}

private fun <T> List<T>.dropFirst(): List<T> = if (size <= 1) emptyList() else subList(1, size)

@Composable
private fun NoAnswerFromComputer(onReread: suspend () -> Unit, onFinishLater: () -> Unit) {
    val scope = rememberCoroutineScope()
    var isTrying by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        while (true) {
            delay(4_000L)
            onReread()
        }
    }

    DayPage(
        heading = "No answer from your computer",
        lead = "It may be asleep or offline.\nWake it, and Life picks up where you were.",
        picture = { LinkPicture(if (isTrying) LinkPictureState.Going else LinkPictureState.Apart) },
        foot = {
            Pill(if (isTrying) "Trying…" else "Try again", primary = true, Modifier.fillMaxWidth()) {
                if (isTrying) return@Pill
                isTrying = true
                scope.launch {
                    onReread()
                    isTrying = false
                }
            }
            Pill("Open Life, finish later", primary = false, Modifier.fillMaxWidth(), onClick = onFinishLater)
        },
    )
}

/**
 * Developer reporting toggle styled with Life's brand tokens (quiet chip, matching `DayFinale.swift:95-103`),
 * replacing unstyled Material `Switch`.
 */
@Composable
private fun ReportingLine(api: () -> LifeAPI?, enabled: Boolean = true) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    // Default to `true` immediately while the live setting loads (matches iOS `DayFinale.swift`).
    var isOn by remember { mutableStateOf<Boolean?>(true) }
    var hasLoaded by remember { mutableStateOf(false) }
    var isSaving by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableStateOf(0) }

    LaunchedEffect(attempt) {
        problem = null
        try {
            api()?.readReporting()?.let {
                isOn = it
                hasLoaded = true
            }
        } catch (e: LifeError) {
            problem = e.reason
        }
    }

    val on = isOn
    val words = if (on != false) {
        "Usage and errors go to Life’s developer."
    } else {
        "Nothing goes to Life’s developer."
    }
    Column(
        Modifier.fillMaxWidth().padding(top = 6.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            BasicText(
                words,
                Modifier.weight(1f, fill = false),
                style = small(brand.muted).copy(textAlign = TextAlign.Center),
            )
            if (on != null) {
                val interaction = remember { MutableInteractionSource() }
                Box(
                    Modifier
                        .springPress(interaction, enabled = enabled && !isSaving)
                        .clip(RoundedCornerShape(50))
                        .background(brand.tint)
                        .clickable(
                            interactionSource = interaction,
                            indication = LocalIndication.current,
                            enabled = enabled && !isSaving,
                            role = Role.Button,
                        ) {
                            val wanted = !on
                            isSaving = true
                            problem = null
                            scope.launch {
                                api()?.setReporting(wanted)?.let {
                                    isOn = it.isOn
                                    problem = it.problem
                                }
                                isSaving = false
                            }
                        }
                        .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    BasicText(
                        if (on) "Turn off" else "Turn on",
                        style = TextStyle(
                            fontFamily = Brand.sans,
                            fontWeight = FontWeight.Medium,
                            fontSize = 13.sp,
                            color = brand.ink,
                        ),
                    )
                }
            }
        }
        problem?.let {
            BasicText(it, style = small(brand.flag))
            if (!hasLoaded) Pill("Try again", primary = false) { attempt++ }
        }
    }
}
