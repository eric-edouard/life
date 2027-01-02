package com.ericedouard.life.cards

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.isMissingCalendar
import com.ericedouard.life.matters.Matters
import com.ericedouard.life.settings.SettingDetailPage
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.thread.ThreadModel
import kotlinx.coroutines.Job

/** The setting an event card is missing, opened over the card: Back returns to it. */
val CALENDAR_SETTING = SettingsOpening(listOf(SettingsPath.Value("appointmentsCalendar")))

/** Back from that setting, Life's own read says what the card needs now. Nothing is answered for him.
 * `refreshThread` outlives the card, so leaving it never cuts that read short. */
@Composable
fun RechecksCalendar(
    card: RequestForOwner,
    pages: TabbedPages,
    settings: SettingsModel,
    thread: ThreadModel,
    matters: Matters,
    refreshThread: () -> Job,
) {
    val isChoosing = pages.top.page is SettingDetailPage
    // He may be back before his pick is saved: read again once it is.
    val calendar = settings.view?.setting("appointmentsCalendar")?.value
    LaunchedEffect(card.ref, isChoosing, calendar) {
        if (isChoosing || !card.isMissingCalendar) return@LaunchedEffect
        refreshThread().join()
        if (thread.page?.card(card.ref) == null) card.matter?.let { matters.read(it.id) }
    }
}
