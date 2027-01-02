package com.ericedouard.life.settings.phone

import com.ericedouard.life.settings.DayPicture
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.Yesterday

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.readYesterday
import com.ericedouard.life.push.NO_PLAY_SERVICES
import com.ericedouard.life.push.hasPlayServices
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import com.ericedouard.life.settings.BlockedChannelRows
import com.ericedouard.life.settings.ChoiceSelector
import com.ericedouard.life.settings.INTERRUPTING_CHANNELS
import com.ericedouard.life.settings.OwnWordsList
import com.ericedouard.life.settings.PhonePage
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingEditorOf
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.Standing
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.networks.messageNotificationsSummary
import com.ericedouard.life.settings.text

/** When Life may interrupt him: the one choice, what it makes of yesterday, then his exceptions in his words. */
@Composable
internal fun InterruptionsArea(app: App, areaRows: @Composable (SettingsView) -> Unit) {
    val instructions = app.store.instructions
    val context = LocalContext.current
    fun areOn() = NotificationManagerCompat.from(context).areNotificationsEnabled()
    var isAllowed by remember { mutableStateOf(areOn()) }
    var yesterday by remember { mutableStateOf<Yesterday?>(null) }
    WhileInFront {
        isAllowed = areOn()
        instructions.refresh()
    }
    WhileInFront { app.store.networks.refresh() }
    WhileInFront {
        try {
            app.store.api()?.readYesterday()?.let { yesterday = it }
        } catch (_: LifeError) {
            // The example shows instead; the page's settings say what is wrong.
        }
    }
    SettingsFrame(app, SettingsArea.Interruptions.title, "When can Life interrupt you?", SettingsAsk.of(SettingsArea.Interruptions)) { view ->
        if (!isAllowed) {
            SettingsRow(app, SettingsPath.Phone(PhonePage.Permissions), "Notifications", "Off on this phone, so Life can’t notify you", isFlagged = true)
        } else {
            BlockedChannelRows(INTERRUPTING_CHANNELS, view, app.store.sounds, app.store.reminderRingerStore)
        }
        val setting = view.setting(SettingsMap.INTERRUPTION_LEVEL)
        val shown = setting?.let(app.store.settingsModel::shown)
        val level = shown?.takeIf { setting.isKnown(it) }?.text
        if (setting != null) {
            val choices = setting.choices.orEmpty()
            if (choices.isNotEmpty() && shown != null && setting.isKnown(shown)) {
                ChoiceSelector(
                    label = "When Life can interrupt you",
                    choices = choices.map { it.value to it.label },
                    selection = shown,
                    isEnabled = app.thread.outOfReachSince == null,
                ) { picked ->
                    app.store.settingsModel.change(setting, picked)
                }
                Standing(app, view, setting)
            } else {
                SettingEditorOf(app, view, setting, isNamed = false, hasAbout = false)
            }
        } else {
            Said(Setting.CANT_TELL)
        }
        // The level as he found it: any other was picked on this visit.
        val found = rememberSaveable { level.orEmpty() }
        val day = yesterday?.let { DayPicture.of(it, level, isPicked = level.orEmpty() != found, hisClock()) { id -> instructions.view?.line(id)?.text } }
            ?: DayPicture.example(level)
        day?.let { DayPictureView(it) }
        if (!hasPlayServices(context)) Said(NO_PLAY_SERVICES)
        OwnWordsList(
            app, "Exceptions", empty = "Nothing yet. Tell Life when to act differently.", lines = { it.isException }, add = "Add exception",
            detail = { line -> yesterday?.notifications?.count { line.id in it.heldBy }?.takeIf { it > 0 }?.let { "Held $it yesterday" } },
        ) { app.openSettingsAsk(SettingsAsk.exception) }
        if (level != null) Said(DayPicture.rest(level))
        val msgSetting = view.setting(SettingsMap.MESSAGE_NOTIFICATIONS)
        val msgShown = msgSetting?.let(app.store.settingsModel::shown)
        SettingsRow(
            app,
            SettingsPath.MessageNotifications,
            "Message notifications",
            messageNotificationsSummary(app.store.networks.reaches, msgSetting, msgShown),
        )
        view.setting(SettingsMap.NOTIFICATION_SOUNDS)?.let {
            SettingsRow(app, SettingsPath.NotificationSounds, it.label, "What each notification sounds like")
        }
        areaRows(view)
    }
}

/** A day's notifications as his phone lists them: what the choice above does, never a control. */
@Composable
private fun DayPictureView(day: DayPicture) {
    val brand = Brand.current
    Column(Modifier.inset.padding(vertical = 16.dp).fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
        BasicText(day.caption, style = small(brand.muted))
        val figure = @Composable { modifier: Modifier -> day.figure?.let { BasicText(it, modifier, style = heading(brand.ink)) } }
        val side = @Composable { day.side?.let { BasicText(it, style = small(brand.muted)) } }
        if (isLargeText) {
            figure(Modifier)
            side()
        } else {
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                figure(Modifier.weight(1f))
                side()
            }
        }
        Column(Modifier.fillMaxWidth().background(brand.card, RoundedCornerShape(Brand.panel)).padding(12.dp), Arrangement.spacedBy(4.dp)) {
            if (day.earlier > 0) BasicText("${day.earlier} earlier", Modifier.padding(horizontal = 8.dp, vertical = 4.dp), style = small(brand.muted))
            if (day.notices.isEmpty()) BasicText("Nothing to show", Modifier.padding(horizontal = 8.dp, vertical = 16.dp), style = body(brand.muted))
            day.notices.forEach { NoticeRow(it) }
        }
    }
}

@Composable
private fun NoticeRow(notice: DayPicture.Notice) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().background(if (notice.isShown) brand.tint else brand.card, RoundedCornerShape(Brand.control)).padding(8.dp)
            .semantics(mergeDescendants = true) { if (!notice.isShown) stateDescription = "Waited quietly" },
        Arrangement.spacedBy(10.dp), Alignment.CenterVertically,
    ) {
        Box(Modifier.size(28.dp).background(if (notice.isShown) brand.ink else brand.tint, RoundedCornerShape(8.dp)), Alignment.Center) {
            Icon(
                painterResource(if (notice.isShown) R.drawable.ic_mark else R.drawable.ic_pause), contentDescription = null, Modifier.size(16.dp),
                tint = if (notice.isShown) brand.page else brand.ink,
            )
        }
        Column(Modifier.weight(1f)) {
            BasicText(notice.title, style = small(if (notice.isShown) brand.ink else brand.muted))
            notice.reason?.let { BasicText(it, style = small(brand.muted)) }
        }
        BasicText(notice.time, style = small(brand.muted).copy(fontFamily = Brand.mono))
    }
}
