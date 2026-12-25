package com.ericedouard.life.settings.phone

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.OnComputer
import com.ericedouard.life.settings.PhonePage
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.privacy.listed
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.signin.PhoneBiometry

private val TILE_DRAWN_KEYS = listOf(SettingsMap.UNLOCK_FROM_PHONE, SettingsMap.SCREEN_ON_PHONE, "voice.listensToCalls", "openAtLogin")
private val STEP_WAVES = listOf(5f, 11f, 18f, 9f, 22f, 14f, 7f, 16f, 24f, 10f, 18f, 8f, 13f, 5f)
private const val MAX_STEP_DOTS = 18

/** Summary of Computer setup steps for its tile (the iPhone's `ComputerSetup`). */
data class ComputerSetupSummary(val summary: String, val hasStopped: Boolean, val marks: List<Mark>) {
    enum class Mark(val isLeft: Boolean) {
        Stopped(true), Waiting(true), Left(true), Done(false),
    }

    companion object {
        fun of(view: SettingsView?): ComputerSetupSummary {
            val steps = view?.macSteps.orEmpty()
            if (steps.isEmpty()) return ComputerSetupSummary("Unknown", hasStopped = false, emptyList())
            val marks = steps.map {
                when (it.status) {
                    MacStep.Status.Broken -> Mark.Stopped
                    MacStep.Status.Waiting -> Mark.Waiting
                    MacStep.Status.Needed, MacStep.Status.Unknown -> Mark.Left
                    MacStep.Status.Done -> Mark.Done
                }
            }
            val stopped = steps.count { it.status == MacStep.Status.Broken }
            val left = steps.count { it.status != MacStep.Status.Done }
            val summary = when {
                stopped == 1 -> "1 step stopped working"
                stopped > 1 -> "$stopped steps stopped working"
                steps.any { it.status == MacStep.Status.Unknown } -> "Partly unknown"
                left == 0 -> "Done"
                left == 1 -> "1 step left"
                else -> "$left steps left"
            }
            return ComputerSetupSummary(summary, hasStopped = stopped > 0, marks = marks)
        }
    }
}

private enum class TilePicture { LinkUp, LinkDown, Steps, Unlock, Screen, Calls, Login, Developer }

/** Connection and setup as one page of live tiles (the iPhone's `ConnectionAndSetupPage`). */
@Composable
internal fun ConnectionAndSetupPage(app: App) {
    SettingsFrame(app, SettingsArea.Computer.placeTitle, ask = SettingsAsk.of(SettingsArea.Computer)) { view ->
        val model = app.store.settingsModel
        val isReached = app.isLifeReached
        val isLinked = isReached == true
        val setup = ComputerSetupSummary.of(view)
        val isDeveloperShown = app.store.settings.isDeveloperShown
        val unlockBiometry = PhoneBiometry.current(LocalContext.current)
        val unlockState = app.store.unlockStore.state(view)

        val tiles = buildList<@Composable () -> Unit> {
            add {
                PlaceTile(
                    title = "Connection",
                    words = app.connectionWord ?: "Unknown",
                    isFlagged = isReached == false,
                    picture = if (isLinked) TilePicture.LinkUp else TilePicture.LinkDown,
                    marks = emptyList(),
                ) { app.openSettings(SettingsOpening(listOf(SettingsPath.Phone(PhonePage.Connection)))) }
            }
            add {
                PlaceTile(
                    title = "Computer setup",
                    words = setup.summary,
                    isFlagged = setup.hasStopped,
                    picture = TilePicture.Steps,
                    marks = setup.marks,
                ) { app.openSettings(SettingsOpening(listOf(SettingsPath.ComputerSetup))) }
            }
            view.setting(SettingsMap.UNLOCK_FROM_PHONE)?.let { setting ->
                add {
                    PlaceTile(
                        title = setting.label,
                        words = unlockState.summary(unlockBiometry),
                        isFlagged = app.store.unlockStore.memory.isLeftTyped,
                        picture = TilePicture.Unlock,
                        marks = emptyList(),
                    ) { app.openSettings(SettingsMap.openingOf(setting)) }
                }
            }
            view.setting(SettingsMap.SCREEN_ON_PHONE)?.let { setting ->
                add {
                    PlaceTile(
                        title = setting.label,
                        words = setting.notYet ?: setting.now(model.shown(setting)) ?: "Unknown",
                        isFlagged = false,
                        picture = TilePicture.Screen,
                        marks = emptyList(),
                    ) { app.openSettings(SettingsMap.openingOf(setting)) }
                }
            }
            view.setting("voice.listensToCalls")?.let { setting ->
                add {
                    PlaceTile(
                        title = setting.label,
                        words = setting.now(model.shown(setting)) ?: "Unknown",
                        isFlagged = false,
                        picture = TilePicture.Calls,
                        marks = emptyList(),
                    ) { app.openSettings(SettingsMap.openingOf(setting)) }
                }
            }
            view.setting("openAtLogin")?.let { setting ->
                add {
                    PlaceTile(
                        title = setting.label,
                        words = setting.now(model.shown(setting)) ?: "Unknown",
                        isFlagged = false,
                        picture = TilePicture.Login,
                        marks = emptyList(),
                    ) { app.openSettings(SettingsMap.openingOf(setting)) }
                }
            }
            if (isDeveloperShown) {
                add {
                    PlaceTile(
                        title = "Developer",
                        words = "Building and testing",
                        isFlagged = false,
                        picture = TilePicture.Developer,
                        marks = emptyList(),
                    ) { app.openSettings(SettingsOpening(listOf(SettingsPath.Developer))) }
                }
            }
        }

        Column(Modifier.inset.padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            tiles.chunked(2).forEach { pair ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Box(Modifier.weight(1f)) { pair[0]() }
                    if (pair.size > 1) Box(Modifier.weight(1f)) { pair[1]() }
                    else Box(Modifier.weight(1f))
                }
            }
        }

        val waiting = TILE_DRAWN_KEYS.mapNotNull(view::setting).filter {
            it in view.listed && it.notYet == null && model.shown(it)?.isOn == true && view.missingStep(it, model.shown(it)) != null
        }
        val firstStep = waiting.firstOrNull()?.let { view.missingStep(it, model.shown(it)) }
        if (firstStep != null) {
            val names = waiting.map { it.label }.let {
                if (it.size == 1) it[0] else "${it.dropLast(1).joinToString(", ")} and ${it.last()}"
            }
            val does = if (waiting.size == 1) "does" else "do"
            Said("Setup not finished. Until then $names $does nothing.", isProblem = true)
            OnComputer(app, firstStep.id, "Set up on your computer", isPrimary = true)
        }

        SettingsMap.newSections(view).forEach { SettingsRow(app, SettingsPath.Section(it.id), it.title) }
        val changed = SettingsMap.changed(SettingsArea.Computer, view).size
        SettingsRow(
            app, SettingsPath.Defaults(SettingsArea.Computer), "Defaults",
            when (changed) {
                0 -> "Nothing changed"
                1 -> "1 setting changed"
                else -> "$changed settings changed"
            },
        )
        view.unreadLine?.let { Said(it, isProblem = true) }
    }
}

@Composable
private fun PlaceTile(
    title: String,
    words: String,
    isFlagged: Boolean,
    picture: TilePicture,
    marks: List<ComputerSetupSummary.Mark>,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    Column(
        Modifier.fillMaxWidth().heightIn(min = 148.dp)
            .clip(RoundedCornerShape(Brand.block)).background(brand.card)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) {}
            .padding(14.dp),
        verticalArrangement = Arrangement.SpaceBetween,
    ) {
        ComputerPlaceCanvas(picture, marks)
        Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            BasicText(title, style = heading(brand.ink))
            BasicText(words, style = small(if (isFlagged) brand.flag else brand.muted))
        }
    }
}

@Composable
private fun ComputerPlaceCanvas(picture: TilePicture, marks: List<ComputerSetupSummary.Mark>) {
    val brand = Brand.current
    Box(Modifier.fillMaxWidth().aspectRatio(140f / 80f), contentAlignment = Alignment.Center) {
        Canvas(Modifier.matchParentSize()) {
            val unit = size.width / 140f
            fun block(x: Float, y: Float, w: Float, h: Float, r: Float, color: Color) =
                drawRoundRect(color, Offset(x * unit, y * unit), Size(w * unit, h * unit), CornerRadius(r * unit))
            fun laptop(x: Float, y: Float, w: Float, h: Float) {
                val frame = brand.ink.copy(alpha = 0.22f)
                block(x + w * 0.09f, y, w * 0.82f, h * 0.85f, h * 0.09f, frame)
                block(x + w * 0.13f, y + h * 0.06f, w * 0.74f, h * 0.73f, h * 0.05f, brand.page)
                block(x, y + h * 0.88f, w, h * 0.12f, h * 0.06f, brand.tint)
            }
            when (picture) {
                TilePicture.LinkUp, TilePicture.LinkDown -> {
                    val isUp = picture == TilePicture.LinkUp
                    block(4f, 10f, 32f, 60f, 8f, brand.ink.copy(alpha = 0.22f))
                    block(7f, 13f, 26f, 54f, 6f, brand.page)
                    val color = if (isUp) brand.ink else brand.flag
                    if (isUp) drawLine(color, Offset(42f * unit, 40f * unit), Offset(68f * unit, 40f * unit), 4f * unit, StrokeCap.Round)
                    else {
                        drawLine(color, Offset(42f * unit, 40f * unit), Offset(50f * unit, 40f * unit), 4f * unit, StrokeCap.Round)
                        drawLine(color, Offset(60f * unit, 40f * unit), Offset(68f * unit, 40f * unit), 4f * unit, StrokeCap.Round)
                    }
                    laptop(72f, 18f, 68f, 45f)
                }
                TilePicture.Steps -> {
                    val ordered = (marks.filter { it.isLeft } + marks.filter { !it.isLeft }).take(MAX_STEP_DOTS)
                    ordered.forEachIndexed { index, mark ->
                        val cx = (12f + (index % 6) * 23f) * unit
                        val cy = (14f + (index / 6) * 26f) * unit
                        val radius = (if (mark.isLeft) 9f else 5f) * unit
                        val color = when {
                            !mark.isLeft -> brand.tint
                            mark == ComputerSetupSummary.Mark.Stopped -> brand.flag
                            else -> brand.ink
                        }
                        drawCircle(color, radius, Offset(cx, cy))
                    }
                }
                TilePicture.Unlock -> {
                    laptop(20f, 6f, 100f, 66f)
                    block(58f, 29f, 24f, 18f, 4f, brand.ink)
                    drawArc(
                        brand.ink, startAngle = 180f, sweepAngle = 180f, useCenter = false,
                        topLeft = Offset(64f * unit, 18f * unit), size = Size(12f * unit, 12f * unit),
                        style = Stroke(width = 3.5f * unit, cap = StrokeCap.Round),
                    )
                }
                TilePicture.Screen -> {
                    block(20f, 8f, 100f, 62f, 13f, brand.ink.copy(alpha = 0.22f))
                    block(24f, 12f, 92f, 54f, 9f, brand.page)
                    block(32f, 19f, 42f, 28f, 4f, brand.tint)
                    block(56f, 28f, 50f, 30f, 4f, brand.ink.copy(alpha = 0.14f))
                    drawPointer(unit, brand.ink)
                }
                TilePicture.Calls -> {
                    STEP_WAVES.forEachIndexed { index, wave ->
                        val left = 8f + index * 9f
                        val mine = wave * 0.7f
                        val theirs = STEP_WAVES[(index * 5) % STEP_WAVES.size] * 0.7f
                        block(left, 22f - mine, 5f, mine * 2f, 2.5f, brand.ink)
                        block(left, 58f - theirs, 5f, theirs * 2f, 2.5f, brand.ai)
                    }
                }
                TilePicture.Login -> laptop(20f, 6f, 100f, 66f)
                TilePicture.Developer -> {
                    drawLine(brand.ink, Offset(46f * unit, 20f * unit), Offset(24f * unit, 40f * unit), 5f * unit, StrokeCap.Round)
                    drawLine(brand.ink, Offset(24f * unit, 40f * unit), Offset(46f * unit, 60f * unit), 5f * unit, StrokeCap.Round)
                    drawLine(brand.ink, Offset(94f * unit, 20f * unit), Offset(116f * unit, 40f * unit), 5f * unit, StrokeCap.Round)
                    drawLine(brand.ink, Offset(116f * unit, 40f * unit), Offset(94f * unit, 60f * unit), 5f * unit, StrokeCap.Round)
                    drawLine(brand.ink, Offset(78f * unit, 14f * unit), Offset(62f * unit, 66f * unit), 5f * unit, StrokeCap.Round)
                }
            }
        }
        if (picture == TilePicture.Login) {
            Icon(painterResource(R.drawable.ic_mark), contentDescription = null, tint = brand.ink, modifier = Modifier.padding(bottom = 10.dp).size(22.dp))
        }
    }
}

private fun DrawScope.drawPointer(unit: Float, color: Color) {
    val path = Path().apply {
        moveTo(84f * unit, 42f * unit)
        lineTo(84f * unit, 62f * unit)
        lineTo(89f * unit, 57f * unit)
        lineTo(93f * unit, 65f * unit)
        lineTo(97f * unit, 63f * unit)
        lineTo(93f * unit, 56f * unit)
        lineTo(100f * unit, 56f * unit)
        close()
    }
    drawPath(path, color)
}
