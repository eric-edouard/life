package com.ericedouard.life.settings

import android.media.AudioAttributes
import android.media.MediaPlayer
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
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
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.livevoice.LiveVoiceVoice
import com.ericedouard.life.livevoice.readLiveVoiceSample
import com.ericedouard.life.livevoice.readLiveVoiceVoices
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import java.io.File
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.sin
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/** Lists installed plugins from `read_settings.plugins`, each with its symbol, accent, and status. */
@Composable
internal fun PluginsAreaRows(
    plugins: List<SettingsPlugin>,
    onOpenPlugin: (String) -> Unit,
) {
    if (plugins.isEmpty()) {
        Said("No plugins installed.", isLarge = true)
        return
    }
    val isDark = isSystemInDarkTheme()
    val brand = Brand.current
    for (plugin in plugins) {
        val accent = plugin.appearance?.accent?.resolveArgb(isDark)?.let(::Color) ?: brand.ai
        val iconRes = pluginSymbolDrawable(plugin.appearance?.symbol) ?: R.drawable.ic_sparkle
        val detail = when {
            plugin.isPendingApproval -> "Pending approval"
            plugin.isEnabled -> "On"
            else -> "Off"
        }
        PlainRow(
            title = plugin.name,
            detail = detail,
            modifier = Modifier.clickable(role = Role.Button) { onOpenPlugin(plugin.id) },
            leading = {
                Box(
                    Modifier
                        .size(36.dp)
                        .clip(CircleShape)
                        .background(accent.copy(alpha = 0.16f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        painterResource(iconRes),
                        contentDescription = null,
                        tint = accent,
                        modifier = Modifier.size(20.dp),
                    )
                }
            },
        )
    }
}

/** In-memory cache of loaded voices per `(pairingId, pluginId)` so the Voice row shows the name and the voice picker opens immediately. */
internal object PluginVoiceCache {
    private val cache = mutableMapOf<Pair<String, String>, List<LiveVoiceVoice>>()
    @Volatile private var activeSampleStopper: (() -> Unit)? = null

    fun get(pairingId: String, pluginId: String): List<LiveVoiceVoice>? = synchronized(cache) { cache[pairingId to pluginId] }
    fun put(pairingId: String, pluginId: String, voices: List<LiveVoiceVoice>) = synchronized(cache) { cache[pairingId to pluginId] = voices }
    fun registerSampleStopper(stopper: () -> Unit) { activeSampleStopper = stopper }
    fun clearSampleStopper(stopper: () -> Unit) {
        if (activeSampleStopper === stopper) activeSampleStopper = null
    }
    fun stopActiveSample() { activeSampleStopper?.invoke() }
}

/** Resolves a stored voice id to its display name; returns null until the voice list is known (never shows the raw id). */
internal fun voiceDisplayName(voices: List<LiveVoiceVoice>?, storedId: String?): String? {
    val id = storedId?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    return voices?.firstOrNull { it.id == id }?.name
}

/** One generic page for any installed plugin: hero banner, name, description, switch, and `plugin.<id>.*` rows. */
@Composable
internal fun PluginDetailRows(
    view: SettingsView,
    pluginId: String,
    model: SettingsModel,
    api: () -> LifeAPI?,
    onOpenVoicePicker: (settingKey: String) -> Unit,
    onOpenSetting: (Setting) -> Unit,
) {
    val plugin = view.plugin(pluginId)
    if (plugin == null) {
        Said("This plugin is no longer installed.", isLarge = true)
        return
    }
    val brand = Brand.current
    val isDark = isSystemInDarkTheme()
    val accent = plugin.appearance?.accent?.resolveArgb(isDark)?.let(::Color) ?: brand.ai
    val iconRes = pluginSymbolDrawable(plugin.appearance?.symbol) ?: R.drawable.ic_sparkle
    val allRows = view.pluginSettings(pluginId)
    val enabledKey = "plugin.$pluginId._enabled"
    val enabledSetting = allRows.firstOrNull { it.key == enabledKey }
    val fieldRows = allRows.filter { it.key != enabledKey }
    val hasVoiceField = fieldRows.any { it.control.kind == SettingControl.Kind.Voice }
    val shownEnabled = enabledSetting?.let(model::shown)?.isOn ?: plugin.isEnabled
    val isWaveHero = plugin.appearance?.symbol?.trim() in setOf("wave", "waveform") || hasVoiceField

    var loadedVoices by remember(view.readFrom, pluginId) {
        mutableStateOf(PluginVoiceCache.get(view.readFrom, pluginId))
    }
    LaunchedEffect(view.readFrom, pluginId, hasVoiceField, shownEnabled) {
        if (!hasVoiceField || !shownEnabled) return@LaunchedEffect
        val current = api() ?: return@LaunchedEffect
        runCatching { withContext(Dispatchers.IO) { current.readLiveVoiceVoices() } }.getOrNull()?.let { list ->
            PluginVoiceCache.put(view.readFrom, pluginId, list)
            loadedVoices = list
        }
    }

    PluginHeroCard(
        accent = accent,
        iconRes = iconRes,
        isWave = isWaveHero,
        isPlayingSample = false,
    )

    BasicText(
        plugin.name,
        Modifier.inset.padding(top = 8.dp, bottom = 4.dp).semantics { heading() },
        style = title(brand.ink),
    )
    plugin.description?.takeIf { it.isNotBlank() }?.let { desc ->
        Said(desc)
    }

    if (plugin.isPendingApproval) {
        Said("Pending approval. Approve this plugin on your computer to turn it on.", isProblem = true)
    }

    val canToggle = enabledSetting != null && !plugin.isPendingApproval
    PluginAccentSwitchRow(
        title = "On",
        isOn = shownEnabled,
        isEnabled = canToggle,
        accent = accent,
        onToggle = { next ->
            if (enabledSetting != null) model.change(enabledSetting, JsonPrimitive(next))
        },
    )
    enabledSetting?.let { setting ->
        model.refusal(setting.key)?.let { Said(it, isProblem = true) }
    }

    for (setting in fieldRows) {
        val shown = model.shown(setting)
        when (setting.control.kind) {
            SettingControl.Kind.Switch -> {
                val isOn = shown?.isOn == true
                PluginAccentSwitchRow(
                    title = setting.label,
                    isOn = isOn,
                    isEnabled = shown != null && setting.isKnown(shown) && !plugin.isPendingApproval,
                    accent = accent,
                    onToggle = { model.change(setting, JsonPrimitive(it)) },
                )
            }
            SettingControl.Kind.Pills -> {
                val choices = setting.choices.orEmpty()
                if (choices.isNotEmpty()) {
                    SettingsHeading(setting.label)
                    ChoiceSelector(
                        label = setting.label,
                        choices = choices.map { it.value to it.label },
                        selection = shown,
                        isEnabled = !plugin.isPendingApproval,
                    ) { picked ->
                        model.change(setting, picked)
                    }
                } else {
                    SettingsRow(setting.label, setting.now(shown)) { onOpenSetting(setting) }
                }
            }
            SettingControl.Kind.Voice -> {
                val voiceName = voiceDisplayName(loadedVoices, shown?.text)
                SettingsRow(setting.label, voiceName) { onOpenVoicePicker(setting.key) }
            }
            else -> {
                SettingsRow(setting.label, setting.now(shown)) { onOpenSetting(setting) }
            }
        }
        model.refusal(setting.key)?.let { Said(it, isProblem = true) }
    }
}

/** Voice list page for `SettingControl.Kind.Voice`: hero wave that moves while a sample plays, play button per voice, tick on chosen. */
@Composable
internal fun PluginVoicePickerRows(
    view: SettingsView,
    pluginId: String,
    settingKey: String,
    model: SettingsModel,
    api: () -> LifeAPI?,
) {
    val brand = Brand.current
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val isDark = isSystemInDarkTheme()
    val plugin = view.plugin(pluginId)
    val accent = plugin?.appearance?.accent?.resolveArgb(isDark)?.let(::Color) ?: brand.ai
    val setting = view.setting(settingKey)
    val selectedId = setting?.let(model::shown)?.text

    var voices by remember(view.readFrom, pluginId) {
        mutableStateOf(PluginVoiceCache.get(view.readFrom, pluginId))
    }
    var loadError by remember(pluginId) { mutableStateOf<String?>(null) }
    var playingId by remember { mutableStateOf<String?>(null) }
    var loadingSampleId by remember { mutableStateOf<String?>(null) }
    var playError by remember { mutableStateOf<String?>(null) }
    var activePlayer by remember { mutableStateOf<MediaPlayer?>(null) }
    var activeSampleFile by remember { mutableStateOf<File?>(null) }
    var playJob by remember { mutableStateOf<Job?>(null) }

    fun stopSample() {
        playJob?.cancel()
        playJob = null
        loadingSampleId = null
        playingId = null
        runCatching { activePlayer?.stop() }
        runCatching { activePlayer?.release() }
        activePlayer = null
        runCatching { activeSampleFile?.delete() }
        activeSampleFile = null
    }

    DisposableEffect(Unit) {
        val stopper: () -> Unit = { scope.launch(Dispatchers.Main.immediate) { stopSample() } }
        PluginVoiceCache.registerSampleStopper(stopper)
        onDispose {
            PluginVoiceCache.clearSampleStopper(stopper)
            stopSample()
        }
    }

    LaunchedEffect(view.readFrom, pluginId) {
        val current = api()
        if (current == null) {
            if (voices == null) loadError = "Not paired with Life."
            return@LaunchedEffect
        }
        loadError = null
        try {
            val fresh = withContext(Dispatchers.IO) { current.readLiveVoiceVoices() }
            PluginVoiceCache.put(view.readFrom, pluginId, fresh)
            voices = fresh
        } catch (e: LifeError) {
            if (voices == null) loadError = e.reason
        }
    }

    PluginHeroCard(
        accent = accent,
        iconRes = R.drawable.ic_wave,
        isWave = true,
        isPlayingSample = playingId != null,
    )

    playError?.let { Said(it, isProblem = true) }

    when {
        loadError != null -> Said(loadError!!, isProblem = true)
        voices == null -> {
            Box(Modifier.fillMaxWidth().padding(vertical = 32.dp), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = brand.muted)
            }
        }
        voices!!.isEmpty() -> Said("No voices available.", isLarge = true)
        else -> {
            for (voice in voices!!) {
                val isSelected = selectedId == voice.id
                val isPlaying = playingId == voice.id
                val isLoading = loadingSampleId == voice.id
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 56.dp)
                        .clickable(role = Role.Button) {
                            if (setting != null && !isSelected) {
                                haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                model.change(setting, JsonPrimitive(voice.id))
                            }
                        }
                        .inset
                        .padding(vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    FilledIconButton(
                        onClick = {
                            if (isPlaying || isLoading) {
                                stopSample()
                                return@FilledIconButton
                            }
                            stopSample()
                            val current = api() ?: return@FilledIconButton
                            playError = null
                            loadingSampleId = voice.id
                            playJob = scope.launch {
                                try {
                                    val wav = withContext(Dispatchers.IO) { current.readLiveVoiceSample(voice.id) }
                                    val tmp = withContext(Dispatchers.IO) {
                                        File.createTempFile("voice-sample-", ".wav", context.cacheDir).apply { writeBytes(wav) }
                                    }
                                    val player = MediaPlayer().apply {
                                        setAudioAttributes(
                                            AudioAttributes.Builder()
                                                .setUsage(AudioAttributes.USAGE_MEDIA)
                                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                                .build(),
                                        )
                                        setDataSource(tmp.absolutePath)
                                        setOnCompletionListener { stopSample() }
                                        setOnErrorListener { _, _, _ -> stopSample(); true }
                                        prepare()
                                        start()
                                    }
                                    activeSampleFile = tmp
                                    activePlayer = player
                                    loadingSampleId = null
                                    playingId = voice.id
                                } catch (_: Throwable) {
                                    stopSample()
                                    playError = "Could not play this voice."
                                }
                            }
                        },
                        modifier = Modifier.size(40.dp).semantics {
                            contentDescription = if (isPlaying) "Stop ${voice.name} sample" else "Play ${voice.name} sample"
                        },
                        colors = IconButtonDefaults.filledIconButtonColors(
                            containerColor = brand.card,
                            contentColor = brand.ink,
                        ),
                    ) {
                        if (isLoading) {
                            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = brand.ink)
                        } else {
                            Icon(
                                painterResource(if (isPlaying) R.drawable.ic_stop else R.drawable.ic_play),
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }

                    Column(Modifier.weight(1f)) {
                        BasicText(voice.name, style = body(brand.ink))
                        voice.detail?.takeIf { it.isNotBlank() }?.let { detail ->
                            BasicText(detail, style = small(brand.muted))
                        }
                    }

                    if (isSelected) {
                        Icon(
                            painterResource(R.drawable.ic_tick),
                            contentDescription = "Selected",
                            tint = accent,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }
        }
    }
}

/** Hero card matching `docs/design/2026-12-29-live-voice/index.html`: 13 vertical accent bars that move while a sample plays. */
@Composable
private fun PluginHeroCard(
    accent: Color,
    iconRes: Int,
    isWave: Boolean,
    isPlayingSample: Boolean,
) {
    val reduced = isReducedMotion
    val phase = if (isWave && isPlayingSample && !reduced) {
        val t by rememberInfiniteTransition(label = "pluginHeroWave").animateFloat(
            initialValue = 0f,
            targetValue = (2.0 * PI).toFloat(),
            animationSpec = infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Restart),
            label = "pluginHeroPhase",
        )
        t
    } else 0f

    Box(
        Modifier
            .inset
            .padding(vertical = 8.dp)
            .fillMaxWidth()
            .height(132.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(accent.copy(alpha = 0.13f)),
        contentAlignment = Alignment.Center,
    ) {
        if (isWave) {
            Row(
                Modifier.height(56.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                repeat(HERO_BAR_COUNT) { i ->
                    val h = if (isPlayingSample && !reduced) {
                        8f + abs(sin(phase + i * 0.9f)) * 44f
                    } else {
                        val d = i - 6
                        10f + 22f * exp(-(d * d) / 9.0).toFloat()
                    }
                    Box(
                        Modifier
                            .width(6.dp)
                            .height(h.dp)
                            .clip(CircleShape)
                            .background(accent),
                    )
                }
            }
        } else {
            Icon(
                painterResource(iconRes),
                contentDescription = null,
                tint = accent,
                modifier = Modifier.size(44.dp),
            )
        }
    }
}

@Composable
private fun PluginAccentSwitchRow(
    title: String,
    isOn: Boolean,
    isEnabled: Boolean,
    accent: Color,
    onToggle: (Boolean) -> Unit,
) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    PlainRow(
        title = title,
        modifier = Modifier
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .clickable(enabled = isEnabled, role = Role.Switch) {
                haptics.performHapticFeedback(if (!isOn) HapticFeedbackType.ToggleOn else HapticFeedbackType.ToggleOff)
                onToggle(!isOn)
            },
        trailing = {
            Switch(
                checked = isOn,
                onCheckedChange = null,
                enabled = isEnabled,
                colors = SwitchDefaults.colors(
                    checkedThumbColor = Color.White,
                    checkedTrackColor = accent,
                    checkedBorderColor = Color.Transparent,
                    uncheckedThumbColor = Color.White,
                    uncheckedTrackColor = brand.tint,
                    uncheckedBorderColor = Color.Transparent,
                ),
            )
        },
    )
}

private const val HERO_BAR_COUNT = 13
