package com.ericedouard.life.settings.phone

import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.settings.ComputerSystem

import android.text.format.DateFormat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.RowButton
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isEditableInRow
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonPrimitive

private const val TITLE = "Remember the screen"
internal const val COMPUTER_SCREEN_STEP = "computer_screen"
/** Titles listed before "Show all": enough to recognise what goes, with the button still in view. */
private const val SHOWN = 6

/** Read again once a minute while in front: the day moves no faster than that. */
@Composable
private fun FollowsToday(model: ScreenTodayModel) = WhileInFront {
    while (true) {
        model.read()
        delay(60_000L)
    }
}

/** Remember the screen on Computer's page: its switch, what it read today, and the way to its page. `allow` asks his
 * computer for what it still needs, until it calls back. */
@Composable
internal fun RememberedScreenRow(
    view: SettingsView, settings: SettingsModel, model: ScreenTodayModel, system: ComputerSystem, open: () -> Unit,
    allow: @Composable (close: () -> Unit) -> Unit,
) {
    val setting = view.setting(SettingsMap.REMEMBERS_SCREEN) ?: return
    val shown = settings.shown(setting)
    FollowsToday(model)
    val screen = RememberedScreen.of(view, model.today?.count, system, settings::shown)
    var isAllowing by remember { mutableStateOf(false) }
    PlainRow(
        TITLE, if (isEditableInRow(setting, shown)) screen.line else "Unknown",
        Modifier.clickable(role = Role.Button, onClick = open), isFlagged = screen.needsHim,
        trailing = {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                if (screen.needsHim) RowButton(screen.fix, TITLE) { isAllowing = true }
                if (isEditableInRow(setting, shown)) {
                    Switch(
                        shown?.isOn == true, { settings.change(setting, JsonPrimitive(it)) },
                        Modifier.semantics { contentDescription = TITLE },
                        colors = SwitchDefaults.colors(uncheckedTrackColor = Brand.current.tint, uncheckedBorderColor = Color.Transparent),
                    )
                }
            }
        },
    )
    settings.refusal(setting.key)?.let { Said(it, isProblem = true) }
    if (isAllowing) allow { isAllowing = false }
}

/** One level down: today as marks on his day, a time to forget, and the apps he excludes (the iPhone's
 * `RememberedScreenPage`). */
@Composable
internal fun RememberedScreenContent(
    view: SettingsView, settings: SettingsModel, model: ScreenTodayModel, system: ComputerSystem, isOff: Boolean,
    isUpdatingComputer: Boolean = false,
    outOfReachReason: OutOfReachReason? = null,
    excludeOther: () -> Unit, allow: @Composable (words: String) -> Unit,
) {
    val screen = RememberedScreen.of(view, model.today?.count, system, settings::shown)
    FollowsToday(model)
    DisposableEffect(model) { onDispose { model.leave() } }

    view.setting(SettingsMap.REMEMBERS_SCREEN)?.let { setting ->
        val shown = settings.shown(setting)
        if (isEditableInRow(setting, shown)) {
            SwitchRow("Remember what I see", if (screen.isOn) screen.line else "Off. What’s already there stays.", isOn = shown?.isOn == true) {
                settings.change(setting, JsonPrimitive(it))
            }
        } else {
            PlainRow("Remember what I see", "Unknown")
        }
        settings.refusal(setting.key)?.let { Said(it, isProblem = true) }
        if (screen.needsHim || screen.isWaiting) {
            Said("Nothing new is remembered until then. What’s there stays.")
            if (screen.needsHim) allow(screen.fix)
        }
    }
    val today = model.today
    if (today == null) {
        if (model.isAway || isOff) {
            Said(
                when {
                    isUpdatingComputer -> "Your computer is updating. This page fills in by itself when it’s back."
                    outOfReachReason == OutOfReachReason.UnknownPhone ->
                        "Your computer doesn’t know this phone right now. This page fills in by itself once your computer knows it again."
                    else -> "Your computer isn’t answering. This page fills in by itself when it’s back."
                }
            )
        } else {
            Said("One moment")
        }
        return
    }
    DayStrip(today, model, isQuiet = !screen.isOn || screen.needsHim || screen.isWaiting)
    if (today.marks.isEmpty()) Said("Each window you use leaves a mark here.")
    if (today.marks.isNotEmpty() || model.forgetting == ScreenTodayModel.Forgetting.Done) Forget(model, isOff)
    Apps(today, model, isOff, excludeOther)
    SettingsHeading("Always skipped")
    Said(
        "Password managers and private windows." +
            if (system == ComputerSystem.Windows) "" else " Safari’s private windows can slip through: exclude Safari to be sure.",
    )
    Said("Words only, never pictures. They stay on your computer. Only your AI reads them, to answer you.")
}

/** His day so far: a mark for each window, those he would forget shrunk under a band. */
@Composable
private fun DayStrip(today: ScreenToday, model: ScreenTodayModel, isQuiet: Boolean) {
    val brand = Brand.current
    val context = LocalContext.current
    val strip = today.strip(model.time)
    val start = model.start.takeIf { model.forgetting != ScreenTodayModel.Forgetting.Done }
    val going by animateFloatAsState(if (start == null) 0f else 1f, if (isReducedMotion) snap() else tween(300), label = "going")
    val clock = DateFormat.getTimeFormat(context)
    val spoken =
        if (today.marks.isEmpty()) "Nothing read yet today"
        else "${ScreenToday.windows(today.marks.size)} today, from ${clock.format(Date.from(strip.start))} to now"
    Column(Modifier.inset.padding(vertical = 12.dp).clearAndSetSemantics { contentDescription = spoken }, Arrangement.spacedBy(4.dp)) {
        Canvas(Modifier.fillMaxWidth().height(74.dp)) {
            val (width, full) = 6.dp.toPx() to 56.dp.toPx()
            val room = size.width - width
            drawRoundRect(brand.tint, Offset(0f, (size.height - 4.dp.toPx()) / 2), Size(size.width, 4.dp.toPx()), CornerRadius(2.dp.toPx()))
            if (start != null) {
                val from = strip.place(start) * room
                drawRoundRect(
                    brand.tint.copy(alpha = brand.tint.alpha * going), Offset(from, 0f),
                    Size(maxOf(width, size.width - from), size.height), CornerRadius(Brand.control.toPx()),
                )
            }
            // Windows closer than one mark's room share it, shrunk only when all of them go.
            today.marks.groupBy { (strip.place(it.time) * PLACES).toInt() }.forEach { (place, marks) ->
                val gone = if (start != null && marks.all { it.time >= start }) going else 0f
                val height = full * (1 - 0.4f * gone)
                val strength = (if (isQuiet) 0.3f else 1f).let { it + (0.35f - it) * gone }
                drawRoundRect(
                    brand.ink.copy(alpha = strength), Offset(place / PLACES * room, (size.height - height) / 2),
                    Size(width, height), CornerRadius(width / 2),
                )
            }
        }
        val hours = strip.hours(ZoneId.systemDefault())
        val pattern = DateTimeFormatter.ofPattern(if (DateFormat.is24HourFormat(context)) "HH" else "h a").withZone(ZoneId.systemDefault())
        Layout({
            hours.forEach { BasicText(pattern.format(it), style = small(brand.muted)) }
            BasicText("Now", style = small(brand.muted))
        }) { measurables, constraints ->
            val words = measurables.map { it.measure(Constraints()) }
            layout(constraints.maxWidth, words.maxOf { it.height }) {
                words.dropLast(1).forEachIndexed { index, word ->
                    word.place((strip.place(hours[index]) * constraints.maxWidth - word.width / 2f).toInt(), 0)
                }
                words.last().place(constraints.maxWidth - words.last().width, 0)
            }
        }
    }
}

/** One mark's room on the narrowest page. */
private const val PLACES = 56f

@Composable
private fun Forget(model: ScreenTodayModel, isOff: Boolean) {
    val brand = Brand.current
    val isRunning = model.forgetting == ScreenTodayModel.Forgetting.Running
    SettingsHeading("Forget recent screen")
    Row(
        Modifier.inset.padding(vertical = 8.dp).fillMaxWidth().clip(RoundedCornerShape(50)).background(brand.tint).padding(4.dp).height(IntrinsicSize.Min).selectableGroup(),
    ) {
        ScreenToday.Span.entries.forEach { span ->
            val isPicked = model.span == span
            Box(
                Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(50)).background(if (isPicked) brand.ink else Color.Transparent)
                    .selectable(isPicked, enabled = !isRunning, role = Role.RadioButton) { model.choose(span) }
                    .heightIn(min = MIN_TOUCH_TARGET_DP.dp).padding(horizontal = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                BasicText(
                    span.words,
                    style = small(if (isPicked) brand.page else brand.ink).copy(fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center),
                )
            }
        }
    }
    val span = model.span ?: return
    val going = model.chosen
    var showsAll by remember(span) { mutableStateOf(false) }
    if (model.forgetting == ScreenTodayModel.Forgetting.Done) {
        BasicText("Forgotten", Modifier.inset.padding(vertical = 12.dp).fillMaxWidth(), style = heading(brand.ok).copy(textAlign = TextAlign.Center))
        return
    }
    if (going.isEmpty()) return Said(span.nothingWords)
    val clock = DateFormat.getTimeFormat(LocalContext.current)
    going.take(if (showsAll) going.size else SHOWN).forEach { Going(it, clock.format(Date.from(it.time))) }
    if (!showsAll && going.size > SHOWN) Pill("Show all ${going.size}", primary = false, Modifier.inset.padding(vertical = 4.dp)) { showsAll = true }
    if (model.forgetting == ScreenTodayModel.Forgetting.Unsure) {
        Said("Your computer didn’t answer, so Life can’t tell if they’re gone. Trying again is safe.", isProblem = true)
    }
    Pill(
        when (model.forgetting) {
            ScreenTodayModel.Forgetting.Running -> "Forgetting…"
            ScreenTodayModel.Forgetting.Unsure -> "Try again"
            else -> "Forget ${ScreenToday.windows(going.size)}"
        },
        primary = !isRunning, Modifier.inset.padding(vertical = 8.dp).fillMaxWidth().alpha(if (isOff) 0.45f else 1f),
    ) { if (!isRunning && !isOff) model.forget() }
    BasicText("You can’t undo this.", Modifier.inset.fillMaxWidth(), style = small(brand.muted).copy(textAlign = TextAlign.Center))
}

/** A window that would go: its app, its title and when. */
@Composable
private fun Going(mark: ScreenToday.Mark, time: String) {
    val brand = Brand.current
    Row(
        Modifier.inset.fillMaxWidth().padding(vertical = 4.dp).semantics(mergeDescendants = true) {},
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        AppLetter(mark.appName, 24)
        BasicText(
            mark.title.ifEmpty { mark.appName }, Modifier.weight(1f), style = small(brand.ink),
            maxLines = if (isLargeText) 3 else 1, overflow = TextOverflow.Ellipsis,
        )
        BasicText(time, style = small(brand.muted))
    }
}

@Composable
private fun Apps(today: ScreenToday, model: ScreenTodayModel, isOff: Boolean, excludeOther: () -> Unit) {
    val isOn = model.saving == null && !isOff
    SettingsHeading("Apps Life reads")
    val tiles: List<@Composable (Modifier) -> Unit> =
        today.apps.map<ScreenToday.App, @Composable (Modifier) -> Unit> { one ->
            { modifier ->
                AppTile(one.name, "Excluded".takeIf { one.isExcluded }, if (one.isExcluded) "Read again" else "Exclude", isOn, modifier, { model.toggle(one) }) {
                    AppLetter(one.name, 48, Modifier.alpha(if (one.isExcluded || model.saving == one.app) 0.35f else 1f))
                }
            }
        } + { modifier ->
            AppTile("Other app", null, "Exclude", isOn, modifier, excludeOther) { AppLetter("+", 48) }
        }
    Column(Modifier.inset.padding(vertical = 8.dp), Arrangement.spacedBy(12.dp)) {
        val columns = if (isLargeText) 2 else 4
        tiles.chunked(columns).forEach { row ->
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp)) {
                row.forEach { it(Modifier.weight(1f)) }
                repeat(columns - row.size) { Box(Modifier.weight(1f)) }
            }
        }
    }
    model.problem?.let { Said(it, isProblem = true) }
    Said("Tap an app to exclude it.")
}

@Composable
private fun AppTile(
    name: String, state: String?, does: String, isOn: Boolean, modifier: Modifier, act: () -> Unit, picture: @Composable () -> Unit,
) {
    val brand = Brand.current
    Column(
        modifier.clip(RoundedCornerShape(Brand.control)).clickable(enabled = isOn, onClickLabel = does, role = Role.Button, onClick = act).padding(vertical = 4.dp),
        Arrangement.spacedBy(4.dp), Alignment.CenterHorizontally,
    ) {
        picture()
        BasicText(name, style = small(if (state == null) brand.ink else brand.muted), maxLines = if (isLargeText) 2 else 1, overflow = TextOverflow.Ellipsis)
        state?.let { BasicText(it, style = small(brand.muted)) }
    }
}

/** An app of his computer by its first letter: the phone has none of its icons. Its tile grows with the text. */
@Composable
private fun AppLetter(name: String, size: Int, modifier: Modifier = Modifier) {
    val brand = Brand.current
    val side = with(LocalDensity.current) { size.sp.toDp() }
    Box(
        modifier.size(side).background(brand.tint, RoundedCornerShape(side * 0.27f)).clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) { BasicText(name.take(1).uppercase(), style = if (size < 40) small(brand.ink) else heading(brand.ink)) }
}
