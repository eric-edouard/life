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
import androidx.compose.foundation.layout.heightIn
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
import androidx.compose.foundation.clickable
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.stateDescription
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
import com.ericedouard.life.settings.canInviteReporting
import com.ericedouard.life.settings.setReporting
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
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
    val pairing = api()?.pairingId
    var eligible by remember(pairing) { mutableStateOf(false) }
    var community by remember(pairing) { mutableStateOf(false) }
    LaunchedEffect(pairing, isAgain) {
        eligible = !isAgain && try { api()?.canInviteReporting() == true } catch (_: LifeError) { false }
    }
    val leaveDay = { if (eligible) community = true else onFinish() }
    if (community) {
        CommunityInvitation(api, pairing, onFinish)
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
                Pill(if (eligible) "Continue" else "Open Life", primary = true, Modifier.fillMaxWidth(), onClick = leaveDay)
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
                Pill(if (eligible) "Continue" else "Open Life", primary = false, Modifier.fillMaxWidth(), onClick = leaveDay)
            }
        }
    }
}

private fun <T> List<T>.dropFirst(): List<T> = if (size <= 1) emptyList() else subList(1, size)

@Composable
private fun CommunityInvitation(api: () -> LifeAPI?, pairing: String?, finish: () -> Unit) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    var usage by rememberSaveable(pairing) { mutableStateOf(false) }
    var errors by rememberSaveable(pairing) { mutableStateOf(false) }
    var expanded by rememberSaveable { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var failed by rememberSaveable(pairing) { mutableStateOf(false) }
    DayPage(
        heading = "Help make Life better for everyone",
        lead = "Life is open source. A problem you share can be fixed for everyone.",
        picture = { CommunityMark(usage, errors) },
        middle = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                SwitchRow("Share feature usage", "Which features you use, and how setup and sync go", usage, !saving, isInset = false) { usage = it }
                SwitchRow("Share error reports", "What kind of crash or error happened", errors, !saving, isInset = false) { errors = it }
                BasicText("Reports go to Life’s developer through PostHog EU, which sees your IP address. They never include your words, messages or recordings.", style = small(brand.muted))
                Row(
                    Modifier.fillMaxWidth().heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                        .semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" }
                        .clickable(role = Role.Button) { expanded = !expanded },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    BasicText("What’s in a report", style = small(brand.ai))
                    BasicText(if (expanded) "⌃" else "⌄", Modifier.clearAndSetSemantics {}, style = small(brand.ai))
                }
                if (expanded) {
                    BasicText("Feature usage, like “Asked a question”. Counts and time spent. How setup, pairing, voice training, sync and updates went. Network, permission and settings changes, and the pendant’s version. Once a day, the computer’s type, memory size and system, and whether a phone, pendant, backup, agents and voice are on.", style = small(brand.muted))
                    BasicText("Error reports, like “An update failed”. The kind of failure, any error number, which part of Life and how often. For AI, which provider and whether it was a limit, sign-in or update.", style = small(brand.muted))
                    BasicText("Both carry the app version, the system and a random ID, a different one for each switch.", style = small(brand.muted))
                    BasicText("Never names, accounts, searches, answers or error text.", style = small(brand.muted))
                }
                val timing = when {
                    failed -> "Check your saved choices in Settings → Privacy."
                    usage || errors -> "Reports start when you open Life."
                    else -> "No reports are sent."
                }
                BasicText("One choice for your phones and computer. $timing", style = small(brand.muted))
                if (!failed) BasicText("Change anytime in Settings → Privacy.", style = small(brand.muted))
                if (failed) BasicText("Your computer didn’t answer. Your choice may not be saved.", style = small(brand.flag))
            }
        },
    ) {
        if (saving) DayWait("Saving choices…") else Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Pill(if (failed) "Try again" else "Open Life", primary = true, Modifier.fillMaxWidth()) {
                if (!saving) {
                    saving = true
                    scope.launch {
                        failed = api()?.takeIf { it.pairingId == pairing }?.setReporting(usage, errors) != true
                        saving = false
                        if (!failed) finish()
                    }
                }
            }
            if (failed) Pill("Open Life", primary = false, Modifier.fillMaxWidth(), onClick = finish)
        }
    }
}

// The points inside Life’s letter on a staggered grid.
private val markRows = listOf(
    listOf(170, 204, 238, 272, 306),
    listOf(187, 221, 255),
    listOf(204, 238),
    listOf(187, 221, 255),
    listOf(170, 204, 238),
    listOf(187, 221),
    listOf(170, 204, 238),
    listOf(153, 187, 221),
    listOf(170, 204),
    listOf(153, 187, 221),
    listOf(136, 170, 204),
    listOf(153, 187, 221),
    listOf(136, 170, 204),
    listOf(119, 153, 187),
    listOf(136, 170, 204),
    listOf(119, 153, 187),
    listOf(102, 136, 170, 476),
    listOf(119, 153, 187, 459),
    listOf(102, 136, 170, 408, 442),
    listOf(85, 119, 153, 357, 391, 425, 459),
    listOf(34, 68, 102, 136, 170, 204, 238, 272, 306, 340, 374, 408, 442),
)

@Composable
private fun CommunityMark(usage: Boolean, errors: Boolean) {
    val brand = Brand.current
    val duration = if (isReducedMotion) 0 else 520
    val upper by animateFloatAsState(if (usage) 1f else 0f, tween(duration), label = "Usage")
    val lower by animateFloatAsState(if (errors) 1f else 0f, tween(duration), label = "Errors")
    Canvas(Modifier.size(98.dp, 125.dp)) {
        val scale = size.height / 625f
        markRows.forEachIndexed { row, xs ->
            val light = if (row < 13) upper else lower
            val delay = kotlin.math.abs(row - if (row < 13) 7 else 19) * 0.06f
            val lit = ((light - delay) / (1 - delay)).coerceIn(0f, 1f)
            for (x in xs) {
                val seed = (x * 7 + row * 11) % 31
                val color = lerp(brand.ink.copy(alpha = 0.45f + seed / 55f), brand.faces[seed % 7], lit)
                drawCircle(color, (4 + seed % 3) * (2.5f + lit * 0.3f) * scale, Offset(x * scale, (14 + row * 30) * scale))
            }
        }
    }
}
