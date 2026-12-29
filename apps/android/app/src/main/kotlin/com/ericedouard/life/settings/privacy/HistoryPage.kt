package com.ericedouard.life.settings.privacy

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.settings.ChoiceSelector
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.dayOfMillis
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.millisOfDay
import com.ericedouard.life.settings.networks.HistoryEstimate
import com.ericedouard.life.settings.networks.estimateHistory
import com.ericedouard.life.settings.phone.isLifeReached
import com.ericedouard.life.settings.text
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import kotlin.math.roundToInt
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

private data class HistoryPreset(val months: Int, val label: String, val words: String)

private val PRESETS = listOf(
    HistoryPreset(3, "3 months", "3 months back"),
    HistoryPreset(12, "1 year", "1 year back"),
    HistoryPreset(60, "5 years", "5 years back"),
)

internal fun historyRangeWords(months: Int): String {
    PRESETS.firstOrNull { it.months == months }?.let { return it.words }
    return if (months >= 12) {
        val years = months / 12
        if (years == 1) "1 year back" else "$years years back"
    } else {
        if (months == 1) "1 month back" else "$months months back"
    }
}

private fun monthsForBarShare(share: Float): Int =
    (share.coerceIn(0f, 1f) * 60f).roundToInt().coerceIn(1, 60)

/** History range picker with drag bar, presets, custom date, and live time/cost estimate (`ui-proposals.html` screen 3, Gap 124). */
internal data object HistoryPage : SettingsPlace {
    private sealed interface EstState {
        data object Idle : EstState
        data object Loading : EstState
        data class Loaded(val value: HistoryEstimate) : EstState
        data object Failed : EstState
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    override fun Content(app: App) {
        val model = app.store.settingsModel
        val scope = rememberCoroutineScope()
        val setting = model.view?.setting("backfillFrom")
        val storedDate = setting?.value?.text?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
        val today = LocalDate.now()
        var pickedMonths by remember { mutableStateOf<Int?>(null) }
        var draggedMonths by remember { mutableStateOf<Int?>(null) }
        var customDate by remember { mutableStateOf<LocalDate?>(null) }
        var isCustomDateOpen by remember { mutableStateOf(false) }
        var estState by remember { mutableStateOf<EstState>(EstState.Idle) }
        var generation by remember { mutableIntStateOf(0) }
        var isSaving by remember { mutableStateOf(false) }
        var startedLabel by remember { mutableStateOf<String?>(null) }
        var failure by remember { mutableStateOf<String?>(null) }
        val isOffline = app.isLifeReached == false

        val selectedDate = customDate ?: pickedMonths?.let { today.minusMonths(it.toLong()) } ?: storedDate
        val isGoingOlder = selectedDate != null && (storedDate == null || selectedDate.isBefore(storedDate))

        fun fetchEstimate(target: LocalDate) {
            generation += 1
            val gen = generation
            estState = EstState.Loading
            val iso = target.format(DateTimeFormatter.ISO_LOCAL_DATE)
            scope.launch {
                try {
                    val api = app.store.api() ?: throw IllegalStateException("Not connected")
                    val est = api.estimateHistory(iso)
                    if (gen == generation) estState = EstState.Loaded(est)
                } catch (_: Throwable) {
                    if (gen == generation) estState = EstState.Failed
                }
            }
        }

        fun pickMonths(months: Int) {
            customDate = null
            pickedMonths = months
            val target = today.minusMonths(months.toLong())
            if (storedDate == null || target.isBefore(storedDate)) {
                fetchEstimate(target)
            } else {
                estState = EstState.Idle
            }
        }

        fun pickDate(target: LocalDate) {
            val clamped = if (target.isAfter(today)) today else target
            pickedMonths = null
            customDate = clamped
            if (storedDate == null || clamped.isBefore(storedDate)) {
                fetchEstimate(clamped)
            } else {
                estState = EstState.Idle
            }
        }

        fun save(target: LocalDate?) {
            isSaving = true
            failure = null
            val payload = if (target == null) JsonNull else JsonPrimitive(target.format(DateTimeFormatter.ISO_LOCAL_DATE))
            scope.launch {
                val res = model.save("backfillFrom", payload, confirmed = true)
                isSaving = false
                when (res) {
                    is SettingSave.Refused -> failure = res.why
                    is SettingSave.Unknown -> failure = res.why
                    SettingSave.Passed -> failure = "Try again."
                    SettingSave.Saved -> {
                        if (target == null) {
                            pickedMonths = null
                            customDate = null
                            estState = EstState.Idle
                        } else {
                            startedLabel = pickedMonths?.let { historyRangeWords(it).removeSuffix(" back") }
                                ?: target.format(DateTimeFormatter.ISO_LOCAL_DATE)
                        }
                    }
                }
            }
        }

        PageFrame(app, "History") { padding ->
            SettingsColumn(padding) {
                if (startedLabel != null) {
                    Column(
                        Modifier.fillMaxWidth().inset.padding(vertical = 12.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        BasicText(
                            "Reading $startedLabel",
                            Modifier.semantics { heading() },
                            style = title(Brand.current.ink).copy(textAlign = TextAlign.Center),
                        )
                        BasicText(
                            "Life carries on by itself. New memories show up as it goes.",
                            style = body(Brand.current.muted).copy(textAlign = TextAlign.Center),
                        )
                        Pill("Done", primary = true, Modifier.fillMaxWidth()) { app.pages.back() }
                    }
                    return@SettingsColumn
                }

                val shownMonths = draggedMonths
                    ?: pickedMonths
                    ?: selectedDate?.let { ChronoUnit.MONTHS.between(it, today).toInt().coerceAtLeast(1) }
                val headline = shownMonths?.let(::historyRangeWords) ?: "The last 7 days"
                BasicText(
                    headline,
                    Modifier.fillMaxWidth().inset.padding(vertical = 8.dp).semantics { heading() },
                    style = title(Brand.current.ink).copy(textAlign = TextAlign.Center),
                )
                val share = when (shownMonths) {
                    null -> 0.08f
                    else -> (shownMonths.toFloat() / 60f).coerceIn(0.08f, 1f)
                }
                Box(
                    Modifier.fillMaxWidth().inset.height(44.dp)
                        .clip(RoundedCornerShape(99.dp))
                        .background(Brand.current.card)
                        .pointerInput(isOffline, isSaving) {
                            if (isOffline || isSaving) return@pointerInput
                            detectTapGestures { offset ->
                                val width = size.width.toFloat().coerceAtLeast(1f)
                                pickMonths(monthsForBarShare(1f - offset.x / width))
                            }
                        }
                        .pointerInput(isOffline, isSaving) {
                            if (isOffline || isSaving) return@pointerInput
                            detectHorizontalDragGestures(
                                onHorizontalDrag = { change, _ ->
                                    val width = size.width.toFloat().coerceAtLeast(1f)
                                    draggedMonths = monthsForBarShare(1f - change.position.x / width)
                                },
                                onDragEnd = {
                                    draggedMonths?.let(::pickMonths)
                                    draggedMonths = null
                                },
                                onDragCancel = { draggedMonths = null },
                            )
                        },
                    contentAlignment = Alignment.CenterEnd,
                ) {
                    Box(
                        Modifier.fillMaxWidth(share).height(44.dp)
                            .background(Brand.current.ai),
                    )
                }
                Row(
                    Modifier.fillMaxWidth().inset.padding(top = 6.dp, bottom = 12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    BasicText("Older", style = small(Brand.current.muted))
                    BasicText("Today", style = small(Brand.current.muted))
                }

                ChoiceSelector(
                    label = "How far back",
                    choices = PRESETS.map { it.months to it.label },
                    selection = pickedMonths,
                    isEnabled = !isOffline && !isSaving,
                ) { pickMonths(it) }

                if (isGoingOlder && selectedDate != null) {
                    when (val current = estState) {
                        EstState.Idle, EstState.Loading -> {
                            Box(Modifier.fillMaxWidth().padding(vertical = 24.dp), contentAlignment = Alignment.Center) {
                                CircularProgressIndicator(Modifier.size(28.dp), color = Brand.current.muted, strokeWidth = 3.dp)
                            }
                            Pill("Start reading", primary = true, Modifier.fillMaxWidth().inset.alpha(0.35f)) {}
                        }
                        EstState.Failed -> {
                            SoloCard("Life couldn’t work out the time and cost.")
                            Pill("Try again", primary = true, Modifier.fillMaxWidth().inset.padding(top = 8.dp).alpha(if (isOffline) 0.45f else 1f)) {
                                if (!isOffline) fetchEstimate(selectedDate)
                            }
                        }
                        is EstState.Loaded -> {
                            val est = current.value
                            if (est.tokens == 0L && est.countingSources.isEmpty()) {
                                SoloCard("Nothing older found in your sources.")
                                Pill("Done", primary = true, Modifier.fillMaxWidth().inset.padding(top = 8.dp)) {
                                    app.pages.back()
                                }
                            } else {
                                if (est.tokens > 0L) {
                                    val (durTop, durFig) = est.durationDisplay()
                                    val (costTop, costFig, costNote) = est.costDisplay()
                                    Row(
                                        Modifier.fillMaxWidth().inset.padding(vertical = 8.dp),
                                        horizontalArrangement = Arrangement.spacedBy(9.dp),
                                    ) {
                                        EstimateCard(durTop, durFig, "On its own", Modifier.weight(1f))
                                        EstimateCard(costTop, costFig, costNote, Modifier.weight(1f))
                                    }
                                }
                                if (est.countingSources.isNotEmpty()) {
                                    val verb = if (est.countingSources.size == 1) "is" else "are"
                                    Said("${est.countingSources.joinToString(", ")} $verb still being counted, so it can take longer.")
                                }
                                val canStart = !isOffline && !isSaving
                                Pill(
                                    if (isSaving) "Starting…" else "Start reading",
                                    primary = true,
                                    Modifier.fillMaxWidth().inset.padding(top = 8.dp).alpha(if (canStart) 1f else 0.45f),
                                ) { if (canStart) save(selectedDate) }
                            }
                        }
                    }
                } else if (selectedDate != null && storedDate != null && selectedDate.isAfter(storedDate)) {
                    val canSave = !isOffline && !isSaving
                    Said("Life skips older things it hasn’t read yet. What it already knows stays.")
                    Pill(
                        if (isSaving) "Saving…" else "Start from here",
                        primary = true,
                        Modifier.fillMaxWidth().inset.padding(top = 8.dp).alpha(if (canSave) 1f else 0.45f),
                    ) { if (canSave) save(selectedDate) }
                } else {
                    Said("How far back Life reads messages, mail and notes. Pick a range to see time and cost.")
                }

                val canEdit = !isOffline && !isSaving
                Pill(
                    if (isCustomDateOpen) "Hide date picker" else "Any date",
                    primary = false,
                    Modifier.fillMaxWidth().inset.padding(top = 8.dp).alpha(if (canEdit) 1f else 0.45f),
                ) { if (canEdit) isCustomDateOpen = !isCustomDateOpen }

                if (isCustomDateOpen) {
                    val pickerState = rememberDatePickerState(
                        initialSelectedDateMillis = millisOfDay(selectedDate?.format(DateTimeFormatter.ISO_LOCAL_DATE)),
                    )
                    LaunchedEffect(pickerState.selectedDateMillis) {
                        val millis = pickerState.selectedDateMillis ?: return@LaunchedEffect
                        val picked = runCatching { LocalDate.parse(dayOfMillis(millis)) }.getOrNull() ?: return@LaunchedEffect
                        if (picked != selectedDate) pickDate(picked)
                    }
                    DatePicker(
                        state = pickerState,
                        title = null,
                        colors = DatePickerDefaults.colors(containerColor = Color.Transparent),
                    )
                }

                if (storedDate != null) {
                    Pill("Use default (The last 7 days)", primary = false, Modifier.fillMaxWidth().inset.padding(top = 8.dp).alpha(if (canEdit) 1f else 0.45f)) {
                        if (canEdit) save(null)
                    }
                }
                failure?.let { Said(it, isProblem = true) }
            }
        }
    }
}

@Composable
private fun EstimateCard(top: String, figure: String, bottom: String, modifier: Modifier) {
    Column(
        modifier.clip(RoundedCornerShape(18.dp)).background(Brand.current.card).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        BasicText(top, style = small(Brand.current.muted))
        BasicText(figure, style = title(Brand.current.ink))
        BasicText(bottom, style = small(Brand.current.muted))
    }
}

@Composable
private fun SoloCard(text: String) {
    Box(
        Modifier.fillMaxWidth().inset.padding(vertical = 8.dp)
            .clip(RoundedCornerShape(18.dp))
            .background(Brand.current.card)
            .padding(14.dp),
    ) {
        BasicText(text, style = body(Brand.current.ink))
    }
}
