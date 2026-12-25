package com.ericedouard.life.onboarding

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Switch
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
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
import com.ericedouard.life.settings.readReporting
import com.ericedouard.life.settings.setReporting
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** How a Day setup page exits: moving on to the next, or deferred until the finale. */
enum class DayLeave { Next, Later }

/** Centered layout shell shared by every moment in the Day setup walk. */
@Composable
fun DayPage(
    heading: String,
    lead: String = "",
    middle: (@Composable () -> Unit)? = null,
    foot: @Composable () -> Unit,
) {
    val brand = Brand.current
    Column(
        Modifier.fillMaxWidth().padding(vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        if (heading.isNotEmpty()) {
            BasicText(
                heading,
                Modifier.semantics { heading() },
                style = title(brand.ink).copy(textAlign = TextAlign.Center),
            )
        }
        if (lead.isNotEmpty()) {
            BasicText(
                lead,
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
            Spacer(Modifier.height(4.dp))
            middle()
        }
        Spacer(Modifier.height(8.dp))
        Column(
            Modifier.fillMaxWidth(),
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
 * The finale (`DayFinale.swift`): plays through the day once on the arc, shows what is on or off with "Set this up",
 * developer reporting switch, and "Open Life". Without the computer's answer it waits and never guesses.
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
) {
    if (!walk.canEnd) {
        NoAnswerFromComputer(onReread = onReread, onFinishLater = onFinishLater)
        return
    }
    val brand = Brand.current
    val pages = walk.dayPages
    val off = pages.filter { walk.standing(it) != SetupWalk.Standing.Lit }
    var selected by remember(pages) { mutableStateOf(off.firstOrNull() ?: pages.firstOrNull() ?: SetupPage.Awake) }
    var isPlaying by remember { mutableStateOf(false) }

    LaunchedEffect(pages) {
        if (pages.size <= 1) return@LaunchedEffect
        if (hasPlayed) {
            selected = off.firstOrNull() ?: pages.last()
            return@LaunchedEffect
        }
        onPlayed()
        isPlaying = true
        selected = pages.first()
        for (next in pages.drop(1)) {
            delay(1_100L)
            if (!isPlaying) return@LaunchedEffect
            selected = next
        }
        delay(1_100L)
        isPlaying = false
    }

    val isOn = walk.standing(selected) == SetupWalk.Standing.Lit
    DayPage(
        heading = selected.time,
        lead = if (isOn) selected.whenOn else selected.whenOff,
        middle = {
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
        },
        foot = {
            if (off.isEmpty()) {
                Pill("Open Life", primary = true, Modifier.fillMaxWidth(), onClick = onFinish)
            } else {
                val primaryLabel = if (!isPlaying && !isOn) "Set this up" else "See what’s off"
                Pill(primaryLabel, primary = true, Modifier.fillMaxWidth()) {
                    if (!isPlaying && !isOn) onSetUp(selected)
                    else off.firstOrNull()?.let {
                        isPlaying = false
                        selected = it
                    }
                }
                Pill("Open Life", primary = false, Modifier.fillMaxWidth(), onClick = onFinish)
            }
            ReportingLine(api)
        },
    )
}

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

/** Life's two developer reports as one switch, matching `SetupScreen`'s existing contract. */
@Composable
private fun ReportingLine(api: () -> LifeAPI?) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    var isOn by remember { mutableStateOf<Boolean?>(null) }
    var isSaving by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableStateOf(0) }

    LaunchedEffect(attempt) {
        problem = null
        try {
            isOn = api()?.readReporting()
        } catch (e: LifeError) {
            problem = e.reason
        }
    }

    val on = isOn
    val words = "Usage and errors go to Life’s developer. Never your words or recordings."
    Row(
        Modifier.fillMaxWidth().padding(top = 8.dp).then(
            if (on == null) Modifier else Modifier.toggleable(on, enabled = !isSaving, role = Role.Switch) { wanted ->
                isSaving = true
                problem = null
                scope.launch {
                    api()?.setReporting(wanted)?.let {
                        isOn = it.isOn
                        problem = it.problem
                    }
                    isSaving = false
                }
            },
        ),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.weight(1f).padding(vertical = 8.dp)) { BasicText(words, style = small(brand.muted)) }
        if (on != null) Switch(on, onCheckedChange = null, enabled = !isSaving)
    }
    problem?.let {
        BasicText(it, style = small(brand.flag))
        if (on == null) Pill("Try again", primary = false) { attempt++ }
    }
}
