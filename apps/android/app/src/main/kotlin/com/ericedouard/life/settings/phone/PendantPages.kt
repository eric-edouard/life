package com.ericedouard.life.settings.phone

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.pendant.LIGHT_GUIDE_TITLE
import com.ericedouard.life.pendant.LocalSyncSwitch
import com.ericedouard.life.pendant.NotOnComputer
import com.ericedouard.life.pendant.PairPendantPage
import com.ericedouard.life.pendant.PendantKind
import com.ericedouard.life.pendant.PendantLights
import com.ericedouard.life.pendant.PendantState
import com.ericedouard.life.pendant.ReplacePendantPage
import com.ericedouard.life.pendant.ReportedPendant
import com.ericedouard.life.pendant.forgetPendant
import com.ericedouard.life.pendant.pendantPlace
import com.ericedouard.life.pendant.pendantState
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.shell.ScrollingColumn
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import com.ericedouard.life.voice.ClipListenController
import com.ericedouard.life.voice.NewVoices
import com.ericedouard.life.voice.OwnerVoiceClipSession
import com.ericedouard.life.voice.OwnerVoiceClipsPage
import com.ericedouard.life.voice.OwnerVoiceStatus
import com.ericedouard.life.voice.RecordVoicePage
import com.ericedouard.life.voice.VoiceClip
import com.ericedouard.life.voice.VoiceRecognitionWords
import com.ericedouard.life.voice.VoiceRing
import com.ericedouard.life.voice.VoiceSampleMode
import com.ericedouard.life.voice.VoicesPage
import com.ericedouard.life.voice.VoicesRow
import com.ericedouard.life.voice.WakeSeeds
import com.ericedouard.life.voice.openVoiceRefs
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.LiveVoiceRow
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.RemindAgain
import com.ericedouard.life.settings.OpenUpdates
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingDetailPage
import com.ericedouard.life.settings.SettingEditorOf
import com.ericedouard.life.settings.SettingLine
import com.ericedouard.life.settings.SettingsAlert
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPathPage
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.Standing
import com.ericedouard.life.settings.StepRow
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.amount
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.lineOf
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.privacy.listed
import com.ericedouard.life.settings.text

/** Whether the pendant's `"Off"` light option is shown: developer mode on, or already off so it can be turned back on (`#5486`). */
internal fun shouldShowPendantLightOff(isDeveloper: Boolean, isOff: Boolean): Boolean = isDeveloper || isOff

/** The Pendant page's settings, the same wherever the pendant is: how it hears him, then the pendant itself. */
@Composable
internal fun PendantSettingsRows(app: App, view: SettingsView) {
    val place = pendantPlace(app)
    val openPath: (SettingsPath) -> Unit = { app.openSettings(SettingsOpening(listOf(it))) }
    if (place == ReportedPendant.Place.None) {
        if (view.liveVoice.isNotEmpty()) RowsCard { LiveVoiceRow(view, openPath) }
        return
    }
    val model = app.store.settingsModel
    val listed = view.listed(place)
    WhileInFront { app.voice.readStatus() }
    RemindAgain(app, "When it’s full", SettingsAlert.PendantFull.id)
    RowsCard {
        val isOn = view.setting(SettingsMap.HEY_LIFE)?.takeIf { it.notYet == null }?.let(model::shown)?.isOn
        val needsVoice = isOn == true && app.voice.status?.state == OwnerVoiceStatus.State.Needed
        val words = if (needsVoice) "Confirm your voice to use it" else isOn?.let { if (it) "On" else "Off" }
        SettingsRow(app, SettingsPath.OwnerVoice, "Hey Life", words, isFlagged = needsVoice)
        SettingsRow(
            app, SettingsPath.More(SettingsArea.Pendant), SettingsArea.Pendant.placeTitle,
            when (app.voice.status?.isConfirmed) {
                true -> "Knows your voice"
                false -> "Your voice isn’t confirmed"
                null -> "Your voice, names, spelling"
            },
        )
        if (listed.any { it.key in SettingsMap.recordingPrivacy }) {
            SettingsRow(app, SettingsPath.RecordingPrivacy, "Recording privacy", recordingPrivacyRowDetail(view, model::shown))
        }
        if (isMyConversationsChosen(view, model::shown)) {
            WhileInFront { app.newVoices.refresh() }
            SettingsRow(app, SettingsPath.NewVoices, "New voices", NewVoices.rowSummary(app.newVoices.voices))
        }
        LiveVoiceRow(view, openPath)
    }
    RowsCard {
        listed.firstOrNull { it.key == SettingsMap.PENDANT_LIGHT }?.let { light ->
            val isOff = view.setting(SettingsMap.PENDANT_LIGHT_OFF)?.let(model::shown)?.isOn == true
            SettingsRow(app, SettingsPath.PendantLight, "Light", if (isOff) "Off" else light.now(model.shown(light)))
        }
        val alerts = listed.filter { it.key in SettingsMap.pendantAlerts }
        if (alerts.isNotEmpty()) {
            SettingsRow("Alerts", lineOf(alerts.associateWith(model::shown))) {
                app.pages.open(SettingDetailPage("Pendant alerts", alerts.map { it.key }))
            }
        }
        val drawn = SettingsMap.speechToText + SettingsMap.recordingPrivacy +
            listOf(SettingsMap.PENDANT_LIGHT, SettingsMap.TRANSCRIBER, SettingsMap.HEY_LIFE, PhoneSettings.ANDROID_SYNC_ON)
        listed.filter { SettingsMap.home(it.key, it.section) == SettingsMap.Home.Page(SettingsArea.Pendant) }
            .filter { it.key !in drawn && !SettingsMap.isLiveVoice(it.key) }
            .forEach { SettingLine(app, view, it) }
        SettingsRow(LIGHT_GUIDE_TITLE) { app.pages.open(LightGuidePage) }
        SettingsRow(app, SettingsPath.PendantChange, CHANGE_PENDANT_TITLE)
    }
}

internal const val CHANGE_PENDANT_TITLE = "Change phone or pendant"

/** A new phone beside this one, another pendant for it, this pendant from another phone, or none any more. */
@Composable
internal fun PendantChange(app: App) = PageFrame(app, CHANGE_PENDANT_TITLE, under = "What is changing?") { padding ->
    val context = LocalContext.current
    val status by app.store.pendant.status.collectAsStateWithLifecycle()
    val sync = LocalSyncSwitch.current
    val isHere = pendantPlace(app) == ReportedPendant.Place.Here
    var isConfirmingForget by remember { mutableStateOf(false) }
    ScrollingColumn(padding) {
        TwoPhones(isJoined = false)
        RowsCard {
            SettingsRow(app, SettingsPath.NewPhone, "My phone", "Pair the new one with Life, then open Pendant there")
            if (isHere) {
                SettingsRow("My pendant", "Use another one with this phone") { app.pages.open(ReplacePendantPage) }
                SettingsRow("Forget this pendant", "This phone stops using it") { isConfirmingForget = true }
            } else ReportedPendant.pairHereTitle(ReportedPendant.Viewer.Android)?.let { title ->
                SettingsRow(title, "From the phone that holds it") {
                    sync.askToLook()
                    app.pages.open(PairPendantPage)
                }
            }
        }
    }
    if (isConfirmingForget) {
        val message = if (NotOnComputer.of(status, System.currentTimeMillis()).isNothing) {
            "This phone will forget your pendant. Past recordings stay on your computer."
        } else {
            "Some recordings may still be on your pendant. They reach your computer only if you pair it again."
        }
        AreYouSure("Forget pendant?", message, "Forget", isDestructive = true) { isYes ->
            isConfirmingForget = false
            if (!isYes) return@AreYouSure
            forgetPendant(context, app.store)
            app.pages.back()
            app.pages.open(PairPendantPage)
        }
    }
}

/** The pendant's lights, on a page of their own. */
private data object LightGuidePage : Page {
    @Composable override fun Content(app: App) {
        val chosen by app.store.pendant.chosen.collectAsStateWithLifecycle()
        PageFrame(app, LIGHT_GUIDE_TITLE) { padding ->
            // A pendant another phone holds: this one doesn't know its model.
            ScrollingColumn(padding) { PendantLights(if (chosen != null) app.store.pendant.kind else null) }
        }
    }
}

/** Rows read as one group, on the page's card. */
@Composable
private fun RowsCard(content: @Composable () -> Unit) =
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(Brand.current.card).padding(vertical = 4.dp)) { content() }

/** How bright the pendant's light is, on the pendant itself. */
@Composable
internal fun PendantLightRows(app: App, view: SettingsView) {
    val model = app.store.settingsModel
    val light = view.setting(SettingsMap.PENDANT_LIGHT) ?: return Said("Your computer doesn’t have this setting.")
    val offSetting = view.setting(SettingsMap.PENDANT_LIGHT_OFF)
    val offShown = offSetting?.let(model::shown)
    val isOff = offShown?.isOn == true
    val canEditOff = offSetting != null && offSetting.notYet == null && offShown != null && offSetting.isKnown(offShown)
    pendantLight(light, isOff, model.shown(light))?.let { (glow, caption) ->
        PendantPicture(glow, isSquare = app.store.pendant.kind == PendantKind.Limitless)
        caption?.let { Said(it) }
    }
    SettingEditorOf(app, view, light, isNamed = true) { next ->
        model.change(light, next)
        if (isOff && offSetting != null && canEditOff) model.change(offSetting, JsonPrimitive(false))
    }
    if (offSetting != null && canEditOff && shouldShowPendantLightOff(app.store.settings.isDeveloperShown, isOff)) {
        SwitchRow("Off", isOn = isOff) { turnOff -> model.change(offSetting, JsonPrimitive(turnOff)) }
        if (isOff) Said("No light, even while recording. People nearby can’t tell.")
    }
}

/** How bright the pendant glows, 0 to 1, and what to say of it. Null when the level isn't known. */
internal fun pendantLight(light: Setting, isOff: Boolean, shown: JsonElement?): Pair<Float, String?>? {
    if (light.notYet != null) return null
    if (isOff) return 0f to null
    val level = shown?.takeIf(light::isKnown)?.amount ?: return null
    return 0.22f + 0.78f * (level.toFloat() / 100f).coerceIn(0f, 1f) to null
}

/** The top rows of Voices and words; its other settings follow. */
@Composable
internal fun VoicesAndWordsRows(app: App, view: SettingsView) {
    WhileInFront { app.voice.readStatus() }
    SettingsRow(
        app, SettingsPath.VoiceRecognition, "Voice recognition",
        when (app.voice.status?.isConfirmed) {
            true -> "Knows your voice"
            false -> "Not confirmed"
            null -> "Can’t check your voice right now"
        },
    )
    view.listed(pendantPlace(app)).firstOrNull { it.key == SettingsMap.TRANSCRIBER }?.let { SpeechRow(app, it) }
}

@Composable
internal fun SpeechRow(app: App, setting: Setting) =
    SettingsRow(app, SettingsPath.SpeechToText, "Speech to text", SpeechPlace.now(setting, app.store.settingsModel.shown(setting)))

/** The pendant on its cord, its light as bright as `light`, 0 to 1, or in the lamp’s own colour (`led`). The words beside it say the same. */
@Composable
internal fun PendantPicture(light: Float, isSquare: Boolean = false, led: Color? = null) {
    val brand = Brand.current
    val case = brand.ink.copy(alpha = 0.22f).compositeOver(brand.page)
    Box(Modifier.fillMaxWidth().padding(vertical = 8.dp), Alignment.Center) {
        Canvas(Modifier.size(width = 108.dp, height = 216.dp)) {
            scale(size.width / 120f, size.height / 240f, pivot = Offset.Zero) {
                val cord = Path().apply {
                    moveTo(12f, 0f)
                    cubicTo(16f, 90f, 34f, 140f, 60f, 166f)
                    cubicTo(86f, 140f, 104f, 90f, 108f, 0f)
                }
                val center = Offset(60f, 180f)
                drawPath(cord, case, style = Stroke(width = 4f))
                if (led != null) drawCircle(led.copy(alpha = 0.2f), 58f, center)
                else drawCircle(brand.ink.copy(alpha = light * 0.13f), 20f + 40f * light, center)
                if (isSquare) {
                    drawRoundRect(case, Offset(24f, 144f), Size(72f, 72f), CornerRadius(20f))
                    drawRoundRect(brand.card, Offset(29f, 149f), Size(62f, 62f), CornerRadius(15f))
                } else {
                    drawCircle(case, 36f, center)
                    drawCircle(brand.card, 31f, center)
                }
                drawCircle(led ?: brand.ink.copy(alpha = light), if (led != null) 8f else 7f, center)
            }
        }
    }
}

/** Where his recordings become text, of the places this app can draw. A place Life adds later still shows as a choice. */
enum class SpeechPlace {
    Computer, SomeCloud, Cloud;

    /** Whether `other` sends more of what he says away than this. */
    fun sendsLessThan(other: SpeechPlace) = this < other

    companion object {
        /** Not set is on his computer. */
        fun of(value: JsonElement?): SpeechPlace? = when {
            value == JsonNull || value?.text == "local" -> Computer
            value?.text == "hybrid" -> SomeCloud
            value?.text == "mai" -> Cloud
            else -> null
        }

        /** The choice `shown` stands for. */
        fun choice(setting: Setting, shown: JsonElement): Setting.Choice? {
            val choices = setting.choices.orEmpty()
            return choices.firstOrNull { it.value == shown } ?: of(shown)?.let { place -> choices.firstOrNull { of(it.value) == place } }
        }

        fun now(setting: Setting, shown: JsonElement?): String? =
            if (shown == null || !setting.isKnown(shown)) null else choice(setting, shown)?.label ?: setting.now(shown)

        /** The button that sends his pick: it says who hears him once more of it leaves his computer than now. */
        fun action(now: SpeechPlace?, to: SpeechPlace?): String =
            if (to == null || to == Computer || (now != null && !now.sendsLessThan(to))) "Use this setting" else "Send to Microsoft"
    }
}

/** Where recordings are transcribed, seen before it is chosen: nothing changes until he taps the button under it. */
@Composable
internal fun SpeechToTextRows(app: App, view: SettingsView) {
    val state = pendantState(app)
    val visible = view.listed(pendantPlace(app))
    val isPaired = state == PendantState.Paired
    view.setting(SettingsMap.TRANSCRIBER)?.takeIf { it in visible }?.let { SpeechChoice(app, view, it) }
    SettingsMap.speechToText
        .filter { isPaired || it != "voice.heyLifeTranscriber" }
        .mapNotNull(view::setting)
        .filter { it in visible }
        .forEach { SettingLine(app, view, it) }
    view.setting(SettingsMap.CUSTOM_WORDS)?.takeIf { it in visible }?.let { SettingLine(app, view, it) }
    if (isPaired) {
        WhileInFront { app.voice.readStatus() }
        val speakers = visible.filter { it.key in SettingsMap.speakerNames }
        if (speakers.isNotEmpty()) {
            SettingsRow("Speaker names", lineOf(speakers.associateWith(app.store.settingsModel::shown))) {
                app.pages.open(SettingDetailPage("Speaker names", speakers.map { it.key }))
            }
        }
        SettingsRow(
            app, SettingsPath.VoiceRecognition, "Voice recognition",
            when (app.voice.status?.isConfirmed) {
                true -> "Knows your voice"
                false -> "Not confirmed"
                null -> "Can’t check your voice right now"
            },
        )
    }
}

@Composable
private fun SpeechChoice(app: App, view: SettingsView, setting: Setting) {
    val model = app.store.settingsModel
    val held = model.shown(setting)?.takeIf(setting::isKnown)
    if (held == null) {
        Said(Setting.CANT_TELL)
        TryAgain(app, "Check again")
        return
    }
    val now = SpeechPlace.choice(setting, held)?.value ?: held
    var draft by remember(setting.value) { mutableStateOf<JsonElement?>(null) }
    val picked = draft ?: now
    val place = SpeechPlace.of(picked)
    Column(Modifier.selectableGroup()) {
        setting.choices.orEmpty().forEach { ChoiceRow(it.label, it.value == picked) { draft = it.value } }
    }
    if (picked != now) {
        Pill(SpeechPlace.action(SpeechPlace.of(now), place), primary = true, Modifier.inset.padding(vertical = 4.dp)) {
            // The button named what happens, and that tap is his yes. A place this app can't name asks in Life's own words.
            model.change(setting, picked, isConfirmed = place != null)
        }
    }
    Standing(app, view, setting)
    if (place == null) return
    SpeechPicture(place)
    val setup = view.macStep("transcription")
    val isMissing = setup != null && (setup.needsHim || setup.status == MacStep.Status.Waiting)
    Said(
        when {
            place == SpeechPlace.Computer -> "Some languages may be less accurate."
            isMissing -> "Cloud transcription still needs setup on your computer."
            else -> "Microsoft receives audio through OpenRouter, along with spelling hints that can include names and nicknames."
        },
    )
    if (place != SpeechPlace.Computer && isMissing) StepRow(app, view, setup!!)
}

/** Two recordings and where each one goes: a language his computer knows, and one it doesn't. */
@Composable
private fun SpeechPicture(place: SpeechPlace) {
    val brand = Brand.current
    val spoken = when (place) {
        SpeechPlace.Computer -> "English and Thai recordings are transcribed on your computer."
        SpeechPlace.SomeCloud -> "An English recording is transcribed on your computer. A Thai one goes to Microsoft."
        SpeechPlace.Cloud -> "English and Thai recordings go to Microsoft."
    }
    Column(
        Modifier.inset.padding(vertical = 16.dp).clearAndSetSemantics { contentDescription = "Example. $spoken" },
        Arrangement.spacedBy(16.dp),
    ) {
        BasicText("Example", style = small(brand.muted))
        for ((language, isCloud) in listOf("English" to (place == SpeechPlace.Cloud), "Thai" to (place != SpeechPlace.Computer))) {
            val said = if (isCloud) "Microsoft" else "Your computer"
            if (isLargeText) {
                Column { Recording(language); BasicText(said, style = body(brand.ink)) }
            } else {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Recording(language)
                    Canvas(Modifier.weight(1f).height(4.dp)) {
                        val middle = size.height / 2
                        drawLine(
                            brand.muted, Offset(0f, middle), Offset(size.width, middle), strokeWidth = 3.dp.toPx(), cap = StrokeCap.Round,
                            pathEffect = PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 8.dp.toPx())),
                        )
                    }
                    BasicText(said, style = body(brand.ink))
                }
            }
        }
    }
}

@Composable
private fun Recording(language: String) {
    val brand = Brand.current
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Canvas(Modifier.size(width = 60.dp, height = 44.dp)) {
            val halves = listOf(6f, 13f, 20f, 10f, 17f, 9f, 5f)
            halves.forEachIndexed { index, half ->
                val x = (index * 9 + 3).dp.toPx()
                drawLine(
                    brand.ink, Offset(x, center.y - half.dp.toPx()), Offset(x, center.y + half.dp.toPx()),
                    strokeWidth = 4.dp.toPx(), cap = StrokeCap.Round,
                )
            }
        }
        BasicText(language, style = small(brand.muted))
    }
}

/** Does Life know his voice: where it stands, clips to say yes or no to, and what uses it. */
@Composable
internal fun VoiceRecognitionRows(app: App, view: SettingsView) {
    val voice = app.voice
    val scope = rememberCoroutineScope()
    val activeVoicePairingId by app.store.voicePairingIdFlow.collectAsStateWithLifecycle()
    WhileInFront {
        voice.readStatus()
        voice.readClips()
        voice.readWakeSeeds()
    }
    LaunchedEffect(activeVoicePairingId) {
        if (activeVoicePairingId != null) {
            voice.readStatus()
            voice.readClips()
            voice.readWakeSeeds()
        }
    }
    val status = voice.status
    val queued by app.store.answers.queued.collectAsStateWithLifecycle()
    val queuedRefs = remember(queued) { queued.mapTo(mutableSetOf()) { it.request.ref } }
    val openVoices = remember(app.thread.page?.cards, queuedRefs) {
        openVoiceRefs(app.thread.page?.cards.orEmpty(), queuedRefs)
    }
    val needsUpdate = voice.needsUpdate
    val canRecord = needsUpdate == null && status?.canRecord != false && activeVoicePairingId != null
    val sampleCount = status?.samples ?: 0
    val clipsLearned = status?.exemplars?.takeIf { status.isConfirmed != null }
    if (openVoices.isNotEmpty()) {
        Box(Modifier.inset.padding(bottom = 12.dp)) {
            VoicesRow(openVoices.size, isSoloOpen = false) { app.pages.open(VoicesPage()) }
        }
    }
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        VoiceRing(
            sampleCount = sampleCount,
            isConfirmed = status?.isConfirmed == true,
            centerLabel = if (canRecord) "Record your voice" else null,
            onCenterClick = if (canRecord) {
                { app.pages.open(RecordVoicePage(VoiceSampleMode.Phrase, activeVoicePairingId)) }
            } else {
                null
            },
        )
    }
    if (status != null) PlainRow(
        when (status.isConfirmed) {
            true -> "Your voice is confirmed"
            false -> "Your voice isn’t confirmed"
            null -> "Can’t check your voice right now"
        },
        status.unknownLine ?: clipsLearned?.let { if (it == 1) "1 training clip" else "$it training clips" },
    )
    if (needsUpdate != null) {
        if (status == null) Said(needsUpdate, isProblem = true)
        OpenUpdates(app, primary = true, Modifier.inset.padding(vertical = 4.dp))
    }
    if (canRecord) {
        Pill(
            if (sampleCount == 0) "Record your voice" else "Record another sample",
            primary = sampleCount == 0,
            Modifier.inset.padding(vertical = 4.dp),
        ) {
            app.pages.open(RecordVoicePage(VoiceSampleMode.Phrase, activeVoicePairingId))
        }
    }
    if (status?.isConfirmed == null && !(status == null && voice.problem != null)) {
        Pill("Check again", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
            scope.launch {
                voice.readStatus()
                voice.readClips()
                voice.readWakeSeeds()
            }
        }
    }
    SettingsHeading("Is this you?")
    val clips = voice.clips
    voice.problem?.let {
        Said(it, isProblem = true)
        Pill("Check again", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
            scope.launch {
                voice.readStatus()
                voice.readClips()
            }
        }
    }
    if (clips == null) {
        if (voice.problem == null) Said("Looking for clips…")
    } else if (clips.isEmpty()) {
        Said("No clips to check.")
    } else {
        val reviewable = remember(clips) {
            clips.filter { it.isPlayableWithWords }.take(OwnerVoiceClipSession.MAX_CLIPS)
        }
        val pairingId = activeVoicePairingId
        if (pairingId != null && reviewable.isNotEmpty()) {
            Pill(
                if (reviewable.size == 1) "Review 1 clip" else "Review ${reviewable.size} clips",
                primary = true,
                Modifier.inset.padding(vertical = 4.dp),
            ) {
                app.pages.open(OwnerVoiceClipsPage(reviewable, status?.exemplars ?: 0, pairingId))
            }
        }
        Clips(app, clips)
    }
    val isPaired = pendantState(app) == PendantState.Paired
    val wakeSeeds = voice.wakeSeeds
    if (
        isPaired &&
        status?.state == OwnerVoiceStatus.State.Ready &&
        activeVoicePairingId != null &&
        wakeSeeds != null &&
        wakeSeeds.state != WakeSeeds.State.Unavailable &&
        wakeSeeds.state != WakeSeeds.State.Unknown
    ) {
        SettingsRow("Practice “Hey Life”", VoiceRecognitionWords.wakeSeedSummary(wakeSeeds)) {
            app.pages.open(RecordVoicePage(VoiceSampleMode.WakeSeed, activeVoicePairingId))
        }
    }
    val visible = view.listed(pendantPlace(app))
    if (isPaired) {
        view.setting(SettingsMap.HEY_LIFE)?.takeIf { it in visible }?.let { SettingLine(app, view, it) }
    }
    view.setting(SettingsMap.TRANSCRIBER)?.takeIf { it in visible }?.let { SpeechRow(app, it) }
}

/** Each clip to hear, then say whether it is him. What plays (or waits to start) ends with the page, a new tap, or an answer. */
@Composable
private fun Clips(app: App, clips: List<VoiceClip>) {
    val scope = rememberCoroutineScope()
    val player = app.store.playback
    val controller = remember(player) { ClipListenController(player) }

    DisposableEffect(controller, clips) {
        onDispose { controller.cancelAll(clips.map { it.id }) }
    }

    for (clip in clips) {
        ClipRow(
            clip,
            isPlaying = player.playingID == clip.id && player.isPlaying,
            isLoading = controller.loading == clip.id,
            isConfirming = app.voice.confirming == clip.id,
            listen = {
                val server = app.store.ownerVoice() ?: return@ClipRow
                scope.launch { controller.toggle(clip.id) { server.sound(clip) } }
            },
        ) { isHim ->
            controller.stopClip(clip.id)
            app.voice.answer(clip, isHim)
        }
        controller.problem?.takeIf { it.first == clip.id }?.let { Said(it.second, isProblem = true) }
    }
}

@Composable
private fun ClipRow(
    clip: VoiceClip, isPlaying: Boolean, isLoading: Boolean, isConfirming: Boolean, listen: () -> Unit, answer: (Boolean) -> Unit,
) {
    val answers = @Composable {
        if (isConfirming) CircularProgressIndicator(Modifier.padding(12.dp).size(24.dp), color = Brand.current.muted)
        else Row {
            for ((word, isHim) in listOf("Yes" to true, "No" to false)) {
                TextButton({ answer(isHim) }) { Text(word, Modifier.semantics { contentDescription = "$word, “${clip.said}”" }) }
            }
        }
    }
    Column(Modifier.widthIn(max = 720.dp)) {
        Row(Modifier.fillMaxWidth().inset.padding(vertical = 4.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            FilledTonalIconButton(listen, enabled = !isLoading) {
                Icon(
                    painterResource(if (isPlaying) R.drawable.ic_pause else R.drawable.ic_play),
                    contentDescription = "${if (isPlaying) "Stop" else "Play"}, “${clip.said}”",
                )
            }
            BasicText("“${clip.said}”", Modifier.weight(1f), style = body(Brand.current.ink), maxLines = if (isLargeText) Int.MAX_VALUE else 3)
            if (!isLargeText) answers()
        }
        // Beside large words there is no room for them.
        if (isLargeText) Box(Modifier.padding(start = 60.dp)) { answers() }
    }
}
