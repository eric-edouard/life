package com.ericedouard.life.onboarding

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.signin.SavedLogins
import com.ericedouard.life.signin.loginImportSummary
import com.ericedouard.life.signin.rememberLoginImport
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.small

/**
 * Optional onboarding step right after Recording privacy (Proposal A, owner ruling of 30 Dec 2026):
 * brings logins from another password app into [SavedLogins], with Not now and Settings return.
 */
@Composable
internal fun DayLoginsPage(
    savedLogins: SavedLogins,
    isLit: Boolean,
    onImported: () -> Unit,
    leave: (DayLeave) -> Unit,
) {
    val brand = Brand.current
    var done by remember { mutableStateOf<Pair<String, String>?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    val start = rememberLoginImport(savedLogins, onProblem = { problem = it }) { outcome, isFile ->
        if (outcome.saved + outcome.updated + outcome.skipped + (outcome.cards?.let { it.saved + it.skipped } ?: 0) > 0) {
            done = loginImportSummary(outcome, isFile)
            onImported()
        } else {
            problem = loginImportSummary(outcome, isFile).second
        }
    }
    val hasLogins = isLit || done != null

    DayPage(
        heading = done?.first ?: if (isLit) "Your logins are ready" else "Bring your logins",
        lead = done?.second ?: if (isLit) "Life asks before it signs in." else "Pick the app your passwords are in. Life saves a copy on this phone.",
        picture = {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                DayLockPicture(isOn = hasLogins)
                problem?.let { Text(it, style = small(brand.flag)) }
            }
        },
        foot = {
            if (hasLogins) {
                Pill("Next", primary = true, Modifier.fillMaxWidth()) { leave(DayLeave.Next) }
            } else {
                Pill("Choose the app", primary = true, Modifier.fillMaxWidth(), onClick = start)
                Spacer(Modifier.height(8.dp))
                Pill("Not now", primary = false, Modifier.fillMaxWidth()) { leave(DayLeave.Later) }
            }
        },
    )
}
