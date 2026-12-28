package com.ericedouard.life.settings.phone

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.ChoiceSelector
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.changeSettings
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.text
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.signin.OutOfRecents
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.small
import com.ericedouard.life.voice.NewVoice
import com.ericedouard.life.voice.NewVoiceClip
import com.ericedouard.life.voice.NewVoices
import com.ericedouard.life.voice.NewVoicesAPI
import java.time.Instant
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/** Whose voices the pendant keeps (`voice.keptVoices`). */
enum class KeptVoices(val wire: String, val label: String) {
    Everyone("everyone", "Everyone"),
    MyConversations("my_conversations", "My conversations");

    companion object {
        fun of(value: JsonElement?): KeptVoices? = of(value?.text)
        fun of(wire: String?): KeptVoices? = entries.firstOrNull { it.wire == wire }
    }
}

/** Whether audio stays beside the words (`voice.keptAudio`). */
enum class KeptAudio(val wire: String, val label: String, val rowLabel: String) {
    AudioAndWords("audio_and_words", "Audio and words", "audio and words"),
    Words("words", "Words only", "words only");

    companion object {
        fun of(value: JsonElement?): KeptAudio? = of(value?.text)
        fun of(wire: String?): KeptAudio? = entries.firstOrNull { it.wire == wire }
    }
}

/** What the computer lacks to keep only the owner's conversations (`read_settings.myConversationsNeeds`). */
enum class MyConversationsNeeds(val wire: String) {
    Nothing("nothing"),
    LocalSpeech("local_speech"),
    OwnerVoice("owner_voice");

    val note: String?
        get() = when (this) {
            Nothing -> null
            LocalSpeech -> "Your computer can’t tell voices apart, so Life can’t know which conversations are yours."
            OwnerVoice -> "Life needs to know your voice first."
        }

    companion object {
        fun of(wire: String?): MyConversationsNeeds? = entries.firstOrNull { it.wire == wire }
    }
}

/** Combined Recording privacy choice and its exact copy and strictness rules (`docs/design/2026-12-28-recording-privacy/build.md`). */
data class RecordingPrivacyChoice(
    val voices: KeptVoices,
    val audio: KeptAudio,
) {
    val rowSummary: String get() = "${voices.label}, ${audio.rowLabel}"

    val voicesLine: String
        get() = when (voices) {
            KeptVoices.Everyone -> "Everything the pendant hears."
            KeptVoices.MyConversations -> "Any conversation you take part in."
        }

    val audioLine: String
        get() = when (audio) {
            KeptAudio.AudioAndWords -> "Audio stays, so you can listen again."
            KeptAudio.Words -> "Audio is deleted once the words are clear. You can’t listen again."
        }

    val summaryLine: String get() = "$voicesLine $audioLine"

    val onboardingAudioLine: String
        get() = when (audio) {
            KeptAudio.AudioAndWords -> "Listen again anytime"
            KeptAudio.Words -> "Deleted once the words are clear"
        }

    /** True when either axis keeps less than `saved` (staged behind "Use this setting", empties playback cache on save). */
    fun keepsLessThan(saved: RecordingPrivacyChoice): Boolean =
        (voices == KeptVoices.MyConversations && saved.voices == KeptVoices.Everyone) ||
            (audio == KeptAudio.Words && saved.audio == KeptAudio.AudioAndWords)

    val isEverythingKept: Boolean get() = voices == KeptVoices.Everyone && audio == KeptAudio.AudioAndWords

    /** Builds the `change_setting` map: only changed keys when `saved` is given, or both keys when `saved == null` (onboarding). */
    fun changesFrom(saved: RecordingPrivacyChoice?): Map<String, JsonElement> = buildMap {
        if (saved == null || voices != saved.voices) put(SettingsMap.KEPT_VOICES, JsonPrimitive(voices.wire))
        if (saved == null || audio != saved.audio) put(SettingsMap.KEPT_AUDIO, JsonPrimitive(audio.wire))
    }

    companion object {
        val EVERYTHING_KEPT = RecordingPrivacyChoice(KeptVoices.Everyone, KeptAudio.AudioAndWords)
        val ONBOARDING_DEFAULT = RecordingPrivacyChoice(KeptVoices.MyConversations, KeptAudio.AudioAndWords)
    }
}

/** Current Recording privacy choice from `view`; null while either setting is missing, unavailable, or unknown. */
internal fun currentRecordingPrivacy(
    view: SettingsView?,
    shown: (Setting) -> JsonElement?,
): RecordingPrivacyChoice? {
    val voicesSetting = view?.setting(SettingsMap.KEPT_VOICES) ?: return null
    val audioSetting = view.setting(SettingsMap.KEPT_AUDIO) ?: return null
    val shownVoices = shown(voicesSetting)?.takeIf(voicesSetting::isKnown) ?: return null
    val shownAudio = shown(audioSetting)?.takeIf(audioSetting::isKnown) ?: return null
    val voices = KeptVoices.of(shownVoices) ?: return null
    val audio = KeptAudio.of(shownAudio) ?: return null
    return RecordingPrivacyChoice(voices, audio)
}

/** Second line of Settings › Pendant › Recording privacy: `"Unknown"` while either setting is `isUnavailable` or unread. */
internal fun recordingPrivacyRowDetail(
    view: SettingsView,
    shown: (Setting) -> JsonElement?,
): String {
    val choice = currentRecordingPrivacy(view, shown) ?: return "Unknown"
    return choice.rowSummary
}

/** True only when `voice.keptVoices` is known and set to `"my_conversations"`. Never triggers `/new-voices` in unchanged mode. */
internal fun isMyConversationsChosen(
    view: SettingsView?,
    shown: (Setting) -> JsonElement?,
): Boolean {
    val setting = view?.setting(SettingsMap.KEPT_VOICES) ?: return false
    val value = shown(setting)?.takeIf(setting::isKnown) ?: return false
    return KeptVoices.of(value) == KeptVoices.MyConversations
}

/** True when either Recording privacy setting differs from its default (`everyone`, `audio_and_words`). */
internal fun hasCustomRecordingPrivacy(view: SettingsView?): Boolean {
    val voices = view?.setting(SettingsMap.KEPT_VOICES)
    val audio = view?.setting(SettingsMap.KEPT_AUDIO)
    if (voices == null || audio == null) return false
    if (voices.isUnavailable || audio.isUnavailable) return false
    return voices.isChanged || audio.isChanged ||
        KeptVoices.of(voices.value) != KeptVoices.Everyone ||
        KeptAudio.of(audio.value) != KeptAudio.AudioAndWords
}

/** Settings › Pendant › Recording privacy page. */
@Composable
internal fun RecordingPrivacyRows(app: App, view: SettingsView) {
    val model = app.store.settingsModel
    val scope = rememberCoroutineScope()
    val voicesSetting = view.setting(SettingsMap.KEPT_VOICES)
    val audioSetting = view.setting(SettingsMap.KEPT_AUDIO)
    val lastRead = currentRecordingPrivacy(view, model::shown)
    // What Life took when the settings couldn't be read again after it, until they are.
    var taken by remember(lastRead, model.landed) { mutableStateOf<RecordingPrivacyChoice?>(null) }
    val saved = taken ?: lastRead
    if (voicesSetting == null || audioSetting == null || saved == null) {
        val isVoiceDown = voicesSetting?.isVoiceUnavailable == true || audioSetting?.isVoiceUnavailable == true
        Said(if (isVoiceDown) Setting.VOICE_UNAVAILABLE else Setting.CANT_TELL)
        TryAgain(app, "Check again")
        return
    }

    var draft by remember(saved) { mutableStateOf<RecordingPrivacyChoice?>(null) }
    var isSaving by remember { mutableStateOf(false) }
    var refusal by remember(saved) { mutableStateOf<String?>(null) }
    val picked = draft ?: saved
    val needs = view.myConversationsNeeds

    fun saveChoice(target: RecordingPrivacyChoice, keepsLess: Boolean) {
        val changes = target.changesFrom(saved)
        if (changes.isEmpty() || isSaving) return
        isSaving = true
        refusal = null
        scope.launch {
            val outcome = model.changeTogether { api ->
                api.changeSettings(changes, confirmed = true)
            }
            isSaving = false
            if (outcome == null) return@launch
            val (result, read) = outcome
            result.fold(
                onSuccess = {
                    draft = null
                    if (read == null) taken = target
                    if (keepsLess) app.store.clearClipCache()
                    if (target.voices == KeptVoices.Everyone) app.newVoices.forget()
                },
                onFailure = { error ->
                    refusal = (error as? LifeError)?.reason ?: error.message ?: "Couldn’t save this setting."
                },
            )
        }
    }

    fun pick(next: RecordingPrivacyChoice) {
        if (isSaving) return
        refusal = null
        if (next == saved) {
            draft = null
            return
        }
        if (next.keepsLessThan(saved)) {
            draft = next
        } else {
            draft = null
            saveChoice(next, keepsLess = false)
        }
    }

    RecordingPrivacyExample(
        voices = picked.voices,
        audio = picked.audio,
        modifier = Modifier.inset.padding(vertical = 8.dp),
    )

    SettingsHeading("Whose voices are kept?")
    ChoiceSelector(
        label = "Whose voices are kept?",
        choices = KeptVoices.entries.map { it to it.label },
        selection = picked.voices,
        isEnabled = !isSaving,
        disabled = if (needs == MyConversationsNeeds.LocalSpeech) setOf(KeptVoices.MyConversations) else emptySet(),
    ) { chosen ->
        if (chosen == KeptVoices.MyConversations && needs == MyConversationsNeeds.OwnerVoice) {
            app.openSettings(SettingsOpening(listOf(SettingsPath.VoiceRecognition)))
        } else {
            pick(picked.copy(voices = chosen))
        }
    }
    needs?.note?.let { Said(it) }

    SettingsHeading("What is kept?")
    ChoiceSelector(
        label = "What is kept?",
        choices = KeptAudio.entries.map { it to it.label },
        selection = picked.audio,
        isEnabled = !isSaving,
    ) { chosen ->
        pick(picked.copy(audio = chosen))
    }

    Said(picked.summaryLine)

    if (picked != saved && picked.keepsLessThan(saved)) {
        Said("Counts for new recordings. Earlier ones stay.")
        Pill(
            if (isSaving) "Saving…" else "Use this setting",
            primary = true,
            Modifier.inset.padding(vertical = 4.dp),
        ) {
            saveChoice(picked, keepsLess = true)
        }
    }

    (refusal ?: model.refusal(SettingsMap.KEPT_VOICES) ?: model.refusal(SettingsMap.KEPT_AUDIO))?.let {
        Said(it, isProblem = true)
    }
}

/**
 * Interactive example shared by Settings › Pendant › Recording privacy and Onboarding (`index.html`).
 * Two conversations: "Lunch with Nadia" (You, Nadia, Someone) and "People talking near you" (Someone).
 * Under "My conversations" the second one goes and says "Deleted". Under "Words only" the sound waves go.
 */
@Composable
internal fun RecordingPrivacyExample(
    voices: KeptVoices,
    audio: KeptAudio,
    modifier: Modifier = Modifier,
) {
    val brand = Brand.current
    val keepOther = voices == KeptVoices.Everyone
    val keepAudio = audio == KeptAudio.AudioAndWords
    val reducedMotion = isReducedMotion
    val spoken = buildString {
        append("Example. Lunch with Nadia is kept")
        if (!keepAudio) append(" as words only")
        append(". People talking near you is ")
        append(if (keepOther) "kept" else "deleted")
        append(".")
    }
    Column(
        modifier
            .fillMaxWidth()
            .clearAndSetSemantics { contentDescription = spoken },
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(18.dp))
                .background(brand.card)
                .padding(horizontal = 15.dp, vertical = 13.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            BasicText("Lunch with Nadia", style = small(brand.muted))
            ExampleLine("You", "Shall we eat outside?", isStranger = false, showWave = keepAudio, seed = 1)
            ExampleLine("Nadia", "I’ll bring the bread.", isStranger = false, showWave = keepAudio, seed = 2)
            ExampleLine("Someone", "Table for four?", isStranger = true, showWave = keepAudio, seed = 4)
        }
        Column(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(18.dp))
                .background(brand.card)
                .padding(horizontal = 15.dp, vertical = 13.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            BasicText("People talking near you", style = small(brand.muted))
            AnimatedVisibility(
                visible = keepOther,
                enter = if (reducedMotion) fadeIn(snap()) else fadeIn(tween(350)) + expandVertically(tween(400)),
                exit = if (reducedMotion) fadeOut(snap()) else fadeOut(tween(300)) + shrinkVertically(tween(400)),
            ) {
                ExampleLine("Someone", "Is this seat taken?", isStranger = true, showWave = keepAudio, seed = 5)
            }
            AnimatedVisibility(
                visible = !keepOther,
                enter = if (reducedMotion) fadeIn(snap()) else fadeIn(tween(350)),
                exit = if (reducedMotion) fadeOut(snap()) else fadeOut(tween(250)),
            ) {
                BasicText("Deleted", style = small(brand.muted))
            }
        }
    }
}

@Composable
private fun ExampleLine(
    speaker: String,
    words: String,
    isStranger: Boolean,
    showWave: Boolean,
    seed: Int,
) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            BasicText(
                speaker,
                style = small(if (isStranger) brand.muted else brand.ink).copy(
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                ),
            )
            BasicText(words, style = body(brand.ink).copy(fontSize = 15.sp, lineHeight = 20.sp))
        }
        ExampleWave(seed = seed, isLit = showWave)
    }
}

@Composable
private fun ExampleWave(seed: Int, isLit: Boolean) {
    val brand = Brand.current
    val reducedMotion = isReducedMotion
    val base = remember { listOf(8, 18, 26, 13, 22, 10, 16, 7) }
    val barAlpha by animateFloatAsState(
        targetValue = if (isLit) 1f else 0.22f,
        animationSpec = if (reducedMotion) snap() else tween(380),
        label = "waveAlpha",
    )
    Row(
        Modifier.width(56.dp).height(26.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp, Alignment.End),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        base.forEachIndexed { index, raw ->
            val targetDp = if (isLit) maxOf(5, (raw * (seed + (index % 3) + 3)) % 27).dp else 3.dp
            val height by animateDpAsState(
                targetValue = targetDp,
                animationSpec = if (reducedMotion) snap() else tween(380),
                label = "waveBar$index",
            )
            Box(
                Modifier
                    .width(3.dp)
                    .height(height)
                    .alpha(barAlpha)
                    .clip(RoundedCornerShape(2.dp))
                    .background(brand.ink),
            )
        }
    }
}

/**
 * Settings › Pendant › New voices page (`build.md` §2).
 * Clips and words live strictly in local composition memory while this page is open: never on disk, cache, logs,
 * search, or agent context. Uses `PageFrame` directly with no `AskForChange` composer.
 */
@Composable
internal fun NewVoicesContent(app: App) {
    val model = app.store.settingsModel
    val newVoices = app.newVoices
    val player = app.store.playback
    val scope = rememberCoroutineScope()
    val voicePairingId by app.store.voicePairingIdFlow.collectAsStateWithLifecycle()

    var openedId by remember(voicePairingId) { mutableStateOf<String?>(null) }
    var openedClip by remember(voicePairingId) { mutableStateOf<NewVoiceClip?>(null) }
    var isLoadingClip by remember(voicePairingId) { mutableStateOf(false) }
    var clipProblem by remember(voicePairingId) { mutableStateOf<String?>(null) }
    var busyId by remember(voicePairingId) { mutableStateOf<String?>(null) }
    var confirmingDelete by remember(voicePairingId) { mutableStateOf<NewVoice?>(null) }

    fun closeOpened() {
        openedId?.let { player.stopIf(newVoicePlayId(it)) }
        openedId = null
        openedClip = null
        isLoadingClip = false
        clipProblem = null
    }

    // A waiting voice's words never stay in the picture among the recent apps.
    if (openedId != null) OutOfRecents()

    // Drop any loaded clip and stop audio immediately when leaving the page or changing pairing.
    DisposableEffect(voicePairingId) {
        onDispose {
            openedId?.let { player.stopIf(newVoicePlayId(it)) }
            openedClip = null
        }
    }

    WhileInFront {
        model.refresh()
        if (isMyConversationsChosen(model.view, model::shown)) {
            newVoices.refresh()
        }
    }
    LaunchedEffect(voicePairingId) {
        if (voicePairingId != null) {
            model.refresh()
            if (isMyConversationsChosen(model.view, model::shown)) {
                newVoices.refresh()
            }
        }
    }

    fun openVoice(voice: NewVoice) {
        if (openedId == voice.id) {
            closeOpened()
            return
        }
        closeOpened()
        openedId = voice.id
        isLoadingClip = true
        clipProblem = null
        val pairingAtStart = voicePairingId
        scope.launch {
            val api = app.store.newVoices()
            if (api == null) {
                if (openedId == voice.id) {
                    isLoadingClip = false
                    clipProblem = LifeError.NotPaired.reason
                }
                return@launch
            }
            try {
                when (val res = api.clip(voice.id)) {
                    is NewVoicesAPI.ClipResult.Loaded -> {
                        if (openedId == voice.id && voicePairingId == pairingAtStart) {
                            openedClip = res.clip
                            isLoadingClip = false
                        }
                    }
                    NewVoicesAPI.ClipResult.Gone -> {
                        if (voicePairingId == pairingAtStart) {
                            if (openedId == voice.id) closeOpened()
                            newVoices.remove(voice.id)
                        }
                    }
                }
            } catch (e: LifeError) {
                if (openedId == voice.id && voicePairingId == pairingAtStart) {
                    isLoadingClip = false
                    clipProblem = e.reason
                }
            }
        }
    }

    fun answerVoice(voice: NewVoice, keep: Boolean) {
        if (busyId != null) return
        player.stopIf(newVoicePlayId(voice.id))
        busyId = voice.id
        clipProblem = null
        val pairingAtStart = voicePairingId
        scope.launch {
            val api = app.store.newVoices()
            if (api == null) {
                if (busyId == voice.id) {
                    busyId = null
                    clipProblem = LifeError.NotPaired.reason
                }
                return@launch
            }
            try {
                // Both 204 (Done) and 404 (Gone) mean it waits no more: remove without error.
                if (keep) api.keep(voice.id) else api.deleteNow(voice.id)
                if (voicePairingId == pairingAtStart) {
                    if (openedId == voice.id) closeOpened()
                    newVoices.remove(voice.id)
                }
            } catch (e: LifeError) {
                if (voicePairingId == pairingAtStart) {
                    clipProblem = e.reason
                }
            } finally {
                if (busyId == voice.id) busyId = null
            }
        }
    }

    PageFrame(app, "New voices") { padding ->
        SettingsColumn(padding) {
            val list = newVoices.voices
            val problem = newVoices.problem
            val now = remember(list) { Instant.now() }
            when {
                list == null && problem != null -> {
                    Said(problem, isProblem = true)
                    Pill("Try again", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                        scope.launch { newVoices.refresh() }
                    }
                }
                list == null && model.view != null && !isMyConversationsChosen(model.view, model::shown) -> Said(
                    "None waiting. Voices from conversations without you show here for 24 hours.",
                    isLarge = true,
                )
                list == null -> Said("One moment")
                list.isEmpty() -> Said(
                    "None waiting. Voices from conversations without you show here for 24 hours.",
                    isLarge = true,
                )
                else -> {
                    for (voice in list) {
                        val whenLine = NewVoices.formatWhen(voice.startedAt, now)
                        val deletedLine = NewVoices.formatDeletedAt(voice.deletedAt, now)
                        if (openedId == voice.id) {
                            OpenedNewVoiceCard(
                                voice = voice,
                                whenLine = whenLine,
                                deletedLine = deletedLine,
                                clip = openedClip,
                                isLoading = isLoadingClip,
                                isBusy = busyId == voice.id,
                                isPlaying = player.playingID == newVoicePlayId(voice.id) && player.isPlaying,
                                problem = clipProblem,
                                onPlayToggle = {
                                    val clip = openedClip ?: return@OpenedNewVoiceCard
                                    val playId = newVoicePlayId(voice.id)
                                    if (player.playingID == playId && player.isPlaying) {
                                        player.stopIf(playId)
                                    } else {
                                        scope.launch { player.playBytes(playId, clip.audio) }
                                    }
                                },
                                onKeep = { answerVoice(voice, keep = true) },
                                onDeleteNow = { confirmingDelete = voice },
                            )
                        } else {
                            val subtitle = if (voice.isUnheard) {
                                "Life couldn’t check these voices yet.\n$deletedLine"
                            } else {
                                deletedLine
                            }
                            PlainRow(
                                title = whenLine,
                                detail = subtitle,
                                modifier = Modifier.clickable(role = Role.Button) { openVoice(voice) },
                                isFlagged = voice.isUnheard,
                            )
                        }
                    }
                }
            }
        }
    }

    confirmingDelete?.let { target ->
        AreYouSure(
            title = "Delete now?",
            message = "This can’t be undone.",
            action = "Delete now",
            isDestructive = true,
        ) { isYes ->
            confirmingDelete = null
            if (isYes) answerVoice(target, keep = false)
        }
    }
}

private fun newVoicePlayId(id: String): String = "new-voice-$id"

@Composable
private fun OpenedNewVoiceCard(
    voice: NewVoice,
    whenLine: String,
    deletedLine: String,
    clip: NewVoiceClip?,
    isLoading: Boolean,
    isBusy: Boolean,
    isPlaying: Boolean,
    problem: String?,
    onPlayToggle: () -> Unit,
    onKeep: () -> Unit,
    onDeleteNow: () -> Unit,
) {
    val brand = Brand.current
    Column(
        Modifier
            .fillMaxWidth()
            .inset
            .padding(vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(22.dp))
                .background(brand.card)
                .padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                BasicText("Who is this?", Modifier.semantics { heading() }, style = heading(brand.ink))
                BasicText(whenLine, style = small(brand.muted))
                if (voice.isUnheard) {
                    BasicText("Life couldn’t check these voices yet.", style = small(brand.flag))
                }
                BasicText(deletedLine, style = small(brand.muted))
            }

            if (isLoading) {
                Box(Modifier.fillMaxWidth().padding(vertical = 12.dp), Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(22.dp), color = brand.muted, strokeWidth = 2.dp)
                }
            } else if (clip != null) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        Modifier
                            .size(48.dp)
                            .clip(CircleShape)
                            .background(brand.tint)
                            .clickable(enabled = !isBusy, role = Role.Button, onClick = onPlayToggle)
                            .semantics { contentDescription = if (isPlaying) "Stop" else "Play" },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            painterResource(if (isPlaying) R.drawable.ic_pause else R.drawable.ic_play),
                            contentDescription = null,
                            modifier = Modifier.size(20.dp),
                            tint = brand.ink,
                        )
                    }
                    clip.words?.takeIf { it.isNotBlank() }?.let { words ->
                        BasicText("“$words”", Modifier.weight(1f), style = body(brand.ink))
                    }
                }
            }

            if (isLargeText) {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Pill(if (isBusy) "Saving…" else "Keep", primary = true, Modifier.fillMaxWidth()) {
                        if (!isBusy) onKeep()
                    }
                    Pill("Delete now", primary = false, Modifier.fillMaxWidth()) {
                        if (!isBusy) onDeleteNow()
                    }
                }
            } else {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Pill(if (isBusy) "Saving…" else "Keep", primary = true, Modifier.weight(1f)) {
                        if (!isBusy) onKeep()
                    }
                    Pill("Delete now", primary = false, Modifier.weight(1f)) {
                        if (!isBusy) onDeleteNow()
                    }
                }
            }

            problem?.let { BasicText(it, style = small(brand.flag)) }
        }
        BasicText(
            "Until then, Life doesn’t use what they said.",
            Modifier.padding(horizontal = 2.dp),
            style = small(brand.muted),
        )
    }
}
