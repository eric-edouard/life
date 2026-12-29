package com.ericedouard.life.settings

import android.media.AudioAttributes
import android.media.MediaPlayer
import android.os.LocaleList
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
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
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
import androidx.compose.runtime.mutableStateMapOf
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
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.livevoice.LiveVoiceVoice
import com.ericedouard.life.livevoice.readLiveVoiceSample
import com.ericedouard.life.livevoice.readLiveVoiceVoices
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import java.io.File
import java.util.Locale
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
    private val filters = mutableStateMapOf<String, VoiceFilter>()
    @Volatile private var activeSampleStopper: (() -> Unit)? = null

    fun get(pairingId: String, pluginId: String): List<LiveVoiceVoice>? = synchronized(cache) { cache[pairingId to pluginId] }
    fun put(pairingId: String, pluginId: String, voices: List<LiveVoiceVoice>) = synchronized(cache) { cache[pairingId to pluginId] = voices }
    fun filterOf(pluginId: String): VoiceFilter? = filters[pluginId]
    fun setFilter(pluginId: String, filter: VoiceFilter) { filters[pluginId] = filter }
    fun clearFilter(pluginId: String) { filters.remove(pluginId) }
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
                SettingsRow(setting.label, voiceName) {
                    PluginVoiceCache.clearFilter(pluginId)
                    onOpenVoicePicker(setting.key)
                }
            }
            else -> {
                SettingsRow(setting.label, setting.now(shown)) { onOpenSetting(setting) }
            }
        }
        model.refusal(setting.key)?.let { Said(it, isProblem = true) }
    }
}

/** Full-page voice picker for `SettingControl.Kind.Voice`: language button, horizontal filter chips, and LazyColumn up to 2,150+ voices. */
@Composable
internal fun PluginVoicePickerPage(
    app: App,
    pluginId: String,
    settingKey: String,
) {
    val model = app.store.settingsModel
    WhileInFront { model.refresh() }
    val view = model.view
    val setting = view?.setting(settingKey)
    val titleText = setting?.label ?: "Voice"

    PageFrame(app, titleText, field = { AskForChange(app, SettingsAsk.home) }) { padding ->
        if (view == null) {
            SettingsColumn(padding) {
                val problem = model.problem
                Said(problem ?: "One moment", isProblem = problem != null)
                if (problem != null) TryAgain(app, "Try again")
            }
        } else {
            PluginVoicePickerBody(
                view = view,
                pluginId = pluginId,
                settingKey = settingKey,
                model = model,
                api = app.store::api,
                contentPadding = padding,
                onOpenLanguages = { options, currentLanguage ->
                    app.pages.open(
                        PluginVoiceLanguagePage(
                            options = options,
                            selectedCode = currentLanguage,
                            onPick = { picked ->
                                PluginVoiceCache.setFilter(pluginId, VoiceFilter(language = picked))
                                app.pages.back()
                            },
                        ),
                    )
                },
            )
        }
    }
}

/** Language selection subpage opened from the voice picker's top language button. */
internal class PluginVoiceLanguagePage(
    private val options: List<VoiceLanguageOption>,
    private val selectedCode: String?,
    private val onPick: (String?) -> Unit,
) : SettingsPlace {
    @Composable
    override fun Content(app: App) {
        val brand = Brand.current
        PageFrame(app, "Language") { padding ->
            Box(Modifier.fillMaxSize().imePadding(), contentAlignment = Alignment.TopCenter) {
                LazyColumn(
                    modifier = Modifier.widthIn(max = READING_WIDTH).fillMaxSize(),
                    contentPadding = PaddingValues(
                        top = padding.calculateTopPadding() + 8.dp,
                        bottom = padding.calculateBottomPadding() + 24.dp,
                    ),
                ) {
                    items(options, key = { it.code ?: "__any__" }) { option ->
                        val isChosen = option.code == selectedCode
                        val rowSemantics = Modifier.semantics(mergeDescendants = true) { selected = isChosen }
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = 54.dp)
                                .clickable(role = Role.Button) { onPick(option.code) }
                                .then(rowSemantics)
                                .padding(horizontal = 20.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                BasicText(
                                    option.name,
                                    style = body(brand.ink).copy(fontWeight = if (isChosen) FontWeight.SemiBold else FontWeight.Normal),
                                )
                                option.subtitle?.let { sub ->
                                    BasicText(sub, style = small(brand.muted))
                                }
                            }
                            BasicText(option.count.toString(), style = small(brand.muted))
                            if (isChosen) {
                                Icon(
                                    painterResource(R.drawable.ic_tick),
                                    contentDescription = "Selected",
                                    tint = brand.ink,
                                    modifier = Modifier.size(18.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PluginVoicePickerBody(
    view: SettingsView,
    pluginId: String,
    settingKey: String,
    model: SettingsModel,
    api: () -> LifeAPI?,
    contentPadding: PaddingValues,
    onOpenLanguages: (List<VoiceLanguageOption>, String?) -> Unit,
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
    val listState = rememberLazyListState()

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

    val allVoices = voices
    // Seed initial language once voices arrive: chosen voice's language, else Any language.
    LaunchedEffect(allVoices != null, pluginId) {
        if (allVoices != null && PluginVoiceCache.filterOf(pluginId) == null) {
            PluginVoiceCache.setFilter(pluginId, VoiceFilter(language = initialLanguageFor(allVoices, selectedId)))
        }
    }
    val filter = PluginVoiceCache.filterOf(pluginId)
        ?: remember(allVoices, selectedId) {
            VoiceFilter(language = allVoices?.let { initialLanguageFor(it, selectedId) })
        }

    val phoneLanguages = remember {
        val list = LocaleList.getDefault()
        (0 until list.size()).map { list[it].toLanguageTag() }
    }
    val displayLocale = Locale.getDefault()
    val languageOptions = remember(allVoices, phoneLanguages, displayLocale) {
        allVoices?.let { buildLanguageOptions(it, phoneLanguages, displayLocale) }.orEmpty()
    }
    val chips = remember(allVoices, filter.language) {
        allVoices?.let { chipsForLanguage(it, filter.language) }.orEmpty()
    }
    val filteredVoices = remember(allVoices, filter) {
        allVoices?.let { filterVoices(it, filter) }.orEmpty()
    }

    LaunchedEffect(filter) {
        if (listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0) {
            listState.scrollToItem(0)
        }
    }

    Box(Modifier.fillMaxSize().imePadding(), contentAlignment = Alignment.TopCenter) {
        when {
            loadError != null -> {
                Column(
                    Modifier
                        .widthIn(max = READING_WIDTH)
                        .fillMaxWidth()
                        .padding(contentPadding)
                        .padding(horizontal = 4.dp, vertical = 8.dp),
                ) {
                    Said(loadError!!, isProblem = true)
                }
            }
            allVoices == null -> {
                Box(
                    Modifier
                        .fillMaxSize()
                        .padding(contentPadding),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = brand.muted)
                }
            }
            allVoices.isEmpty() -> {
                Column(
                    Modifier
                        .widthIn(max = READING_WIDTH)
                        .fillMaxWidth()
                        .padding(contentPadding)
                        .padding(horizontal = 4.dp, vertical = 8.dp),
                ) {
                    Said("Could not load voices.", isProblem = true)
                }
            }
            else -> {
                Column(
                    Modifier
                        .widthIn(max = READING_WIDTH)
                        .fillMaxSize()
                        .padding(top = contentPadding.calculateTopPadding()),
                ) {
                    VoiceLanguageButton(
                        languageName = languageDisplayName(filter.language, displayLocale),
                        countLabel = voiceCountLabel(filteredVoices.size),
                        onClick = { onOpenLanguages(languageOptions, filter.language) },
                    )

                    LazyRow(
                        modifier = Modifier.fillMaxWidth(),
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        items(
                            chips,
                            key = { chip ->
                                when (chip) {
                                    is VoiceChip.Gender -> "g:${chip.value.wire}"
                                    is VoiceChip.Pitch -> "p:${chip.value.wire}"
                                    is VoiceChip.Place -> "a:${chip.value}"
                                }
                            },
                        ) { chip ->
                            val isSelected = when (chip) {
                                is VoiceChip.Gender -> filter.gender == chip.value
                                is VoiceChip.Pitch -> filter.pitch == chip.value
                                is VoiceChip.Place -> filter.place == chip.value
                            }
                            VoiceFilterChip(
                                label = chip.label,
                                isSelected = isSelected,
                                accent = accent,
                                onClick = {
                                    val next = when (chip) {
                                        is VoiceChip.Gender -> filter.toggleGender(chip.value)
                                        is VoiceChip.Pitch -> filter.togglePitch(chip.value)
                                        is VoiceChip.Place -> filter.togglePlace(chip.value)
                                    }
                                    PluginVoiceCache.setFilter(pluginId, next)
                                },
                            )
                        }
                    }

                    playError?.let { Said(it, isProblem = true) }

                    if (filteredVoices.isEmpty()) {
                        Column(
                            Modifier
                                .fillMaxWidth()
                                .weight(1f)
                                .padding(horizontal = 24.dp, vertical = 48.dp)
                                .padding(bottom = contentPadding.calculateBottomPadding()),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(16.dp),
                        ) {
                            BasicText(
                                "No voice like that in ${languageDisplayName(filter.language, displayLocale)}",
                                style = body(brand.muted).copy(textAlign = TextAlign.Center),
                            )
                            if (filter.hasActiveChips) {
                                Pill("Clear filters", primary = false) {
                                    PluginVoiceCache.setFilter(pluginId, filter.clearChips())
                                }
                            }
                        }
                    } else {
                        LazyColumn(
                            state = listState,
                            modifier = Modifier.fillMaxWidth().weight(1f),
                            contentPadding = PaddingValues(
                                top = 4.dp,
                                bottom = contentPadding.calculateBottomPadding() + 24.dp,
                            ),
                        ) {
                            items(filteredVoices, key = { it.id }) { voice ->
                                val isSelected = selectedId == voice.id
                                val isPlaying = playingId == voice.id
                                val isLoading = loadingSampleId == voice.id
                                val subtitle = remember(voice) { voiceSubtitle(voice) }
                                VoicePickerRow(
                                    voice = voice,
                                    subtitle = subtitle,
                                    isSelected = isSelected,
                                    isPlaying = isPlaying,
                                    isLoading = isLoading,
                                    accent = accent,
                                    onPlayToggle = {
                                        if (isPlaying || isLoading) {
                                            stopSample()
                                            return@VoicePickerRow
                                        }
                                        stopSample()
                                        val current = api() ?: return@VoicePickerRow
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
                                    onSelect = {
                                        if (setting != null && !isSelected) {
                                            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                            model.change(setting, JsonPrimitive(voice.id))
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
}

@Composable
private fun VoiceLanguageButton(
    languageName: String,
    countLabel: String,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val baseModifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 16.dp, vertical = 6.dp)
        .clip(RoundedCornerShape(Brand.block))
        .background(brand.card)
        .clickable(role = Role.Button, onClickLabel = "Change language", onClick = onClick)
        .semantics(mergeDescendants = true) {}
        .heightIn(min = 52.dp)
        .padding(horizontal = 16.dp, vertical = 14.dp)

    if (isLargeText) {
        Column(baseModifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            BasicText(languageName, style = heading(brand.ink))
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(countLabel, style = small(brand.muted))
                Icon(
                    painterResource(R.drawable.ic_chevron_down),
                    contentDescription = null,
                    tint = brand.muted,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    } else {
        Row(
            baseModifier,
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            BasicText(languageName, Modifier.weight(1f), style = heading(brand.ink))
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(countLabel, style = small(brand.muted))
                Icon(
                    painterResource(R.drawable.ic_chevron_down),
                    contentDescription = null,
                    tint = brand.muted,
                    modifier = Modifier.size(16.dp),
                )
            }
        }
    }
}

@Composable
private fun VoiceFilterChip(
    label: String,
    isSelected: Boolean,
    accent: Color,
    onClick: () -> Unit,
) {
    val brand = Brand.current
    val isDark = isSystemInDarkTheme()
    val fill = if (isSelected) accent.copy(alpha = if (isDark) 0.28f else 0.18f) else brand.card
    val textColor = if (isSelected) brand.ink else brand.muted
    Box(
        Modifier
            .clip(CircleShape)
            .background(fill)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { selected = isSelected }
            .heightIn(min = 40.dp)
            .padding(horizontal = 15.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            label,
            style = small(textColor).copy(fontWeight = if (isSelected) FontWeight.Medium else FontWeight.Normal),
            maxLines = 1,
        )
    }
}

/** One voice row: play button kept separate for TalkBack, and the voice details + selection merged as one tappable item. */
@Composable
private fun VoicePickerRow(
    voice: LiveVoiceVoice,
    subtitle: String?,
    isSelected: Boolean,
    isPlaying: Boolean,
    isLoading: Boolean,
    accent: Color,
    onPlayToggle: () -> Unit,
    onSelect: () -> Unit,
) {
    val brand = Brand.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        FilledIconButton(
            onClick = onPlayToggle,
            modifier = Modifier.size(44.dp).semantics {
                contentDescription = if (isPlaying) "Stop ${voice.name} sample" else "Play ${voice.name} sample"
            },
            colors = IconButtonDefaults.filledIconButtonColors(
                containerColor = brand.card,
                contentColor = if (isPlaying) accent else brand.ink,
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

        Row(
            Modifier
                .weight(1f)
                .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
                .clip(RoundedCornerShape(Brand.control))
                .clickable(role = Role.Button, onClick = onSelect)
                .semantics(mergeDescendants = true) { selected = isSelected }
                .padding(vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                BasicText(
                    voice.name,
                    style = body(brand.ink).copy(fontWeight = FontWeight.Medium),
                    maxLines = if (isLargeText) 3 else 1,
                    overflow = TextOverflow.Ellipsis,
                )
                subtitle?.let {
                    BasicText(
                        it,
                        style = small(brand.muted),
                        maxLines = if (isLargeText) 3 else 1,
                        overflow = TextOverflow.Ellipsis,
                    )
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
