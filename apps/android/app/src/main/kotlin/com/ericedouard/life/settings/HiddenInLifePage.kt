package com.ericedouard.life.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.matters.MatterPage
import com.ericedouard.life.messaging.ChatPage
import com.ericedouard.life.messaging.ChatTarget
import com.ericedouard.life.people.PersonPage
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.shouldStackRow
import kotlinx.coroutines.launch

/**
 * `Settings > Privacy > Hidden` (`HiddenInLifePage.swift`, #5468): manage hidden people, chats, and matters, or
 * temporarily show them in Life. Zero hidden names or counts appear on the parent Privacy screen.
 */
@Composable
internal fun HiddenInLifeContent(app: App) {
    SettingsFrame(app, "Hidden", ask = SettingsAsk.of(SettingsArea.Privacy)) { view ->
        val hidden = view.hiddenInLife ?: HiddenInLife()
        val isOutOfReach = app.thread.outOfReachSince != null
        SwitchRow(
            title = "Show hidden for now",
            detail = "Turns off when you leave Life. Alerts stay off.",
            isOn = app.hidden.showsHiddenInLife,
        ) { show ->
            app.store.scope.launch { app.setShowsHiddenInLife(show) }
        }
        if (hidden.isEmpty) {
            Said("Nothing hidden. Hide a person, chat, or matter from its menu to keep it out of sight.")
        } else {
            if (hidden.people.isNotEmpty()) {
                SettingsHeading("People")
                hidden.people.forEach { person ->
                    HiddenEntryRow(
                        title = person.name,
                        detail = waitingDetail(person.waitingCount),
                        canShow = !isOutOfReach,
                        onOpen = {
                            app.openHiddenPage(PersonPage(person.ref, person.name))
                        },
                        onShow = { app.showInLife(HiddenInLifeTarget.Person(person.ref, person.name)) },
                    )
                }
            }
            if (hidden.chats.isNotEmpty()) {
                SettingsHeading("Chats")
                hidden.chats.forEach { chat ->
                    HiddenEntryRow(
                        title = chat.name,
                        detail = listOfNotNull(NetworkName.of(chat.source), waitingDetail(chat.waitingCount)).joinToString(" · "),
                        canShow = !isOutOfReach,
                        onOpen = {
                            app.openHiddenPage(ChatPage(ChatTarget(chat = chat.ref), chat.name))
                        },
                        onShow = { app.showInLife(HiddenInLifeTarget.Chat(chat.ref, chat.name)) },
                    )
                }
            }
            if (hidden.matters.isNotEmpty()) {
                SettingsHeading("Matters")
                hidden.matters.forEach { matter ->
                    HiddenEntryRow(
                        title = matter.name,
                        detail = waitingDetail(matter.waitingCount),
                        canShow = !isOutOfReach,
                        onOpen = {
                            app.openHiddenPage(MatterPage(matter.id, matter.name))
                        },
                        onShow = { app.showInLife(HiddenInLifeTarget.Matter(matter.id, matter.name)) },
                    )
                }
            }
        }
        Said("Hidden people, chats, and matters stay out of lists, search, widgets, and alerts. Life still keeps your data and answers direct questions.")
    }
}

@Composable
private fun HiddenEntryRow(
    title: String,
    detail: String?,
    canShow: Boolean,
    onOpen: () -> Unit,
    onShow: () -> Unit,
) {
    if (shouldStackRow(LocalDensity.current.fontScale, hasTrailing = canShow)) {
        Column(
            Modifier.fillMaxWidth().padding(bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            SettingsRow(title, detail, open = onOpen)
            Box(Modifier.align(Alignment.End).padding(end = 16.dp)) {
                Pill("Show", primary = false, onClick = onShow)
            }
        }
    } else {
        Row(
            Modifier.fillMaxWidth().padding(end = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.weight(1f)) {
                SettingsRow(title, detail, open = onOpen)
            }
            if (canShow) Pill("Show", primary = false, onClick = onShow)
        }
    }
}

private fun waitingDetail(count: Int): String? = when (count) {
    0 -> null
    1 -> "1 item waiting"
    else -> "$count items waiting"
}

/** Shared Hide/Show row that refreshes `settingsModel` if `hiddenInLife` hasn't loaded yet (#5468). */
@Composable
internal fun HiddenInLifeToggleRow(
    app: App,
    target: HiddenInLifeTarget,
    isHidden: Boolean,
    isEnabled: Boolean,
    title: String? = null,
    subtitle: String? = null,
    onToggled: (() -> Unit)? = null,
) {
    LaunchedEffect(app.hiddenInLife == null) {
        if (app.hiddenInLife == null) app.store.settingsModel.refresh()
    }
    SettingsRow(
        title ?: if (isHidden) "Show in Life" else "Hide in Life",
        subtitle ?: if (isHidden) "Bring back to lists, widgets, and alerts" else "Keep out of lists, widgets, and alerts",
        isEnabled = isEnabled,
    ) {
        if (isHidden) app.showInLife(target) else app.hideInLife(target)
        onToggled?.invoke()
    }
}
