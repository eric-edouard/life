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
import com.ericedouard.life.App
import com.ericedouard.life.connector.HostUpdate.Action
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPathPage
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.small
import com.ericedouard.life.update.HostUpdates.Next
import kotlinx.coroutines.launch

/** Life’s update on Settings’ first page, under what needs him: this phone's new file when it is its turn, else a row that opens the Updates page. The
 * computer's failure stands beside the phone's file. */
@Composable
fun UpdateRow(app: App) = Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    val updates = app.hostUpdates
    if (updates.hasRow && (updates.hasFailed || !app.hasNewVersion)) ComputersRow(app)
    NewVersion(app)
}

/** Update and Later are on it when the computer's is the only one. */
@Composable
private fun ComputersRow(app: App) {
    val updates = app.hostUpdates
    val brand = Brand.current
    val headline = updateWords(app).headline
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(Brand.block)).background(brand.card)
            .clickable(onClickLabel = "Open") { app.pages.open(SettingsPathPage(SettingsPath.Updates)) }.padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        BasicText(headline, style = heading(brand.ink))
        updates.rowDetail(headline)?.let { BasicText(it, style = small(if (updates.hasFailed) brand.flag else brand.muted)) }
        val status = updates.status
        if (status == null || status.isDeferred || updates.next != Next.Computer || !updates.allows(Action.Update, status)) return@Column
        Row(Modifier.padding(top = 8.dp), Arrangement.spacedBy(8.dp)) {
            for (action in listOf(Action.Update, Action.Later)) {
                Pill(if (action == Action.Update) "Update" else "Later", primary = action == Action.Update) {
                    app.store.scope.launch { updates.choose(action, status) }
                }
            }
        }
    }
}
