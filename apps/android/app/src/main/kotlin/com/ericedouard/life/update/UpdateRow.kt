package com.ericedouard.life.update

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import com.ericedouard.life.update.HostUpdate.Action
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.update.HostUpdates.Next
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Life’s update on Settings’ first page, under what needs him: this phone's new file when it is its turn, else a row that opens the Updates page. The
 * computer's failure stands beside the phone's file. */
@Composable
fun UpdateRow(
    updates: HostUpdates,
    hasNewVersion: Boolean,
    offeredVersion: String?,
    headline: String,
    appScope: CoroutineScope,
    onOpenUpdates: () -> Unit,
) = Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    if (updates.hasRow && (updates.hasFailed || !hasNewVersion)) ComputersRow(updates, headline, appScope, onOpenUpdates)
    NewVersion(offeredVersion, updates.isPhonesTurn)
}

/** Update and Later are on it when the computer's is the only one. */
@Composable
private fun ComputersRow(
    updates: HostUpdates,
    headline: String,
    appScope: CoroutineScope,
    onOpenUpdates: () -> Unit,
) {
    val brand = Brand.current
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(brand.card)
            .clickable(onClickLabel = "Open", onClick = onOpenUpdates).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        BasicText(headline, style = heading(brand.ink))
        updates.rowDetail(headline)?.let { BasicText(it, style = small(if (updates.hasFailed) brand.flag else brand.muted)) }
        val status = updates.status
        if (status == null || status.isDeferred || updates.next != Next.Computer || !updates.allows(Action.Update, status)) return@Column
        Row(Modifier.padding(top = 8.dp), Arrangement.spacedBy(8.dp)) {
            for (action in listOf(Action.Update, Action.Later)) {
                Pill(if (action == Action.Update) "Update" else "Later", primary = action == Action.Update) {
                    appScope.launch { updates.choose(action, status) }
                }
            }
        }
    }
}
