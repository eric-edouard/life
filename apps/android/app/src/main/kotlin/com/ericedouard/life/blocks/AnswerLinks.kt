package com.ericedouard.life.blocks

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.sealedpage.SealedVisualView
import com.ericedouard.life.settings.PhonePage
import com.ericedouard.life.settings.SettingLine
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.shell.LinkAction
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.MarkdownWords
import com.ericedouard.life.ui.Panel

/** Provided by `MainActivity` so `blocks/` can render inline thread request lists without importing `thread/`. */
val LocalItemsBlock = staticCompositionLocalOf<@Composable (App, List<String>) -> Unit> {
    error("MainActivity provides LocalItemsBlock")
}

/** Provided by `MainActivity` so `blocks/` can unfold inline evidence without importing `evidence/`. */
val LocalEvidenceBlock = staticCompositionLocalOf<@Composable (App, String) -> Unit> {
    error("MainActivity provides LocalEvidenceBlock")
}

/** Provided by `MainActivity` so `blocks/` can render inline picture blocks without importing `people/`. */
val LocalPicturesBlock = staticCompositionLocalOf<@Composable (App, List<String>) -> Unit> {
    error("MainActivity provides LocalPicturesBlock")
}

/** The ref of a link to a record, which has no page of its own but Life's words for it; null for any other link. */
internal fun recordOf(link: String, isEvidence: (String) -> Boolean): String? {
    if (!link.startsWith("life:", ignoreCase = true) || link.startsWith("life://", ignoreCase = true)) return null
    return LinkAction.decoded(link.substring("life:".length)).takeIf(isEvidence)
}

/** Shared in-place link unfolding for both Markdown answers and sealed visuals (`sealed-pages.md`). */
@Composable
private fun WithInPlaceLinks(
    app: App,
    stateKey: String,
    content: @Composable (openHere: (String) -> Unit) -> Unit,
) {
    val open = LocalOpenLink.current
    var shown by rememberSaveable(stateKey) { mutableStateOf<String?>(null) }
    val openHere = remember<(String) -> Unit>(app, open, stateKey) {
        { link ->
            val record = recordOf(link, app::isEvidenceRef)
            when {
                record == null -> open(link)
                // A card goes by many kinds of ref.
                app.thread.page?.card(record) != null -> app.openCard(record)
                else -> shown = record.takeIf { it != shown }
            }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        content(openHere)
        shown?.let { record -> key(record) { Panel { LocalEvidenceBlock.current(app, record) } } }
    }
}

/** Words of an answer. A record they link to opens right under them, and closes at a second tap (the iPhone's `LinkUnfold`);
 * every other link opens as anywhere, those inside the record too. */
@Composable
internal fun AnswerWords(app: App, markdown: String) = WithInPlaceLinks(app, markdown) { openHere ->
    val standaloneUrl = remember(markdown) { LinkHost.standaloneWebLink(markdown) }
    if (standaloneUrl != null) {
        LinkCard(standaloneUrl)
    } else {
        CompositionLocalProvider(LocalOpenLink provides openHere) { MarkdownWords(markdown, isAnswer = true) }
    }
}

/** Sealed visual block sharing `AnswerWords`' in-place record opening (`sealed-pages.md`, A094 & A177). */
@Composable
fun SealedVisualBlock(app: App, visual: LifeBlock.Visual) = WithInPlaceLinks(app, visual.html) { openHere ->
    SealedVisualView(
        html = visual.html,
        expectedDigest = visual.digest,
        allowedRefs = visual.refs,
        proxy = app.store.sealedProxy,
        heights = app.store.visualHeights,
        onOpenRef = { bareRef -> openHere("life:$bareRef") },
        fallback = {
            CompositionLocalProvider(LocalOpenLink provides openHere) {
                MarkdownWords(visual.fallback, isAnswer = true)
            }
        },
    )
}

/** Cards and matters Life lists, in its order, each once. */
@Composable
internal fun ItemsBlock(app: App, refs: List<String>) = LocalItemsBlock.current(app, refs)

/** Resolved destination for one key inside a `life:settings` answer block (matches Swift's `SettingsPlace`). */
internal sealed interface SettingsBlockItem {
    data class Phone(val page: PhonePage) : SettingsBlockItem
    data class SettingKey(val key: String) : SettingsBlockItem

    companion object {
        fun resolve(keys: List<String>?): List<SettingsBlockItem> =
            keys.orEmpty().mapNotNull { raw ->
                val key = raw.trim().ifEmpty { return@mapNotNull null }
                val phone = PhonePage.entries.firstOrNull { it.id == key }
                if (phone != null) Phone(phone) else SettingKey(key)
            }

        fun titleOf(page: PhonePage): String = when (page) {
            PhonePage.Permissions -> "Permissions"
            PhonePage.Connection -> "Connection"
            PhonePage.Diagnostics -> "Diagnostics"
            PhonePage.PhoneBackup -> "Backup"
            PhonePage.Pair -> "Pair with your computer"
        }
    }
}

/**
 * Ask Life's inline settings block (`SettingsAnswerBlock.swift`, row A095): renders each setting named in `keys`
 * with `SettingLine` (editable switches in place, value/detail and tap-to-open otherwise), resolves phone-only
 * `PhonePage` keys to rows that open them, or shows a row to Settings when `keys` is empty/null.
 */
@Composable
internal fun SettingsAnswerBlock(
    app: App,
    block: LifeBlock.Settings,
    modifier: Modifier = Modifier,
) {
    val model = app.store.settingsModel
    val view = model.view

    LaunchedEffect(view == null) {
        if (view == null) model.refresh()
    }

    val items = remember(block.keys) { SettingsBlockItem.resolve(block.keys) }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (items.isEmpty()) {
            SettingsRow("Settings") { app.openSettingsHome() }
        } else {
            items.forEach { item ->
                when (item) {
                    is SettingsBlockItem.Phone -> {
                        SettingsRow(SettingsBlockItem.titleOf(item.page)) {
                            app.openSettings(SettingsOpening(listOf(SettingsPath.Phone(item.page))))
                        }
                    }
                    is SettingsBlockItem.SettingKey -> {
                        val setting = view?.setting(item.key)
                        if (setting != null && view != null) {
                            SettingLine(app, view, setting)
                        }
                    }
                }
            }
        }
    }
}
