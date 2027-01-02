package com.ericedouard.life.settings.hub

import com.ericedouard.life.settings.AccentSwitchRow
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.ChoiceSelector
import com.ericedouard.life.settings.HeroCard
import com.ericedouard.life.settings.LiveVoiceProvider
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SamplePlayButton
import com.ericedouard.life.settings.SamplePlayer
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.fieldColors
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.text

import android.os.LocaleList
import androidx.compose.animation.animateColorAsState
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
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.SecureTextField
import androidx.compose.material3.Text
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
import androidx.compose.ui.platform.LocalAutofillManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.livevoice.LiveVoiceVoice
import com.ericedouard.life.livevoice.readLiveVoiceSample
import com.ericedouard.life.livevoice.readLiveVoiceVoices
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.signin.OutOfPasswordManager
import com.ericedouard.life.signin.OutOfRecents
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import java.util.Locale
import kotlin.math.exp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive

/** Settings, Live voice: who he talks with, how it sounds, and the keys on his computer. The gear of the voice bar opens it. */
@Composable
internal fun LiveVoiceRows(
    view: SettingsView,
    model: SettingsModel,
    api: () -> LifeAPI?,
    open: (SettingsPath) -> Unit,
    openLanguage: (Setting) -> Unit,
) {
    val brand = Brand.current
    val isDark = isSystemInDarkTheme()
    val providers = view.liveVoice
    val provider = providers.firstOrNull { it.isOn }
    val accent = provider?.accent?.resolveArgb(isDark)?.let(::Color)
    LiveVoiceWaveCard(accent ?: brand.muted)

    if (providers.isEmpty()) {
        // Every computer that has live voice names its voices: none, with nothing unread, is one from before it.
        if (view.unread == 0) {
            Said("Update Life on your computer to talk with it live.")
            Pill("Open Updates", primary = true, Modifier.inset.padding(vertical = 4.dp)) { open(SettingsPath.Updates) }
        } else {
            view.unreadLine?.let { Said("$it.", isProblem = true) }
        }
        return
    }
    if (providers.none { it.hasKey }) {
        Said("Talk out loud with Life, back and forth, using your own account.")
        providers.forEach { SettingsRow(it.name, "Add your ${it.company} key") { open(SettingsPath.LiveVoiceKey(it.id)) } }
        return
    }

    view.setting(SettingsMap.LIVE_VOICE_PROVIDER)?.let { choice ->
        // What he just picked, until Life's own answer is read.
        val shown = model.shown(choice)
        ChoiceSelector(
            label = null,
            choices = choice.choices.orEmpty().map { it.value.text to it.label },
            selection = if (shown != choice.value) shown?.text else provider?.id ?: LIVE_VOICE_OFF,
        ) { id ->
            val wanted = providers.firstOrNull { it.id == id }
            // Without its key it can't be picked: adding the key picks it.
            if (wanted != null && !wanted.hasKey) open(SettingsPath.LiveVoiceKey(wanted.id))
            else model.change(choice, JsonPrimitive(id))
        }
        model.refusal(choice.key)?.let { Said(it, isProblem = true) }
    }

    if (provider != null) LiveVoiceSound(view, provider, accent ?: brand.ai, model, api, open, openLanguage)

    Spacer(Modifier.height(10.dp))
    providers.filter { it.hasKey }.forEach { SettingsRow("${it.company} key", "On your computer") { open(SettingsPath.LiveVoiceKey(it.id)) } }
}

/** How the one he talks with sounds. */
@Composable
private fun LiveVoiceSound(
    view: SettingsView,
    provider: LiveVoiceProvider,
    accent: Color,
    model: SettingsModel,
    api: () -> LifeAPI?,
    open: (SettingsPath) -> Unit,
    openLanguage: (Setting) -> Unit,
) {
    var voices by remember(view.readFrom, provider.id) { mutableStateOf(LiveVoiceCache.get(view.readFrom, provider.id)) }
    LaunchedEffect(view.readFrom, provider.id) {
        val current = api() ?: return@LaunchedEffect
        // The row keeps no name until they load.
        val fresh = try {
            withContext(Dispatchers.IO) { current.readLiveVoiceVoices() }
        } catch (_: LifeError) {
            return@LaunchedEffect
        }
        LiveVoiceCache.put(view.readFrom, provider.id, fresh)
        voices = fresh
    }

    @Composable
    fun refusal(setting: Setting) {
        model.refusal(setting.key)?.let { Said(it, isProblem = true) }
    }

    view.setting(provider.settingKey("voice"))?.let { voice ->
        SettingsRow("Voice", voiceDisplayName(voices, model.shown(voice)?.text)) {
            LiveVoiceCache.clearFilter(provider.id)
            open(SettingsPath.LiveVoiceVoices)
        }
        refusal(voice)
    }
    view.setting(provider.settingKey("language"))?.let { language ->
        SettingsRow("Language", language.now(model.shown(language))) { openLanguage(language) }
        refusal(language)
    }
    view.setting(provider.settingKey("speed"))?.let { speed ->
        SettingsHeading("Speed")
        ChoiceSelector(null, speed.choices.orEmpty().map { it.value to it.label }, model.shown(speed)) { model.change(speed, it) }
        refusal(speed)
    }
    view.setting(provider.settingKey("softTicks"))?.let { ticks ->
        val shown = model.shown(ticks)
        AccentSwitchRow(
            title = "Soft ticks",
            isOn = shown?.isOn == true,
            isEnabled = shown != null && ticks.isKnown(shown),
            accent = accent,
            onToggle = { model.change(ticks, JsonPrimitive(it)) },
        )
        ticks.caption?.let { Said(it) }
        refusal(ticks)
    }
}

/** One provider's key: added, replaced or removed on his computer. It is in the field alone, gone as it is sent and with
 * the page: `rememberTextFieldState` would put it in the saved state. `change` gives why it wasn't, null once it was. */
@Composable
internal fun LiveVoiceKeyRows(
    provider: LiveVoiceProvider,
    isOutOfReach: Boolean,
    change: suspend (key: String?) -> String?,
    close: () -> Unit,
) {
    val openLink = LocalOpenLink.current
    val scope = rememberCoroutineScope()
    val autofill = LocalAutofillManager.current
    var key by remember { mutableStateOf(TextFieldState()) }
    var problem by remember { mutableStateOf<String?>(null) }
    var isBusy by remember { mutableStateOf(false) }
    var isReplacing by remember { mutableStateOf(false) }
    var isRemoving by remember { mutableStateOf(false) }

    fun send(next: String?) {
        if (isBusy || isOutOfReach) return
        isBusy = true
        problem = null
        scope.launch {
            try {
                problem = change(next)
                if (problem == null) close()
            } finally {
                isBusy = false
            }
        }
    }
    fun save() {
        val pasted = key.text.trim().toString()
        if (isBusy || isOutOfReach) return
        if (pasted.isEmpty()) {
            problem = "Paste the key first."
            return
        }
        autofill?.cancel()
        key = TextFieldState()
        send(pasted)
    }

    @Composable
    fun button(words: String, isPrimary: Boolean = false, onClick: () -> Unit) =
        Pill(words, isPrimary, Modifier.inset.padding(vertical = 4.dp), onClick = onClick)

    val isAdding = !provider.hasKey || isReplacing
    Said(
        if (isAdding) {
            "${provider.name} runs on your own ${provider.company} account, which bills you. " +
                "While you talk, ${provider.company} hears you and gets recent messages from your Life chat."
        } else "It’s kept on your computer and used only while you talk.",
        isLarge = true,
    )
    problem?.let { Said(it, isProblem = true) }
    when {
        isBusy -> Said("One moment…")
        isOutOfReach -> Said("This needs your computer.")
        isAdding -> {
            OutOfRecents()
            OutOfPasswordManager(listOf(key))
            SecureTextField(
                key, Modifier.fillMaxWidth().inset.padding(vertical = 4.dp), label = { Text("${provider.company} key") },
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
                onKeyboardAction = { save() }, shape = RoundedCornerShape(Brand.panel), colors = fieldColors(),
            )
            button("Save", isPrimary = true) { save() }
            button("Get a key from ${provider.company}") { openLink(provider.keyPage) }
        }
        else -> {
            button("Replace") { isReplacing = true }
            button("Remove") { isRemoving = true }
        }
    }
    if (isRemoving) AreYouSure(
        "Remove your ${provider.company} key?", "You can’t talk with ${provider.name} until you add one again.", "Remove", isDestructive = true,
    ) { isYes ->
        isRemoving = false
        if (isYes) send(null)
    }
}

/** Thirteen still bars of a voice, on the accent of the one he talks with. */
@Composable
private fun LiveVoiceWaveCard(accent: Color) = HeroCard(accent) {
    Row(
        Modifier.height(56.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        for (fromMiddle in -6..6) {
            val height = 10f + 22f * exp(-(fromMiddle * fromMiddle) / 9.0).toFloat()
            Box(Modifier.width(6.dp).height(height.dp).clip(CircleShape).background(accent))
        }
    }
}

private const val LIVE_VOICE_OFF = "off"

/** In-memory cache of loaded voices per `(pairingId, provider)` so the Voice row shows the name and the voice picker opens immediately. */
internal object LiveVoiceCache {
    private val cache = mutableMapOf<Pair<String, String>, List<LiveVoiceVoice>>()
    private val filters = mutableStateMapOf<String, VoiceFilter>()
    @Volatile private var activeSampleStopper: (() -> Unit)? = null

    fun get(pairingId: String, providerId: String): List<LiveVoiceVoice>? = synchronized(cache) { cache[pairingId to providerId] }
    fun put(pairingId: String, providerId: String, voices: List<LiveVoiceVoice>) = synchronized(cache) { cache[pairingId to providerId] = voices }
    fun filterOf(providerId: String): VoiceFilter? = filters[providerId]
    fun setFilter(providerId: String, filter: VoiceFilter) { filters[providerId] = filter }
    fun clearFilter(providerId: String) { filters.remove(providerId) }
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

/** The languages the picker filters by, how many voices each has, and a tick on the chosen one. */
@Composable
internal fun LiveVoiceLanguageRows(
    options: List<VoiceLanguageOption>,
    selectedCode: String?,
    padding: PaddingValues,
    onPick: (String?) -> Unit,
) {
    val brand = Brand.current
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

@Composable
internal fun LiveVoicePickerBody(
    view: SettingsView,
    providerId: String,
    model: SettingsModel,
    api: () -> LifeAPI?,
    contentPadding: PaddingValues,
    /** A live conversation is on; playing a sample ends it, or it would hear the sample as his words. */
    isTalking: Boolean,
    onEndTalk: () -> Unit,
    onOpenLanguages: (List<VoiceLanguageOption>, String?) -> Unit,
) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val isDark = isSystemInDarkTheme()
    val provider = view.liveVoice.firstOrNull { it.id == providerId }
    val accent = provider?.accent?.resolveArgb(isDark)?.let(::Color) ?: brand.ai
    val setting = provider?.let { view.setting(it.settingKey("voice")) }
    val selectedId = setting?.let(model::shown)?.text
    val listState = rememberLazyListState()

    var voices by remember(view.readFrom, providerId) {
        mutableStateOf(LiveVoiceCache.get(view.readFrom, providerId))
    }
    var loadError by remember(providerId) { mutableStateOf<String?>(null) }
    val sample = remember(scope) { SamplePlayer(scope) }

    fun togglePlay(voice: LiveVoiceVoice) {
        val current = api() ?: return
        if (isTalking) onEndTalk()
        sample.toggle(voice.id) { withContext(Dispatchers.IO) { current.readLiveVoiceSample(voice.id) } }
    }

    DisposableEffect(Unit) {
        val stopper: () -> Unit = { scope.launch(Dispatchers.Main.immediate) { sample.stop() } }
        LiveVoiceCache.registerSampleStopper(stopper)
        onDispose {
            LiveVoiceCache.clearSampleStopper(stopper)
            sample.stop()
        }
    }

    LaunchedEffect(view.readFrom, providerId) {
        val current = api()
        if (current == null) {
            if (voices == null) loadError = "Not paired with Life."
            return@LaunchedEffect
        }
        loadError = null
        try {
            val fresh = withContext(Dispatchers.IO) { current.readLiveVoiceVoices() }
            LiveVoiceCache.put(view.readFrom, providerId, fresh)
            voices = fresh
        } catch (e: LifeError) {
            if (voices == null) loadError = e.reason
        }
    }

    val allVoices = voices
    // Seed initial language once voices arrive: chosen voice's language, else Any language.
    LaunchedEffect(allVoices != null, providerId) {
        if (allVoices != null && LiveVoiceCache.filterOf(providerId) == null) {
            LiveVoiceCache.setFilter(providerId, VoiceFilter(language = initialLanguageFor(allVoices, selectedId)))
        }
    }
    val filter = LiveVoiceCache.filterOf(providerId)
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
                    if (isTalking) {
                        BasicText(
                            "You’ll hear a new voice the next time you talk. Playing a sample ends this conversation.",
                            Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                            style = small(brand.muted),
                        )
                    }
                    // One language is no choice.
                    if (languageOptions.size > 1) VoiceLanguageButton(
                        languageName = languageDisplayName(filter.language, displayLocale),
                        countLabel = voiceCountLabel(filteredVoices.size),
                        onClick = { onOpenLanguages(languageOptions, filter.language) },
                    )

                    if (chips.isNotEmpty()) LazyRow(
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
                                    LiveVoiceCache.setFilter(providerId, next)
                                },
                            )
                        }
                    }

                    sample.problem?.let { Said(it, isProblem = true) }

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
                                if (filter.language == null) "No voice like that" else "No voice like that in ${languageDisplayName(filter.language, displayLocale)}",
                                style = body(brand.muted).copy(textAlign = TextAlign.Center),
                            )
                            if (filter.hasActiveChips) {
                                Pill("Clear filters", primary = false) {
                                    LiveVoiceCache.setFilter(providerId, filter.clearChips())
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
                                val isPlaying = sample.playingId == voice.id
                                val isLoading = sample.loadingId == voice.id
                                val subtitle = remember(voice) { voiceSubtitle(voice) }
                                VoicePickerRow(
                                    modifier = if (isReducedMotion) Modifier else Modifier.animateItem(),
                                    voice = voice,
                                    subtitle = subtitle,
                                    isSelected = isSelected,
                                    isPlaying = isPlaying,
                                    isLoading = isLoading,
                                    accent = accent,
                                    onPlayToggle = { togglePlay(voice) },
                                    onSelect = {
                                        if (setting != null && !isSelected) {
                                            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                            model.change(setting, JsonPrimitive(voice.id))
                                        }
                                        togglePlay(voice)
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
    val fill by animateColorAsState(if (isSelected) accent.copy(alpha = 0.4f) else brand.card, label = "voiceChip")
    Box(
        Modifier
            .clip(CircleShape)
            .background(fill)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { selected = isSelected }
            .heightIn(min = MIN_TOUCH_TARGET_DP.dp)
            .padding(horizontal = 18.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        BasicText(
            label,
            style = small(brand.ink).copy(fontWeight = FontWeight.Medium),
            maxLines = 1,
        )
    }
}

/** One voice row: play button kept separate for TalkBack, and the voice details + selection merged as one tappable item. */
@Composable
private fun VoicePickerRow(
    modifier: Modifier,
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
        modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        SamplePlayButton(voice.name, isPlaying, isLoading, accent, onPlayToggle)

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
