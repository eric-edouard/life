package com.ericedouard.life.settings

import androidx.compose.runtime.snapshotFlow
import com.ericedouard.life.shell.TabbedPages
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first

/** What came of a link to a place no read had named yet. */
internal sealed interface SettingsLinkEnd {
    data class Opens(val opening: SettingsOpening) : SettingsLinkEnd
    /** Life answered since he followed it, and has nothing of that name. */
    data object IsNowhere : SettingsLinkEnd
    /** He went back or elsewhere first. */
    data object Left : SettingsLinkEnd
}

/** Waits on the page in front for a read that places `link`, however many fail before: a failed one proves nothing. */
internal suspend fun SettingsModel.endOfLink(link: String, pages: TabbedPages): SettingsLinkEnd {
    val (home, before) = pages.top to landed
    return snapshotFlow {
        val known = view
        when {
            pages.top != home -> SettingsLinkEnd.Left
            known == null -> null
            else -> SettingsMap.openingOfLink(link, known)?.let(SettingsLinkEnd::Opens)
                ?: SettingsLinkEnd.IsNowhere.takeIf { landed > before }
        }
    }.filterNotNull().first()
}
