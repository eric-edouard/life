package com.ericedouard.life.cards

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import com.ericedouard.life.App
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.isMissingCalendar
import com.ericedouard.life.settings.SettingDetailPage
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.openSettings

/** The setting an event card is missing, over the card: Back returns to it. */
fun App.chooseCalendar() = openSettings(SettingsOpening(listOf(SettingsPath.Value("appointmentsCalendar"))))

/** Back from that setting, Life's own read says what the card needs now. Nothing is answered for him. */
@Composable
fun RechecksCalendar(app: App, card: RequestForOwner) {
    val isChoosing = app.pages.top.page is SettingDetailPage
    // He may be back before his pick is saved: read again once it is.
    val calendar = app.store.settingsModel.view?.setting("appointmentsCalendar")?.value
    LaunchedEffect(card.ref, isChoosing, calendar) {
        if (isChoosing || !card.isMissingCalendar) return@LaunchedEffect
        app.refresh().join()
        if (app.thread.page?.card(card.ref) == null) card.matter?.let { app.matters.read(it.id) }
    }
}
