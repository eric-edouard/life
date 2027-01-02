package com.ericedouard.life.settings.phone

import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.settings.SettingsPlace
import android.content.res.Configuration
import android.graphics.BitmapFactory
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewModelScope
import kotlin.math.roundToInt
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connection.ConnectionRows
import com.ericedouard.life.connection.checkConnection
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.sleepHost
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.screen.ComputerScreen
import com.ericedouard.life.screen.ComputerScreenPage
import com.ericedouard.life.screen.readComputerStill
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.thread.AskedFrom
import com.ericedouard.life.thread.Jump
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import com.ericedouard.life.unlock.ComputerUnlockControls
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.AreaRows
import com.ericedouard.life.settings.AskForChange
import com.ericedouard.life.settings.privacy.AssistantAddress
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.Landing
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.OnComputer
import com.ericedouard.life.settings.PairPage
import com.ericedouard.life.settings.RemindAgain
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingLine
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsAlert
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPathPage
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.SkipSetupStep
import com.ericedouard.life.settings.StepRow
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.privacy.choose
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.with
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import com.ericedouard.life.dictation.SpeechSetup

/** Whether Life answers this phone; null until it was asked. */
internal val App.isLifeReached: Boolean?
    get() = when {
        thread.outOfReachSince != null || store.settingsModel.problem != null -> false
        store.settingsModel.view != null -> true
        else -> null
    }

internal val App.connectionWord: String? get() = connectionWord(isLifeReached)

private fun connectionWord(isReached: Boolean?) = when (isReached) { true -> "Connected"; false -> "Not connected"; null -> null }

/** His computer as every screen says it now. */
internal val App.computerState: ComputerState get() = ComputerState.of(store.settingsModel.view, isLifeReached, sleptComputer.isAsleep)

/**
 * Whether his computer sleeps since his Sleep now: until its settings are read again, so what is said next is how it woke. It
 * still answers while it goes to sleep, and those answers don't count. `answers` is another number after each read.
 */
class SleptComputer(private val scope: CoroutineScope, private val goingMillis: Long = 10_000, private val answers: () -> Int) {
    private var sleptAt by mutableStateOf<Int?>(null)
    private var isGoing by mutableStateOf(false)
    private var going: Job? = null

    val isAsleep: Boolean get() = sleptAt != null && (isGoing || sleptAt == answers())

    fun slept() {
        forget()
        sleptAt = answers()
        isGoing = true
        going = scope.launch {
            delay(goingMillis)
            sleptAt = answers()
            isGoing = false
        }
    }

    fun forget() {
        going?.cancel()
        sleptAt = null
        isGoing = false
    }
}

/** What the phone knows of his computer now, never guessed. */
data class ComputerState(
    val power: Power = Power.Unknown,
    /** Null where Life can't tell: Windows, or nothing read yet. */
    val isLocked: Boolean? = null,
    val battery: Int? = null,
) {
    enum class Power { Awake, Asleep, Unknown }

    /** Null when Life didn't say. */
    val words: String?
        get() = when (power) {
            Power.Asleep -> "Asleep"
            Power.Unknown -> null
            Power.Awake -> "Awake" + when (isLocked) { true -> " and locked"; false -> " and unlocked"; null -> "" } +
                (battery?.let { ", $it% battery" } ?: "")
        }

    /** Its line under its name: how it is, or else whether it answers. */
    fun line(isReached: Boolean?): String? = words ?: when (isReached) {
        false -> "Not connected"
        true -> "State unknown"
        null -> null
    }

    companion object {
        fun of(view: SettingsView?, isReached: Boolean?, isAsleep: Boolean): ComputerState =
            if (isAsleep) ComputerState(Power.Asleep)
            else if (view == null || isReached != true) ComputerState()
            else ComputerState(Power.Awake, view.hostScreen?.isLocked ?: view.hostUnlock?.isLocked, view.hostPower?.battery)
    }
}

/** His computer: how it is, live JPEG still thumbnail, unlocking and putting it to sleep, then its settings. */
@Composable
internal fun ComputerArea(app: App) {
    val state = app.computerState
    val lifecycleOwner = LocalLifecycleOwner.current
    val pairingStatus by app.store.pairing.status.collectAsStateWithLifecycle()
    val pairingId = remember(pairingStatus) { app.store.api()?.pairingId }
    var still by remember(pairingId) { mutableStateOf<ImageBitmap?>(null) }

    // Rotating sideways on an unlocked computer opens full-screen Mac control immediately (#5576).
    val isLandscape = LocalConfiguration.current.orientation == Configuration.ORIENTATION_LANDSCAPE
    var previousLandscape by remember { mutableStateOf(isLandscape) }
    LaunchedEffect(isLandscape) {
        val rotatedSideways = isLandscape && !previousLandscape
        previousLandscape = isLandscape
        val isTop = app.pages.top.page == SettingsPathPage(SettingsPath.Area(SettingsArea.Computer))
        val isScreenOn = app.store.settingsModel.view?.setting(SettingsMap.SCREEN_ON_PHONE)?.value?.isOn == true
        if (rotatedSideways && isTop && state.power == ComputerState.Power.Awake && state.isLocked == false && isScreenOn) {
            app.pages.open(ComputerScreenPage())
        }
    }

    val viewNow = app.store.settingsModel.view
    val isScreenOn = viewNow?.setting(SettingsMap.SCREEN_ON_PHONE)?.value?.isOn == true
    val givesStills = viewNow?.let { it.hostScreen?.givesStills ?: (it.hostUnlock != null) } == true
    val canShowStill = state.power == ComputerState.Power.Awake &&
        state.isLocked != true &&
        app.isLifeReached == true &&
        isScreenOn &&
        givesStills
    LaunchedEffect(canShowStill, pairingId, lifecycleOwner) {
        if (!canShowStill || pairingId == null) {
            still = null
            return@LaunchedEffect
        }
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            val api = app.store.api()?.takeIf { it.pairingId == pairingId } ?: return@repeatOnLifecycle
            watchComputerStills(
                readStill = { api.readComputerStill() },
                decode = { bytes ->
                    withContext(Dispatchers.IO) {
                        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
                    }
                },
                onStill = { next ->
                    if (app.store.api()?.pairingId == pairingId) still = next
                },
                onStateChanged = { app.refreshSettings() },
            )
        }
    }

    DisposableEffect(app) {
        onDispose { app.store.unlockStore.dismiss() }
    }
    val encrypting = app.isLifeReached == false && viewNow?.storageEncryption?.state == "encrypting" &&
        viewNow.readAt?.isAfter(java.time.Instant.now().minusSeconds(3600)) == true
    SettingsFrame(app, SettingsArea.Computer.title, if (encrypting) "Encrypting. Life comes back by itself." else state.line(app.isLifeReached), SettingsAsk.of(SettingsArea.Computer)) { view ->
        LaptopPicture(
            state = state,
            still = still.takeIf { canShowStill },
            hostComputer = view.hostComputer,
            onOpenScreen = if (state.power == ComputerState.Power.Awake) {
                { app.pages.open(ComputerScreenPage()) }
            } else null,
        )
        ComputerUnlockControls(app, state)
        when (state.power) {
            ComputerState.Power.Awake -> {
                Pill("See my computer", primary = true, Modifier.inset.padding(vertical = 4.dp)) {
                    app.pages.open(ComputerScreenPage())
                }
                SleepNow(app)
                ComputerLoadRow(app)
            }
            ComputerState.Power.Asleep -> Said("Wake it at the computer.")
            ComputerState.Power.Unknown -> if (app.isLifeReached == false) {
                Said(
                    if (app.thread.outOfReachReason == OutOfReachReason.UnknownPhone) OutOfReachReason.UnknownPhone.shortLine
                    else "This phone can’t reach your computer."
                )
            }
        }
        view.speechModels?.let {
            SpeechModelsRow(it, isEnabled = app.isLifeReached != false) { app.pages.open(SpeechModelsPage) }
        }
        AreaRows(app, view, SettingsArea.Computer)
    }
}

/**
 * Polls `GET /computer-screen/still` every 5 s while the Computer page is in front, retrying after 15 s on transient
 * failures and stopping when the host reports Off or Unsupported (mirrors iOS `ComputerStills.watch`).
 */
internal suspend fun <T> watchComputerStills(
    readStill: suspend () -> ComputerScreen.Still,
    decode: suspend (ByteArray) -> T?,
    onStill: (T?) -> Unit,
    pollMillis: Long = STILL_POLL_MILLIS,
    retryMillis: Long = STILL_RETRY_MILLIS,
    wait: suspend (Long) -> Unit = { delay(it) },
    onStateChanged: () -> Unit = {},
) {
    try {
        while (true) {
            val waitMillis = try {
                when (val answer = readStill()) {
                    is ComputerScreen.Still.Picture -> {
                        onStill(decode(answer.bytes))
                        pollMillis
                    }
                    is ComputerScreen.Still.Nothing -> when (answer.why) {
                        ComputerScreen.Ending.Off -> {
                            onStill(null)
                            onStateChanged()
                            return
                        }
                        ComputerScreen.Ending.Unsupported -> {
                            onStill(null)
                            return
                        }
                        ComputerScreen.Ending.Locked, ComputerScreen.Ending.Permission -> {
                            onStill(null)
                            onStateChanged()
                            retryMillis
                        }
                        ComputerScreen.Ending.Failed -> retryMillis
                        else -> {
                            onStill(null)
                            retryMillis
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: LifeError) {
                retryMillis
            }
            wait(waitMillis)
        }
    } finally {
        onStill(null)
    }
}

internal const val STILL_POLL_MILLIS = 5_000L
internal const val STILL_RETRY_MILLIS = 15_000L

/**
 * Compact CPU / Memory / Disk row (`ComputerLoadParts.swift`, `#5409`).
 * Orange/red memory and disk offer Ask Life actions that open in the Life thread; nothing runs cleanup directly.
 */
@Composable
private fun ComputerLoadRow(app: App) {
    val brand = Brand.current
    var load by remember { mutableStateOf<ComputerLoad?>(null) }
    WhileInFront {
        while (true) {
            load = try {
                app.store.api()?.readComputerLoad()
            } catch (_: LifeError) {
                null
            } ?: load
            delay(60_000L)
        }
    }
    val current = load ?: return
    val renderCard: @Composable (ComputerLoad.Kind, Modifier) -> Unit = { kind, cardModifier ->
        val part = current[kind]
        val alarm = part?.level == ComputerLoad.Level.Orange || part?.level == ComputerLoad.Level.Red
        val tone = if (alarm) brand.flag else brand.muted
        val actions = kind.askActions(part)
        var menuOpen by remember(kind) { mutableStateOf(false) }
        Column(
            cardModifier.background(brand.card, RoundedCornerShape(Brand.block)).padding(12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            BasicText(
                part?.let { "${it.percent}%" } ?: " ",
                style = heading(if (alarm) brand.flag else brand.ink),
                modifier = Modifier.semantics { contentDescription = kind.spoken(part) },
            )
            BasicText(kind.label, style = small(brand.ink))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                BasicText(kind.words(part), style = small(tone))
                if (actions.isNotEmpty()) {
                    Box {
                        IconButton(onClick = { menuOpen = true }) {
                            Icon(
                                painterResource(R.drawable.ic_sparkle),
                                contentDescription = "Ask Life about ${kind.label.lowercase()}",
                                tint = tone,
                            )
                        }
                        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                            actions.forEach { action ->
                                DropdownMenuItem(
                                    text = { Text(action.title) },
                                    onClick = {
                                        menuOpen = false
                                        if (app.thread.ask(action.prompt, AskedFrom(open = "settings/computer", tab = "settings")) != null) {
                                            app.thread.go(Jump.Target.Bottom)
                                            app.pages.closeAll(Tab.Life)
                                        }
                                    },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
    if (isLargeText) {
        Column(Modifier.inset.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            ComputerLoad.Kind.entries.forEach { kind -> renderCard(kind, Modifier.fillMaxWidth()) }
        }
    } else {
        Row(
            Modifier.inset.fillMaxWidth().padding(vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.Top,
        ) {
            ComputerLoad.Kind.entries.forEach { kind -> renderCard(kind, Modifier.weight(1f)) }
        }
    }
}

/** Asked once more before it goes: only someone at the computer can wake it. */
@Composable
private fun SleepNow(app: App) {
    var isAsking by rememberSaveable { mutableStateOf(false) }
    var isSending by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    Pill(if (isSending) "Going to sleep…" else "Sleep now", primary = false, Modifier.inset.padding(vertical = 4.dp)) { if (!isSending) isAsking = true }
    failure?.let { Said(it, isProblem = true) }
    if (!isAsking) return
    AreYouSure("Put your computer to sleep?", "Life is paused until someone wakes it at the computer.", "Sleep", isDestructive = false) { isYes ->
        isAsking = false
        val api = app.store.api()
        if (!isYes || api == null) return@AreYouSure
        isSending = true
        failure = null
        app.viewModelScope.launch {
            try {
                api.sleepHost()
                app.sleptComputer.slept()
            } catch (e: LifeError) {
                failure = e.reason
            } finally {
                isSending = false
            }
        }
    }
}

/** The computer: faithful laptop, Mac mini + screen, or headless Mac mini, with open/shut lid, pause bars, lock, or live still. */
@Composable
internal fun LaptopPicture(
    state: ComputerState,
    still: ImageBitmap? = null,
    hostComputer: SettingsView.HostComputer? = null,
    showMark: Boolean = true,
    isPaused: Boolean = false,
    onOpenScreen: (() -> Unit)? = null,
) {
    val brand = Brand.current
    val mark = painterResource(R.drawable.ic_mark)
    val isMini = hostComputer?.shape == "mini"
    val isHeadless = isMini && hostComputer?.hasScreen == false
    val clickable = if (onOpenScreen != null) {
        Modifier
            .clickable(role = Role.Button, onClick = onOpenScreen)
            .semantics { contentDescription = "See my computer" }
    } else Modifier

    Box(Modifier.fillMaxWidth().padding(vertical = 12.dp), Alignment.Center) {
        Box(
            Modifier
                .widthIn(max = 240.dp)
                .fillMaxWidth()
                .aspectRatio(200f / 132f)
                .then(clickable),
            contentAlignment = Alignment.TopCenter,
        ) {
            Canvas(Modifier.fillMaxSize()) {
                val unit = size.width / 200f
                fun bar(x: Float, y: Float, width: Float, height: Float, radius: Float, color: Color) =
                    drawRoundRect(color, Offset(x * unit, y * unit), Size(width * unit, height * unit), CornerRadius(radius * unit))
                val isAwake = state.power == ComputerState.Power.Awake
                val isAsleep = state.power == ComputerState.Power.Asleep
                val frameColor = brand.ink.copy(alpha = if (isAsleep) 0.14f else 0.22f).compositeOver(brand.page)

                if (isHeadless) {
                    // Headless Mac mini: compact body alone + status LED (never a screen or closed lid).
                    bar(28f, 50f, 144f, 54f, 14f, frameColor)
                    if (isAwake && !isPaused) {
                        drawCircle(brand.ink.copy(alpha = 0.85f), 4.5f * unit, Offset(152f * unit, 84f * unit))
                    }
                    return@Canvas
                }

                if (isMini) {
                    // Mac mini + display (screen + stand + mini box beside corner).
                    bar(86f, 104f, 28f, 22f, 0f, brand.tint)
                    bar(62f, 124f, 76f, 6f, 3f, brand.tint)
                    bar(8f, 0f, 184f, 112f, 10f, frameColor)
                    bar(15f, 7f, 170f, 98f, 5f, if (isAsleep) Color.Black else if (isAwake) brand.page else brand.card)
                    bar(142f, 104f, 54f, 26f, 7f, frameColor)
                    if (isAwake && !isPaused) {
                        drawCircle(brand.ink.copy(alpha = 0.85f), 2.8f * unit, Offset(184f * unit, 118f * unit))
                    }
                } else {
                    // Laptop: lid shuts when asleep/offline (Pick #1).
                    if (isAsleep) {
                        bar(18f, 100f, 164f, 12f, 5f, frameColor)
                        bar(0f, 114f, 200f, 16f, 8f, brand.tint)
                        return@Canvas
                    }
                    bar(18f, 0f, 164f, 112f, 11f, frameColor)
                    bar(25f, 7f, 150f, 98f, 5f, if (isAwake) brand.page else brand.card)
                    bar(0f, 114f, 200f, 16f, 8f, brand.tint)
                }

                if (isAsleep) return@Canvas
                if (isPaused) {
                    // Pick #3: two calm bars mean paused.
                    bar(90f, 40f, 7f, 32f, 3f, brand.muted)
                    bar(103f, 40f, 7f, 32f, 3f, brand.muted)
                    return@Canvas
                }
                if (!isAwake) {
                    // Unknown: quiet dot in center, never claims awake or asleep.
                    drawCircle(brand.muted.copy(alpha = 0.45f), 5f * unit, Offset(100f * unit, 56f * unit))
                    return@Canvas
                }
                if (still != null && state.isLocked != true) {
                    val bx = (if (isMini) 15f else 25f) * unit
                    val by = 7f * unit
                    val bw = (if (isMini) 170f else 150f) * unit
                    val bh = 98f * unit
                    val bezel = Path().apply {
                        addRoundRect(RoundRect(bx, by, bx + bw, by + bh, CornerRadius(5f * unit)))
                    }
                    clipPath(bezel) {
                        drawRect(Color.Black, Offset(bx, by), Size(bw, bh))
                        val scale = minOf(bw / still.width.toFloat(), bh / still.height.toFloat())
                        val dw = (still.width * scale).roundToInt().coerceAtLeast(1)
                        val dh = (still.height * scale).roundToInt().coerceAtLeast(1)
                        val dx = (bx + (bw - dw) / 2f).roundToInt()
                        val dy = (by + (bh - dh) / 2f).roundToInt()
                        drawImage(image = still, dstOffset = IntOffset(dx, dy), dstSize = IntSize(dw, dh))
                    }
                } else {
                    if (state.isLocked == true) {
                        bar(84f, 53f, 32f, 26f, 6f, brand.ink)
                        drawArc(
                            brand.ink, startAngle = 180f, sweepAngle = 180f, useCenter = false, topLeft = Offset(90f * unit, 38f * unit),
                            size = Size(20f * unit, 30f * unit), style = Stroke(width = 5f * unit),
                        )
                    } else if (showMark) {
                        translate(left = 76f * unit, top = 32f * unit) {
                            with(mark) { draw(Size(48f * unit, 48f * unit), colorFilter = ColorFilter.tint(brand.ink)) }
                        }
                    }
                    state.battery?.let { pct ->
                        val clamped = pct.coerceIn(0, 100)
                        val fill = if (clamped < 20) brand.flag else brand.ink
                        drawRoundRect(
                            brand.muted, Offset(141f * unit, 14f * unit), Size(24f * unit, 11f * unit),
                            CornerRadius(2.5f * unit), style = Stroke(width = 1.6f * unit),
                        )
                        bar(166f, 17f, 2.5f, 5f, 1f, brand.muted)
                        val inner = (20f * clamped / 100f).coerceAtLeast(2f)
                        bar(143f, 16f, inner, 7f, 1.5f, fill)
                    }
                }
            }
        }
    }
}

/** When his computer may sleep: his two switches read as one choice, and what holds now. */
data class ComputerSleep(
    /** Null when Life couldn't read it. */
    val choice: Choice?,
    val power: SettingsView.HostPower? = null,
    val isWaiting: Boolean = false,
    /** What the computer does now against his choice, in words. */
    val exception: String? = null,
) {
    /** `asleep`: the hours of a made-up day it sleeps. */
    enum class Choice(val title: String, val asleep: Set<Int>) {
        Never("Never", emptySet()),
        WhenIdle("When no agent works", (1..5).toSet()),
        System("System default", (0..6).toSet() + setOf(13, 14, 23)),
    }

    val isPluggedInOnly: Boolean get() = power?.isPluggedInOnly == true
    val line: String? get() = when {
        power?.state == "stillHeld" -> "Sleep is still disabled"
        choice == Choice.Never && isPluggedInOnly -> "Awake while plugged in"
        else -> choice?.title
    }

    companion object {
        fun of(view: SettingsView, shown: (Setting) -> JsonElement?): ComputerSleep {
            fun isOn(key: String): Boolean? = view.setting(key)?.let { setting -> shown(setting)?.takeIf(setting::isKnown)?.isOn }
            val never = isOn(SettingsMap.NEVER_SLEEP) ?: return ComputerSleep(null)
            // A computer without this setting sleeps as its system says; one that couldn't read it is not guessed at.
            val keep = if (view.setting(SettingsMap.KEEP_AWAKE) == null) false else isOn(SettingsMap.KEEP_AWAKE)
            val power = view.hostPower
            return ComputerSleep(
                choice = when {
                    never -> Choice.Never
                    keep == null -> null
                    keep -> Choice.WhenIdle
                    else -> Choice.System
                },
                power = power,
                isWaiting = view.macStep("power")?.status == MacStep.Status.Waiting,
                exception = when (power?.state) {
                    "battery" -> "The battery is low, so it can sleep for now."
                    "heat" -> "It’s too hot, so it can sleep for now."
                    "stillHeld" -> "Sleep is still disabled. Check before closing the lid."
                    "unplugged" -> "Life lets your computer sleep until it detects power."
                    "on" -> if (power.isHeld) null else "Life hasn’t confirmed that the computer will stay awake."
                    "pluggedIn", null -> null
                    else -> if (power.isHeld) "Another app keeps it awake now." else null
                },
            )
        }
    }
}

/** His choice of when the computer sleeps, on its way: it stands for two switches, so one goes at a time and a tap on
 * another meanwhile does nothing. In the app's scope: leaving the page never leaves it half done. */
class SleepChoices(private val model: SettingsModel, private val scope: CoroutineScope) {
    var pending by mutableStateOf<ComputerSleep.Choice?>(null)
        private set

    fun choose(choice: ComputerSleep.Choice) {
        val view = model.view ?: return
        val never = view.setting(SettingsMap.NEVER_SLEEP) ?: return
        if (pending != null || choice == ComputerSleep.of(view, model::shown).choice) return
        val isNever = JsonPrimitive(choice == ComputerSleep.Choice.Never)
        fun send(confirmed: Boolean) {
            pending = choice
            val picks = model.picksOf(SettingsMap.KEEP_AWAKE)
            scope.launch {
                try {
                    if (model.shown(never) != isNever && model.sent(never, isNever, confirmed) != SettingSave.Saved) return@launch
                    if (choice == ComputerSleep.Choice.Never) return@launch
                    // From the read after the first change, of the same Life. His own tap on this switch meanwhile stands.
                    val keep = model.view?.setting(SettingsMap.KEEP_AWAKE)?.takeIf { it.readFrom == never.readFrom } ?: return@launch
                    val isKept = JsonPrimitive(choice == ComputerSleep.Choice.WhenIdle)
                    if (model.picksOf(keep.key) == picks && model.shown(keep) != isKept) model.sent(keep, isKept, confirmed = false)
                } finally {
                    pending = null
                }
            }
        }
        if (model.shown(never) == isNever) send(confirmed = false) else model.asking(never, isNever, ::send)
    }
}

@Composable
internal fun SleepRows(app: App, view: SettingsView) {
    val model = app.store.settingsModel
    val choices = app.store.sleepChoices
    val sleep = ComputerSleep.of(view, model::shown)
    if (sleep.choice == null) {
        Said(Setting.CANT_TELL)
        TryAgain(app, "Check again")
    }
    val shown = choices.pending ?: sleep.choice
    val isMac = view.hostUnlock != null || sleep.power?.hasBattery != null
    Column(Modifier.selectableGroup()) {
        ComputerSleep.Choice.entries.forEach {
            val label = if (it == ComputerSleep.Choice.Never && sleep.isPluggedInOnly) "When unplugged" else it.title
            ChoiceRow(label, it == shown) { choices.choose(it) }
        }
    }
    sleep.exception?.let { Said(it) }
    if (sleep.choice == ComputerSleep.Choice.Never && sleep.power?.offersClosedLid == true) {
        if (sleep.isWaiting) Said("Waiting for your computer") else OnComputer(app, "power", "Closed lid options", isPrimary = false)
    }
    if (shown == ComputerSleep.Choice.Never && sleep.isPluggedInOnly && sleep.exception == null) {
        Said(
            if (sleep.power?.hasBattery == true) "The screen can turn off. Closing the lid still lets your computer sleep."
            else "Life keeps your computer awake while plugged in. The screen can turn off.",
        )
    } else if (sleep.power?.state != "stillHeld" && shown != null && (shown != ComputerSleep.Choice.Never || (!isMac && sleep.power != null && sleep.exception == null))) {
        DayExample(shown)
    }
    view.setting(SettingsMap.NEVER_SLEEP)?.let {
        if (sleep.isPluggedInOnly) SettingLine(app, view, it, title = "Keep awake while plugged in")
        else {
            val lid = sleep.power != null && (!isMac || sleep.power.hasBattery == true)
            SettingLine(app, view, it, if (lid) "Even with the lid closed" else null)
        }
    }
    view.setting(SettingsMap.KEEP_AWAKE)?.let {
        val covered = sleep.choice == ComputerSleep.Choice.Never && !sleep.isPluggedInOnly && sleep.exception == null
        SettingLine(app, view, it, if (covered) "Already covered by Keep awake" else null)
    }
}

/** A made-up day in 24 bars, the hours asleep low and grey. */
@Composable
private fun DayExample(choice: ComputerSleep.Choice) {
    val brand = Brand.current
    Column(Modifier.inset.padding(vertical = 16.dp), Arrangement.spacedBy(8.dp)) {
        BasicText("Example", style = small(brand.muted))
        BasicText("Available ${24 - choice.asleep.size} of 24 hours", style = heading(brand.ink))
        Row(Modifier.fillMaxWidth().height(56.dp), Arrangement.spacedBy(3.dp), Alignment.Bottom) {
            repeat(24) { hour ->
                val isAsleep = hour in choice.asleep
                Box(
                    Modifier.weight(1f).height(if (isAsleep) 8.dp else 56.dp)
                        .background(if (isAsleep) brand.tint else brand.ink, RoundedCornerShape(3.dp)),
                )
            }
        }
        Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
            listOf("Midnight", "Noon", "Midnight").forEach { BasicText(it, style = small(brand.muted)) }
        }
        if (choice != ComputerSleep.Choice.Never) {
            BasicText("While asleep, Life can’t listen, answer or remind you.", style = small(brand.muted))
        }
    }
}

/** Every step that finishes at the computer, its permissions last, and what each is now. */
@Composable
internal fun SetupRows(app: App, view: SettingsView) {
    val (permissions, steps) = view.macSteps.partition { it.id.startsWith("permission:") }
    RemindAgain(
        app, "When a step here is not done, or stops", SettingsReminders.SETUP, SettingsAlert.AccessGone.id,
        *(view.setupSteps.orEmpty().map { "step:${it.id}" }.toTypedArray()),
    )
    if (view.macSteps.isEmpty()) Said("Unknown right now")
    steps.forEach { StepRow(app, view, it) }
    if (permissions.isNotEmpty()) SettingsHeading(if (view.hostUnlock == null) "Permissions" else "macOS permissions")
    permissions.forEach { StepRow(app, view, it) }
    SkipSetupStep(app, Landing.Page(SettingsPath.ComputerSetup))
}

/** How this phone reaches the computer: whether it works, his two settings for it, and what else connects. Pairing is
 * there whether Life answers or not. */
@Composable
internal fun ConnectionContent(app: App) {
    val context = LocalContext.current
    val model = app.store.settingsModel
    val pendant by app.store.pendant.status.collectAsStateWithLifecycle()
    val chosenPendant by app.store.pendant.chosen.collectAsStateWithLifecycle()
    WhileInFront { model.refresh() }
    PageFrame(app, "Connection", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Computer)) }) { padding ->
        SettingsColumn(padding) {
            Said("How this phone reaches Life", isLarge = true)
            RemindAgain(app, "When it can’t be reached", SettingsAlert.OutOfReach.id, SettingsAlert.Offline.id, SettingsAlert.NOT_LET_IN)
            Half.entries.forEach { half ->
                ConnectionRows(
                    half = half,
                    pairingStore = app.store.pairing,
                    thread = app.thread,
                    network = app.store.network,
                    answers = app.store.answers,
                    settingsModel = model,
                    pendantQueued = pendant.queued,
                    isPendantSyncing = pendant.syncing || (chosenPendant == null && app.store.pendant.uploadAfterForget),
                    pendantUploadError = pendant.uploadError,
                    onCheckConnection = { target ->
                        checkConnection(target, app.store::api, { app.store.pairing.pairing }, app.store::voiceHttp, { app.store.network.isThere })
                    },
                    onRefreshSettings = app::refreshSettings,
                )
            }
            SettingsRow("Pairing", "What this phone is paired with") { app.pages.open(PairPage) }
            model.view?.let { ConnectionSettings(app, it) }
        }
    }
}

@Composable
private fun ConnectionSettings(app: App, view: SettingsView) {
    val (origin, connector) = SettingsMap.connection.map(view::setting)
    origin?.let { SettingLine(app, view, it) }
    connector?.let { SettingLine(app, view, it, "Turning it off disconnects this phone too") }
    view.macSteps.filter { it.section == "devicesAndPairing" }.forEach { StepRow(app, view, it) }
    SettingsHeading("Connect an assistant")
    AssistantAddress(app, view)
}

internal data object SpeechModelsPage : SettingsPlace {
    @Composable
    override fun Content(app: App) {
        PageFrame(app, "Speech") { padding ->
            SpeechModelsContent(
                padding = padding,
                model = app.store.settingsModel,
                isReached = app.isLifeReached != false,
                onClose = { app.pages.back() },
            )
        }
    }
}

/** Settings' own speech steps, for a dictation field in front of any page. */
internal class ComputerSpeechSetup(private val app: App) : SpeechSetup {
    private val model get() = app.store.settingsModel

    override val isLeft: Boolean? get() = model.view?.let { SpeechSetupStep.of(it) != null }

    @Composable
    override fun KeepRead() = WhileInFront { model.refresh() }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    override fun Sheet(close: () -> Unit) {
        // The step he opened stays while it is finished: then it says so.
        val step = remember { SpeechSetupStep.of(model.view) }
        when (step) {
            null -> LaunchedEffect(Unit) { close() }
            is SpeechSetupStep.AtComputer -> ComputerStepSheet(app, "transcription", isRepair = step.isRepair, close = close)
            SpeechSetupStep.Models -> ModalBottomSheet(
                onDismissRequest = close,
                sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                containerColor = Brand.current.page,
            ) {
                Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 8.dp).padding(bottom = 28.dp)) {
                    SpeechModelsBody(model, isReached = app.isLifeReached != false, onClose = close)
                }
            }
        }
    }
}
