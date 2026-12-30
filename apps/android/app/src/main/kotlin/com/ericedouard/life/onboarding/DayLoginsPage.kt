package com.ericedouard.life.onboarding

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.ericedouard.life.signin.ImportBatchResult
import com.ericedouard.life.signin.ImportParseResult
import com.ericedouard.life.signin.LoginImportReviewDialog
import com.ericedouard.life.signin.SavedLogins
import com.ericedouard.life.signin.loginImportSummary
import com.ericedouard.life.signin.readAndParseImportCsv
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.small
import kotlinx.coroutines.launch

/**
 * Optional onboarding step right after Recording privacy (Proposal A, owner ruling of 30 Dec 2026):
 * offers local password import into [SavedLogins], with Not now and Settings return.
 */
@Composable
internal fun DayLoginsPage(
    savedLogins: SavedLogins,
    isLit: Boolean,
    onImported: () -> Unit,
    leave: (DayLeave) -> Unit,
) {
    val brand = Brand.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var parsed by remember { mutableStateOf<ImportParseResult?>(null) }
    var batchResult by remember { mutableStateOf<ImportBatchResult?>(null) }
    var readError by remember { mutableStateOf<String?>(null) }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        scope.launch {
            val result = readAndParseImportCsv(context, uri)
            if (result == null) {
                readError = "Life couldn’t read that file."
                return@launch
            }
            if (result.candidates.isEmpty()) {
                readError = if (result.truncated) {
                    "That file is too large to import."
                } else {
                    "No website logins were found in that file."
                }
            } else {
                readError = null
                parsed = result
            }
        }
    }

    val written = (batchResult?.saved ?: 0) + (batchResult?.updated ?: 0)
    val summary = batchResult?.let(::loginImportSummary)
    val heading = when {
        summary != null -> summary.first
        isLit -> "Your logins are ready"
        else -> "Bring your logins"
    }
    val lead = when {
        summary != null -> summary.second
        isLit -> "Life asks before it signs in."
        else -> "Save a copy on this phone. You choose when Life signs in."
    }

    DayPage(
        heading = heading,
        lead = lead,
        picture = {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                DayLockPicture(isOn = isLit || written > 0)
                val errorText = readError
                if (errorText != null) {
                    Text(errorText, style = small(brand.flag))
                } else if (batchResult == null && !isLit) {
                    Text(
                        "Exported CSV files aren’t encrypted. Delete the file after importing.",
                        style = small(brand.muted),
                    )
                }
            }
        },
        foot = {
            if (isLit || written > 0) {
                Pill("Next", primary = true, Modifier.fillMaxWidth()) { leave(DayLeave.Next) }
            } else {
                Pill("Choose logins", primary = true, Modifier.fillMaxWidth()) {
                    readError = null
                    picker.launch(arrayOf("text/csv", "text/comma-separated-values", "text/plain"))
                }
                Spacer(Modifier.height(8.dp))
                Pill("Not now", primary = false, Modifier.fillMaxWidth()) { leave(DayLeave.Later) }
            }
        },
    )

    parsed?.let { result ->
        LoginImportReviewDialog(
            savedLogins = savedLogins,
            parsed = result,
            onDismiss = { parsed = null },
            onComplete = { outcome ->
                parsed = null
                batchResult = outcome
                if (outcome.saved + outcome.updated > 0) onImported()
            },
        )
    }
}
