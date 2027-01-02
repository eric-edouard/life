package com.ericedouard.life.onboarding

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import kotlinx.coroutines.CancellationException

/**
 * Optional onboarding step right after Recording privacy (Proposal A, owner ruling of 30 Dec 2026):
 * brings logins from another password app into [SavedLogins], with Not now and Settings return.
 */
@Composable
internal fun DayLoginsPage(
    savedLogins: SavedLogins,
    isLit: Boolean,
    onImported: () -> Unit,
    /** Whether his computer keeps Vault copies. */
    hasComputerCopies: suspend () -> Boolean,
    sync: () -> Unit,
    leave: (DayLeave) -> Unit,
) {
    val brand = Brand.current
    var done by remember { mutableStateOf<Pair<String, String>?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    val start = rememberLoginImport(savedLogins, onProblem = { problem = it }) { outcome, isFile ->
        done = loginImportSummary(outcome, isFile)
        onImported()
    }
    val hasLogins = isLit || done != null
    var canSync by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        canSync = try {
            hasComputerCopies()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
    }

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
                if (canSync) {
                    Pill("Sync from your computer", primary = true, Modifier.fillMaxWidth(), onClick = sync)
                    Spacer(Modifier.height(8.dp))
                }
                Pill("Choose the app", primary = !canSync, Modifier.fillMaxWidth(), onClick = start)
                Spacer(Modifier.height(8.dp))
                Pill("Not now", primary = false, Modifier.fillMaxWidth()) { leave(DayLeave.Later) }
            }
        },
    )
}
