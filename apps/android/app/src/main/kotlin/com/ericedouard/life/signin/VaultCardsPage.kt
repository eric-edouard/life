package com.ericedouard.life.signin

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.R
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Pill
import java.time.Instant
import kotlinx.coroutines.launch

/** Payment cards subpage (§5.3): working cards first in saved order, expired last with flag, presentation ordinals. */
@Composable
internal fun VaultCardsBody(
    saved: SavedLogins,
    summary: VaultSummary,
    padding: PaddingValues,
) {
    OutOfRecents()
    val summaryState by summary.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()

    var cards by remember { mutableStateOf<List<SavedCard>?>(null) }
    var hasScreenLock by remember { mutableStateOf(summaryState.hasScreenLock) }
    var readFailed by remember {
        val initial = summaryState.cards
        mutableStateOf(initial is VaultSummary.Read.Failed && initial.last == null)
    }
    var isAdding by remember { mutableStateOf(false) }
    var toDelete by remember { mutableStateOf<Pair<SavedCard, String>?>(null) }
    var failedDeletes by remember { mutableStateOf<Set<SavedCard>>(emptySet()) }
    var importStatus by remember { mutableStateOf<String?>(null) }
    var importIsProblem by remember { mutableStateOf(false) }

    suspend fun refresh() {
        hasScreenLock = saved.hasScreenLock()
        saved.readAvailableCards().fold(
            onSuccess = { list ->
                readFailed = false
                val now = Instant.now()
                // Working cards first in saved order, then expired ones in saved order (§5.3).
                val (expired, active) = list.partition { it.isExpired(now) }
                cards = active + expired
            },
            onFailure = {
                readFailed = true
            },
        )
        summary.refreshLocal()
    }

    WhileInFront { refresh() }

    val startImport = rememberLoginImport(saved, onProblem = { why ->
        importStatus = why
        importIsProblem = why != null
    }) { outcome, isFile ->
        val (title, detail) = loginImportSummary(outcome, isFile)
        importStatus = "$title. $detail".trim()
        importIsProblem = false
        scope.launch { refresh() }
    }

    val loaded = cards
    val isEmpty = hasScreenLock && !readFailed && loaded != null && loaded.isEmpty()

    SettingsColumn(padding) {
            Said("Life asks before it pays with one.", isLarge = true)
            VaultActionPair(
                firstLabel = "Add a card",
                firstPrimary = isEmpty,
                firstEnabled = hasScreenLock,
                firstTag = "vault.addCard",
                onFirst = { isAdding = true },
                secondLabel = "Bring cards",
                secondPrimary = false,
                secondEnabled = hasScreenLock,
                secondTag = "vault.bringCards",
                onSecond = startImport,
            )

            when {
                !hasScreenLock -> {
                    Said("Set a screen lock in Settings, then try again.", isProblem = true)
                    Pill("Open security settings", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                        context.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS))
                    }
                }

                readFailed -> {
                    Said("Couldn’t read saved cards.", isProblem = true)
                    Pill("Try again", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                        scope.launch { refresh() }
                    }
                }

                isEmpty -> {
                    Said("None yet. Life keeps the number on this phone and shows only its last four digits.")
                }

                loaded != null -> {
                    val now = Instant.now()
                    val names = remember(loaded) { cardDisplayNames(loaded) }
                    loaded.forEachIndexed { index, card ->
                        val displayName = names[index]
                        val expired = card.isExpired(now)
                        val failed = card in failedDeletes
                        val detail = if (failed) "Couldn’t delete this card." else card.expiryLine(now)
                        PlainRow(
                            title = displayName,
                            detail = detail,
                            isFlagged = failed || expired,
                            leading = { VaultIconTile(R.drawable.ic_card) },
                            trailing = {
                                VaultRowPill("Delete", "Delete $displayName") {
                                    toDelete = card to displayName
                                }
                            },
                        )
                    }
                }
            }

            importStatus?.let { VaultStatusLine(it, isProblem = importIsProblem) }
        }

    if (isAdding) {
        AddCardDialog(
            saved = saved,
            bringFromApp = {
                isAdding = false
                startImport()
            },
            onDismiss = { isAdding = false },
            onSaved = {
                isAdding = false
                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                scope.launch { refresh() }
            },
        )
    }

    toDelete?.let { (card, displayName) ->
        AreYouSure(
            title = "Delete this card?",
            message = "$displayName. Life can’t pay with it until you add it again.",
            action = "Delete",
            isDestructive = true,
        ) { isYes ->
            toDelete = null
            if (isYes) scope.launch {
                val ok = saved.delete(card)
                if (ok) {
                    failedDeletes = failedDeletes - card
                    refresh()
                } else {
                    failedDeletes = failedDeletes + card
                }
            }
        }
    }
}
