package com.ericedouard.life.thread

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.settings.OwnWordsPage
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch

/**
 * Confirmed writes above a reply (`WriteReceiptRow.swift`, row A080): green tick, literal text, first 3 rows with
 * `"Show N more"` / `"Show less"`, and tapping a row opens the exact instruction, saved words, or record it changed.
 */
@Composable
internal fun WriteReceiptRow(
    receipt: MemoryReceipt,
    app: App,
    modifier: Modifier = Modifier,
) {
    if (receipt.isEmpty) return
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    val openLink = LocalOpenLink.current
    var isExpanded by remember(receipt) { mutableStateOf(false) }
    var openingRef by remember { mutableStateOf<String?>(null) }
    var savedSheet by remember { mutableStateOf<Pair<String, String?>?>(null) }

    val hiddenCount = (receipt.rows.size - MemoryReceipt.INLINE_CHANGES_CAP).coerceAtLeast(0)
    val shown = if (isExpanded) receipt.rows else receipt.rows.take(MemoryReceipt.INLINE_CHANGES_CAP)

    fun openDestination(destination: MemoryReceipt.Destination) {
        when (destination) {
            is MemoryReceipt.Destination.Instruction -> {
                if (openingRef != null) return
                openingRef = destination.id
                scope.launch {
                    val fresh = app.store.instructions.refresh()
                    openingRef = null
                    if (fresh == null) {
                        app.toasts.say(app.store.instructions.problem ?: "Your computer didn’t answer. Try again.")
                        return@launch
                    }
                    val line = fresh.inForce(destination.id)
                    if (line != null) app.pages.open(OwnWordsPage(line.id))
                    else app.openSettings(SettingsOpening(listOf(SettingsPath.History)))
                }
            }
            is MemoryReceipt.Destination.SavedWords -> savedSheet = destination.words to destination.ref
            is MemoryReceipt.Destination.Record -> openLink("life:${destination.ref}")
        }
    }

    Column(
        modifier.fillMaxWidth().animateContentSize(),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        shown.forEach { row ->
            val destination = row.destination
            val isFaded = openingRef != null && openingRef == row.ref
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(Brand.control))
                    .then(
                        if (destination != null) Modifier.clickable(role = Role.Button) { openDestination(destination) }
                        else Modifier,
                    )
                    .alpha(if (isFaded) 0.45f else 1f)
                    .padding(vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.Top,
            ) {
                Box(
                    Modifier.padding(top = 2.dp).width(17.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        painterResource(R.drawable.ic_tick),
                        contentDescription = null,
                        modifier = Modifier.size(14.dp),
                        tint = brand.ok,
                    )
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    BasicText(
                        row.title,
                        style = small(if (destination != null) brand.ink else brand.muted).copy(fontWeight = FontWeight.Medium),
                    )
                    row.detail?.let { detail ->
                        BasicText(detail, style = small(brand.muted))
                    }
                }
            }
        }
        if (hiddenCount > 0) {
            Row(
                Modifier
                    .clip(RoundedCornerShape(Brand.control))
                    .clickable(role = Role.Button) { isExpanded = !isExpanded }
                    .heightIn(min = 44.dp)
                    .padding(start = 25.dp, end = 8.dp)
                    .semantics { stateDescription = if (isExpanded) "Expanded" else "Collapsed" },
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicText(
                    if (isExpanded) "Show less" else "Show $hiddenCount more",
                    style = body(brand.muted).copy(fontWeight = FontWeight.Medium),
                )
            }
        }
    }

    savedSheet?.let { (words, ref) ->
        SavedWordsSheet(
            words = words,
            ref = ref,
            app = app,
            onDismiss = { savedSheet = null },
        )
    }
}
