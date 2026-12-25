package com.ericedouard.life.screen

import android.graphics.SurfaceTexture
import android.view.Surface
import android.view.TextureView
import android.view.Window
import android.view.WindowManager
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.OnComputer
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.shell.Page
import com.ericedouard.life.signin.OutOfRecents
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.SecureWindow
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

/**
 * Full-screen live view of his computer over the Mac link (`ComputerScreenPage.swift`, C1a).
 * - Enforces `FLAG_SECURE` + `OutOfRecents()` while visible so nothing reaches screenshots or recent apps.
 * - Keeps the phone awake (`FLAG_KEEP_SCREEN_ON`) while live (B123).
 * - Ends on Close, background `ON_STOP` (B124), or pairing change, clearing the decoder surface immediately.
 * - Never opened from external `ScreenLink` deep links; entered only from Settings > Computer or a card tap (A139).
 */
data object ComputerScreenPage : Page {
    override val hidesTabs: Boolean get() = true

    @Composable override fun Content(app: App) {
        val activity = LocalActivity.current
        val lifecycleOwner = LocalLifecycleOwner.current
        val scope = rememberCoroutineScope()
        val pairingStatus by app.store.pairing.status.collectAsStateWithLifecycle()
        val originPairingId = remember { app.store.api()?.pairingId }

        val view = remember(originPairingId) {
            ComputerScreenView(
                scope = scope,
                watch = { hear ->
                    val api = app.store.api()?.takeIf { it.pairingId == originPairingId }
                        ?: throw LifeError.NotPaired
                    api.viewComputerScreen(hear)
                },
                give = { batch ->
                    val api = app.store.api()?.takeIf { it.pairingId == originPairingId }
                        ?: throw LifeError.NotPaired
                    api.sendComputerScreenInput(batch)
                },
            )
        }
        val decoder = remember(view) {
            ScreenDecoder(
                askWhole = { scope.launch { view.askWhole() } },
                failed = { scope.launch { view.lose("This phone couldn’t decode your computer’s screen.") } },
            )
        }

        // Security: never allow screenshots/recordings or recent-apps snapshots of the live computer screen.
        OutOfRecents()
        DisposableEffect(activity) {
            val releaseWindow = SecureWindow.hold(activity?.window)
            onDispose { releaseWindow() }
        }

        // B123: keep phone screen awake while live.
        val isLive = view.phase == ComputerScreenView.Phase.Live
        DisposableEffect(activity, isLive) {
            val window: Window? = activity?.window
            if (isLive) window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            onDispose { window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
        }

        // Strict pairing isolation: unpairing or re-pairing ends the stream and drops frames at once.
        LaunchedEffect(pairingStatus, originPairingId) {
            if (originPairingId == null || app.store.api()?.pairingId != originPairingId) {
                view.resetForPairingChange()
            }
        }

        // Surface non-fatal computer notices (frame 10) via app toasts without interrupting video.
        LaunchedEffect(view.notice?.id) {
            view.notice?.message?.let(app.toasts::say)
        }

        // Open on launch; close cleanly on ON_STOP (B124) or page exit.
        DisposableEffect(view, decoder, lifecycleOwner) {
            view.draw = decoder::draw
            if (originPairingId != null) view.open()
            val observer = LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_STOP &&
                    (view.phase == ComputerScreenView.Phase.Live || view.phase == ComputerScreenView.Phase.Connecting)
                ) {
                    app.store.scope.launch { view.close() }
                }
            }
            lifecycleOwner.lifecycle.addObserver(observer)
            onDispose {
                lifecycleOwner.lifecycle.removeObserver(observer)
                app.store.scope.launch { view.close() }
                decoder.close()
            }
        }

        val screen = view.screen
        Box(
            Modifier
                .fillMaxSize()
                .background(Color.Black),
        ) {
            if (isLive && screen != null) {
                BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    val ratio = if (screen.width > 0 && screen.height > 0) {
                        screen.width.toFloat() / screen.height.toFloat()
                    } else 16f / 10f
                    val boxRatio = if (maxHeight.value > 0f) maxWidth.value / maxHeight.value else ratio
                    val fitModifier = if (boxRatio > ratio) {
                        Modifier.size(width = maxHeight * ratio, height = maxHeight)
                    } else {
                        Modifier.size(width = maxWidth, height = maxWidth / ratio)
                    }
                    AndroidView(
                        modifier = fitModifier,
                        factory = { ctx ->
                            TextureView(ctx).apply {
                                isOpaque = true
                                surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                                    private var surface: Surface? = null
                                    override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
                                        val s = Surface(texture)
                                        surface = s
                                        decoder.drawOn(s)
                                    }
                                    override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) = Unit
                                    override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit
                                    override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
                                        val held = surface
                                        surface = null
                                        decoder.leave {
                                            held?.release()
                                            texture.release()
                                        }
                                        return false
                                    }
                                }
                            }
                        },
                    )
                }
            } else {
                ComputerScreenNoticeView(
                    app = app,
                    phase = view.phase,
                    onOpen = view::open,
                )
            }

            // Top overlay: display picker (B122), look-only / UAC notices (B125, B126), and Close button.
            Column(
                Modifier
                    .fillMaxWidth()
                    .safeDrawingPadding()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (isLive && screen != null && screen.displays.size > 1) {
                        DisplayPicker(screen, onPick = view::showDisplay)
                    } else {
                        Box(Modifier.size(1.dp))
                    }
                    Box(
                        Modifier
                            .size(44.dp)
                            .clip(CircleShape)
                            .background(Brand.current.card.copy(alpha = 0.85f))
                            .clickable(role = Role.Button) {
                                app.store.scope.launch { view.close() }
                                app.pages.back()
                            }
                            .semantics { contentDescription = "Close" },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            painterResource(R.drawable.ic_close),
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                            tint = Brand.current.ink,
                        )
                    }
                }
                if (isLive && screen != null) {
                    val banner = when {
                        !screen.canControl -> "Look only. Allow Accessibility on your computer to control it."
                        view.isOutOfReach -> "This window on your computer requires interacting at the computer."
                        else -> null
                    }
                    banner?.let { words ->
                        BasicText(
                            words,
                            Modifier
                                .align(Alignment.CenterHorizontally)
                                .clip(CircleShape)
                                .background(Brand.current.card.copy(alpha = 0.88f))
                                .padding(horizontal = 14.dp, vertical = 8.dp)
                                .semantics { liveRegion = LiveRegionMode.Polite },
                            style = small(Brand.current.ink),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun DisplayPicker(screen: ComputerScreen.Screen, onPick: (Long) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    val current = screen.displays.firstOrNull { it.id == screen.display }?.name ?: "Display"
    Box {
        Pill(current, primary = false) { expanded = true }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            for (display in screen.displays) {
                DropdownMenuItem(
                    text = { Text(if (display.id == screen.display) "✓ ${display.name}" else display.name) },
                    onClick = {
                        expanded = false
                        onPick(display.id)
                    },
                )
            }
        }
    }
}

/** Pure copy table for every `ComputerScreenView.Phase` (ported from `ComputerScreenNotice.swift`, B127). */
internal object ComputerScreenNotice {
    data class Words(val title: String, val line: String? = null)

    fun words(phase: ComputerScreenView.Phase): Words = when (phase) {
        ComputerScreenView.Phase.Connecting, ComputerScreenView.Phase.Live -> Words("")
        is ComputerScreenView.Phase.Lost -> Words("Your computer’s screen is gone", phase.why)
        is ComputerScreenView.Phase.Ended -> when (phase.why) {
            ComputerScreen.Ending.Another ->
                Words("Open on another phone", "Your computer shows its screen on one phone at a time.")
            ComputerScreen.Ending.Closed, ComputerScreen.Ending.Expired ->
                Words("Closed while you were away")
            ComputerScreen.Ending.Failed ->
                Words("Your computer couldn’t show its screen")
            ComputerScreen.Ending.Locked ->
                Words("Your computer is locked", "Unlock it at the computer to see its screen.")
            ComputerScreen.Ending.NoDisplay ->
                Words("Your computer has no display on", "Open its lid or connect a display.")
            ComputerScreen.Ending.Off ->
                Words("See my computer is off", "Turn it on to see its screen and use it from here.")
            ComputerScreen.Ending.Permission ->
                Words(
                    "Let Life see your computer’s screen",
                    "On your computer, open System Settings, then Privacy & Security, then Screen & System Audio Recording, and turn on Life.",
                )
            ComputerScreen.Ending.Revoked ->
                Words("This phone is no longer paired", "Pair it again from your computer.")
            ComputerScreen.Ending.Stopped ->
                Words("Stopped on your computer")
            ComputerScreen.Ending.Unsupported ->
                Words(
                    "This computer can’t show its screen",
                    "A Windows computer needs graphics that can make HEVC video. Try its newest graphics driver.",
                )
        }
    }
}

@Composable
private fun ComputerScreenNoticeView(
    app: App,
    phase: ComputerScreenView.Phase,
    onOpen: () -> Unit,
) {
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    var isTurningOn by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(phase) {
        if ((phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Off) ||
                phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Permission)) &&
            app.store.settingsModel.view == null
        ) {
            app.store.settingsModel.refresh()
        }
    }

    Box(
        Modifier
            .fillMaxSize()
            .background(brand.page)
            .safeDrawingPadding()
            .padding(horizontal = 24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier.widthIn(max = 360.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (phase == ComputerScreenView.Phase.Connecting) {
                CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = brand.muted)
                BasicText("Opening your computer…", style = body(brand.muted))
            } else {
                val words = ComputerScreenNotice.words(phase)
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    BasicText(words.title, style = heading(brand.ink).copy(textAlign = TextAlign.Center))
                    (failure ?: words.line)?.let { line ->
                        BasicText(line, style = body(brand.muted).copy(textAlign = TextAlign.Center))
                    }
                }
                when (phase) {
                    ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Off) -> {
                        Pill(if (isTurningOn) "Turning on…" else "Turn it on", primary = true) {
                            if (isTurningOn) return@Pill
                            val model = app.store.settingsModel
                            val setting = model.view?.setting(SettingsMap.SCREEN_ON_PHONE)
                            if (setting == null) {
                                failure = "Open Settings → Computer on your computer to turn it on."
                                return@Pill
                            }
                            isTurningOn = true
                            failure = null
                            scope.launch {
                                when (val save = model.sent(setting, JsonPrimitive(true), confirmed = true)) {
                                    SettingSave.Saved -> onOpen()
                                    SettingSave.Passed -> failure = "Open Settings → Computer on your computer to turn it on."
                                    is SettingSave.Refused -> failure = save.why
                                    is SettingSave.Unknown -> failure = save.why
                                }
                                isTurningOn = false
                            }
                        }
                    }
                    ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Unsupported) -> Unit
                    else -> {
                        val step = if (phase == ComputerScreenView.Phase.Ended(ComputerScreen.Ending.Permission)) {
                            app.store.settingsModel.view?.macStep("computer_screen")
                        } else null
                        if (step != null) {
                            OnComputer(app, step.id, "Set up on your computer", isPrimary = true)
                        }
                        Pill("Try again", primary = step == null, onClick = onOpen)
                    }
                }
            }
        }
    }
}
