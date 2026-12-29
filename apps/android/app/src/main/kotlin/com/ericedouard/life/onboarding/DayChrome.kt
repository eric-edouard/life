package com.ericedouard.life.onboarding

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.FastOutLinearInEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.setValue
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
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
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.readReporting
import com.ericedouard.life.settings.setReporting
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.headline
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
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
        lead = "A few quick choices on this phone.\nSkip anything for later.",
        picture = { DayIntroPicture() },
        foot = {
            Pill("Continue", primary = true, Modifier.fillMaxWidth(), onClick = onStart)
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
 * off, "Set this up" for the phone's own steps, then the optional community invitation. It can finish offline.
 * Computer moments are read-only status.
 */
@Composable
fun DayFinale(
    api: () -> LifeAPI?,
    walk: SetupWalk,
    hasPlayed: Boolean,
    isAgain: Boolean,
    onPlayed: () -> Unit,
    onRetry: () -> Unit,
    onSetUp: (SetupPage) -> Unit,
    onFinish: () -> Unit,
    pairedKind: PendantKind? = null,
) {
    val brand = Brand.current
    var community by rememberSaveable { mutableStateOf(false) }
    val leaveDay = { if (isAgain) onFinish() else community = true }
    if (community) {
        CommunityInvitation(api, onFinish)
        return
    }
    val reduceMotion = isReducedMotion
    val presence = LocalDayPresence.current
    val pages = walk.dayPages
    val off = pages.filter { it.isPhonePage && walk.standing(it) != SetupWalk.Standing.Lit }
    var selected by remember(pages) { mutableStateOf(off.firstOrNull() ?: pages.firstOrNull() ?: SetupPage.Health) }
    var isPlaying by remember { mutableStateOf(false) }

    LaunchedEffect(presence.isShown, pages) {
        if (!presence.isShown || pages.size <= 1) return@LaunchedEffect
        if (hasPlayed) {
            // The computer's moments can arrive mid-play and restart this: the buttons must come back.
            isPlaying = false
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

        // Footer actions.
        Column(
            Modifier.fillMaxWidth().dayPart(3),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (walk.hasPendantHere && walk.list == SetupWalk.StepList.Unread) {
                BasicText("Check your computer for voice setup.", style = small(brand.muted))
                Pill("Check again", primary = false, onClick = onRetry)
            }
            if (off.isEmpty()) {
                Pill(if (isAgain) "Open Life" else "Continue", primary = true, Modifier.fillMaxWidth(), onClick = leaveDay)
            } else {
                val isSettingUp = !isPlaying && selected.isPhonePage && !isOn
                val primaryLabel = if (isSettingUp) "Set this up" else "See what’s off"
                Box(Modifier.fillMaxWidth().graphicsLayer { alpha = if (isPlaying) 0f else 1f }) {
                    Pill(primaryLabel, primary = true, Modifier.fillMaxWidth()) {
                        if (isPlaying) return@Pill
                        if (isSettingUp) onSetUp(selected)
                        else off.firstOrNull()?.let { selected = it }
                    }
                }
                Pill(if (isAgain) "Open Life" else "Continue", primary = false, Modifier.fillMaxWidth(), onClick = leaveDay)
            }
        }
    }
}

private fun <T> List<T>.dropFirst(): List<T> = if (size <= 1) emptyList() else subList(1, size)

@Composable
private fun CommunityInvitation(api: () -> LifeAPI?, finish: () -> Unit) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val pairing = api()?.pairingId
    var choices by remember(pairing) { mutableStateOf<Map<String, Boolean>?>(null) }
    var edits by remember(pairing) { mutableStateOf(emptyMap<String, Boolean>()) }
    var attempt by remember { mutableStateOf(0) }
    var checking by remember { mutableStateOf(true) }
    var saving by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(pairing, attempt) {
        checking = true
        choices = try { api()?.readReporting() } catch (_: LifeError) { null }
        checking = false
    }
    DayPage(
        heading = "Help make Life better for everyone",
        lead = "Life is open source. If pairing keeps failing, your reports can show us which step needs a fix.",
        picture = { CommunitySun((choices.orEmpty() + edits).values.count { it }) },
        middle = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                val held = choices
                if (held != null) {
                    fun edit(key: String, on: Boolean) {
                        edits = if (held[key] == on) edits - key else edits + (key to on)
                    }
                    val current = held + edits
                    SwitchRow("Share usage", "Feature counts, timing, setup and sync", current.getValue("reporting.analytics"), !saving) {
                        edit("reporting.analytics", it)
                    }
                    SwitchRow("Share diagnostics", "Crash and error categories", current.getValue("reporting.diagnostics"), !saving) {
                        edit("reporting.diagnostics", it)
                    }
                    BasicText("Life’s developer gets reports through PostHog EU. They include platform, build and a random ID per switch. PostHog sees your IP address. No messages or recordings.", style = small(brand.muted))
                    if (true in held.values) BasicText("Earlier versions switched these on automatically.", style = small(brand.muted))
                    BasicText("Change anytime in Settings → Privacy.", style = small(brand.muted))
                } else if (checking) {
                    BasicText("Checking your choices…", style = small(brand.muted))
                } else {
                    BasicText("Can’t reach your computer. You can choose later in Settings → Privacy.", style = small(brand.muted))
                    Pill("Try again", primary = false) { attempt++ }
                }
                problem?.let { BasicText(it, style = small(brand.muted)) }
            }
        },
    ) {
        when {
            saving -> DayWait("Saving choices…")
            edits.isEmpty() -> Pill("Open Life", primary = true, Modifier.fillMaxWidth(), onClick = finish)
            else -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Pill("Save and open Life", primary = true, Modifier.fillMaxWidth()) {
                    if (!saving) {
                        saving = true
                        scope.launch {
                            val host = api()?.takeIf { it.pairingId == pairing }
                            problem = if (host == null) "Check your choices in Settings → Privacy." else host.setReporting(edits)
                            saving = false
                            if (problem == null) finish()
                        }
                    }
                }
                Pill(if (problem == null) "Skip changes" else "Open Life", primary = false, Modifier.fillMaxWidth(), onClick = finish)
            }
        }
    }
}

@Composable
private fun CommunitySun(count: Int) {
    val brand = Brand.current
    val lift by animateFloatAsState(count.toFloat(), tween(if (isReducedMotion) 0 else 300), label = "Sunrise")
    Canvas(Modifier.size(224.dp, 152.dp)) {
        val sun = center - Offset(0f, (29 + lift * 6).dp.toPx())
        val scale = 1 + lift * 0.1f
        repeat(12) { ray ->
            rotate(ray * 30f, sun) {
                drawLine(brand.ai, sun - Offset(0f, 27.dp.toPx() * scale), sun - Offset(0f, 35.dp.toPx() * scale), 3.dp.toPx(), StrokeCap.Round)
            }
        }
        drawCircle(brand.ai, 20.dp.toPx() * scale, sun)
        for (i in -2..2) {
            val color = when (kotlin.math.abs(i)) { 0 -> brand.ai; 1 -> brand.ink; else -> brand.ok }
            val head = center + Offset((i * 42).dp.toPx(), (32 - i * i * 7).dp.toPx())
            rotate(i * 8f, head) {
                drawCircle(color, 13.dp.toPx(), head)
                for (eye in listOf(-3, 3)) drawCircle(brand.card, 1.5.dp.toPx(), head + Offset(eye.dp.toPx(), 0f))
                val body = head + Offset(0f, 27.dp.toPx())
                drawLine(color, body - Offset(11.dp.toPx(), 0f), body + Offset(11.dp.toPx(), 0f), 20.dp.toPx(), StrokeCap.Round)
            }
        }
    }
}
