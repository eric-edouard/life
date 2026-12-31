package com.ericedouard.life.settings.phone

import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.messaging.ChatFace
import com.ericedouard.life.messaging.ChatPicture
import com.ericedouard.life.messaging.NetworkMark
import com.ericedouard.life.pendant.ReportedPendant
import com.ericedouard.life.pendant.pendantPlace
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SamplePlayButton
import com.ericedouard.life.settings.SamplePlayer
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsAskPage
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SoundPlace
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.chosen
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.networks.MessagingNetwork
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.options
import com.ericedouard.life.settings.parts
import com.ericedouard.life.settings.words
import com.ericedouard.life.ui.Brand
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** What everything that notifies him sounds like: each kind, each messaging app, then the people and chats with their own
 * sound (the iPhone's `NotificationSoundsPage`). */
@Composable
internal fun NotificationSoundsContent(app: App) {
    val player = rememberSoundPlayer()
    val pictures = app.chats.pictures
    val hasPendant = pendantPlace(app) != ReportedPendant.Place.None
    WhileInFront { app.store.networks.refresh() }
    WhileInFront { app.store.settingsModel.refreshIntegrations() }
    SettingsFrame(app, "Sounds", ask = SettingsAsk.of(SettingsArea.Interruptions)) { view ->
        val model = app.store.settingsModel
        val setting = view.setting(SettingsMap.NOTIFICATION_SOUNDS) ?: return@SettingsFrame Said(Setting.CANT_TELL)
        val kinds = model.shown(setting)
        player.problem?.let { Said(it, isProblem = true) }

        @Composable
        fun row(place: SoundPlace, isOff: Boolean = false, mark: (@Composable () -> Unit)? = null) {
            val chosen = place.chosen(view, kinds)
            val words = if (kinds == null && place is SoundPlace.Kind) null else place.words(chosen, view)
            PlainRow(
                place.name,
                if (isOff) "$words. Message notifications are off" else words,
                Modifier.clickable(role = Role.Button) { app.openSettings(SettingsOpening(listOf(SettingsPath.NotificationSound(place)))) },
                leading = mark,
                trailing = chosen?.takeIf { it != SoundPlace.SYSTEM_DEFAULT }?.let { { SoundPlayButton(app, player, it, place.name, key = "$place") } },
            )
        }

        SoundPlace.kinds(hasPendant).forEach { row(it) }
        val own = view.ownSounds
        val networks = MessagingNetwork.all(app.store.networks.reaches.orEmpty(), model.integrations)
        if (own != null && networks.isNotEmpty()) {
            val messages = view.setting(SettingsMap.MESSAGE_NOTIFICATIONS)?.let(model::shown)?.parts.orEmpty()
            SettingsHeading("Messaging apps")
            networks.forEach { network ->
                row(SoundPlace.Source(network.source, network.label), isOff = messages[network.source]?.isOn != true) {
                    NetworkMark(network.source, Modifier.size(28.dp))
                }
            }
        }
        if (own != null && (own.people.isNotEmpty() || own.chats.isNotEmpty())) {
            val ids = (own.people.map { it.picture } + own.chats.map { it.picture }).mapNotNull { it?.oneID }
            LaunchedEffect(ids) { pictures.want(ids) }
            val face = @Composable { name: String, picture: ChatPicture?, partyKind: String?, isGroup: Boolean ->
                ChatFace(name, picture, partyKind, emptyList(), pictures, isGroup, size = 40.dp)
            }
            SettingsHeading("Their own sound")
            own.people.forEach { row(SoundPlace.Person(it.ref, it.name)) { face(it.name, it.picture, it.partyKind, false) } }
            own.chats.forEach { row(SoundPlace.Chat(it.ref, it.name)) { face(it.name, it.picture, it.partyKind, it.isGroup) } }
        }
        NewSoundRow(app)
    }
}

/** The sounds one place can have: a tap picks one and plays it. */
@Composable
internal fun NotificationSoundContent(app: App, place: SoundPlace) {
    val player = rememberSoundPlayer()
    /** The one he just tapped, ticked at once, and until Life's own read says something new. */
    var picked by remember { mutableStateOf<SoundPlace.Option?>(null) }
    /** Moves on at every pick: only the newest one's end counts. */
    var picks by remember { mutableIntStateOf(0) }
    var isSaving by remember { mutableStateOf(false) }
    var refusal by remember { mutableStateOf<String?>(null) }
    val isReachable = app.thread.outOfReachSince == null
    SettingsFrame(app, place.name, "What should it sound like?", SettingsAsk.of(SettingsArea.Interruptions)) { view ->
        val model = app.store.settingsModel
        val setting = view.setting(SettingsMap.NOTIFICATION_SOUNDS) ?: return@SettingsFrame Said(Setting.CANT_TELL)
        val kinds = model.shown(setting)
        val isKnown = picked != null || kinds != null || place !is SoundPlace.Kind
        val held = place.chosen(view, kinds)
        LaunchedEffect(held) { if (!isSaving) picked = null }
        val current = picked.let { if (it == null) held else it.sound }
        (refusal ?: player.problem)?.let { Said(it, isProblem = true) }
        place.options(view).forEach { option ->
            val isChosen = isKnown && option.sound == current
            val tick by animateColorAsState(if (isChosen) Brand.current.ok else Color.Transparent, label = "soundTick")
            PlainRow(
                option.name, option.detail,
                Modifier.alpha(if (isReachable) 1f else 0.45f).selectable(isChosen, enabled = isReachable, role = Role.RadioButton) {
                    if (option.isPlayable) app.play(option.sound!!, key = option.sound, player) else player.stop()
                    if (isChosen) return@selectable
                    val mine = ++picks
                    picked = option
                    refusal = null
                    isSaving = true
                    model.changeSound(place, option.sound) { why ->
                        if (picks == mine) {
                            isSaving = false
                            refusal = why
                            if (why != null) picked = null
                        }
                    }
                },
                trailing = {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(painterResource(R.drawable.ic_tick), contentDescription = null, Modifier.size(20.dp), tint = tick)
                        if (option.isPlayable) SoundPlayButton(app, player, option.sound!!, option.name, key = option.sound)
                        else Spacer(Modifier.size(44.dp))
                    }
                },
            )
        }
        NewSoundRow(app, place)
    }
}

/** The way to a sound that isn't there yet: he says it, and Life finds or makes it. */
@Composable
private fun NewSoundRow(app: App, place: SoundPlace? = null) {
    val isReachable = app.thread.outOfReachSince == null
    Spacer(Modifier.height(8.dp))
    PlainRow(
        "New sound", "Say what it should sound like",
        Modifier.alpha(if (isReachable) 1f else 0.45f)
            .clickable(enabled = isReachable, role = Role.Button) { app.pages.open(SettingsAskPage(SettingsAsk.sound(place))) },
        leading = { Icon(painterResource(R.drawable.ic_sparkle), contentDescription = null, Modifier.size(24.dp), tint = Brand.current.ink) },
    )
}

/** `key` tells apart two rows with the same sound. */
@Composable
private fun SoundPlayButton(app: App, player: SamplePlayer, sound: String, name: String, key: String) =
    SamplePlayButton(name, player.playingId == key, player.loadingId == key, Brand.current.ink) { app.toggle(sound, key, player) }

@Composable
private fun rememberSoundPlayer(): SamplePlayer {
    val scope = rememberCoroutineScope()
    val player = remember(scope) { SamplePlayer(scope, failed = "Couldn’t play this sound.") }
    DisposableEffect(player) { onDispose { player.stop() } }
    return player
}

private fun App.toggle(sound: String, key: String, player: SamplePlayer) =
    player.toggle(key) { withContext(Dispatchers.IO) { store.sounds.audio(sound) } }

/** Plays it from its start, whatever was playing. */
private fun App.play(sound: String, key: String, player: SamplePlayer) {
    player.stop()
    toggle(sound, key, player)
}
