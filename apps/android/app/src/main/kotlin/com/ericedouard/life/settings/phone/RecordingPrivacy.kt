package com.ericedouard.life.settings.phone

import com.ericedouard.life.settings.MyConversationsNeeds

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
import androidx.compose.foundation.layout.PaddingValues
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
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.ChoiceSelector
import com.ericedouard.life.settings.KeptAudio
import com.ericedouard.life.settings.KeptVoices
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.RecordingPrivacyChoice
import com.ericedouard.life.settings.RecordingPrivacyExample
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.changeSettings
import com.ericedouard.life.settings.currentRecordingPrivacy
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isMyConversationsChosen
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
import com.ericedouard.life.voice.PlaybackStore
import java.time.Instant
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/** Settings › Pendant › Recording privacy page. */
@Composable
internal fun RecordingPrivacyRows(
    view: SettingsView,
    model: SettingsModel,
    newVoices: NewVoices,
    clearClipCache: () -> Unit,
    teachVoice: () -> Unit,
    tryAgain: @Composable () -> Unit,
) {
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
        tryAgain()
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
                    if (keepsLess) clearClipCache()
                    if (target.voices == KeptVoices.Everyone) newVoices.forget()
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
            teachVoice()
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
 * Settings › Pendant › New voices page (`build.md` §2).
 * Clips and words live strictly in local composition memory while this page is open: never on disk, cache, logs,
 * search, or agent context. Drawn in a plain `PageFrame`, with no `AskForChange` composer.
 */
@Composable
internal fun NewVoicesContent(
    model: SettingsModel,
    newVoices: NewVoices,
    player: PlaybackStore,
    voicePairingIds: StateFlow<String?>,
    server: () -> NewVoicesAPI?,
    padding: PaddingValues,
) {
    val scope = rememberCoroutineScope()
    val voicePairingId by voicePairingIds.collectAsStateWithLifecycle()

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
            val api = server()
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
            val api = server()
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
