package com.ericedouard.life.signin

import android.content.Context
import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream

/** Masks an account identifier for review lists while keeping enough context to recognize it. */
internal fun maskImportAccount(account: String): String {
    val trimmed = account.trim()
    if (trimmed.isEmpty()) return ""
    val at = trimmed.indexOf('@')
    if (at >= 0) {
        val local = trimmed.substring(0, at)
        val domain = trimmed.substring(at)
        return if (local.isEmpty()) domain else "${local.first()}•••$domain"
    }
    return if (trimmed.length <= 2) "${trimmed.first()}•••" else "${trimmed.first()}•••${trimmed.last()}"
}

/** Shared honest outcome summary used by both onboarding and Settings -> Security -> Saved logins. */
internal fun loginImportSummary(outcome: ImportBatchResult): Pair<String, String> {
    val written = outcome.saved + outcome.updated
    val title = when {
        written == 0 -> "Nothing was saved"
        written == 1 -> "1 login saved on this phone"
        else -> "$written logins saved on this phone"
    }
    val detail = buildList {
        if (written > 0) {
            add("Life hasn’t signed in anywhere. Delete the exported CSV file when you’re done.")
        }
        if (outcome.failed > 0) {
            add(
                if (written == 0) {
                    "${outcome.failed} couldn’t be saved. Check that a screen lock is set on this phone."
                } else {
                    "${outcome.failed} couldn’t be saved."
                },
            )
        }
        if (outcome.skipped > 0) {
            add("${outcome.skipped} already saved.")
        }
    }.ifEmpty { listOf("You can import logins anytime in Settings.") }.joinToString(" ")
    return title to detail
}

/** Reads at most [LoginImport.MAX_BYTES] + 1 bytes from [uri] and parses off the main thread. */
internal suspend fun readAndParseImportCsv(context: Context, uri: Uri): ImportParseResult? = withContext(Dispatchers.IO) {
    val bytes = runCatching {
        context.contentResolver.openInputStream(uri)?.use { input ->
            val maxRead = LoginImport.MAX_BYTES + 1
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            var total = 0
            while (total < maxRead) {
                val n = input.read(buffer, 0, minOf(buffer.size, maxRead - total))
                if (n <= 0) break
                out.write(buffer, 0, n)
                total += n
            }
            out.toByteArray()
        }
    }.getOrNull() ?: return@withContext null
    withContext(Dispatchers.Default) {
        LoginImport.parseGooglePasswordCsv(bytes)
    }
}

/** Shared review dialog for onboarding and Settings -> Security -> Saved logins. */
@Composable
internal fun LoginImportReviewDialog(
    savedLogins: SavedLogins,
    parsed: ImportParseResult,
    onDismiss: () -> Unit,
    onComplete: (ImportBatchResult) -> Unit,
) {
    OutOfRecents()
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var selectedIds by remember { mutableStateOf(emptySet<String>()) }
    var isSaving by remember { mutableStateOf(false) }

    val filtered = remember(parsed, query) {
        val q = query.trim().lowercase()
        if (q.isEmpty()) parsed.candidates else parsed.candidates.filter {
            it.site.lowercase().contains(q) || it.account.lowercase().contains(q)
        }
    }
    val selectedCandidates = remember(parsed, selectedIds) {
        parsed.candidates.filter { it.id in selectedIds }
    }
    val allFilteredSelected = filtered.isNotEmpty() && filtered.all { it.id in selectedIds }

    AlertDialog(
        onDismissRequest = { if (!isSaving) onDismiss() },
        title = { Text("Which logins should Life keep?") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (parsed.rejected > 0 || parsed.truncated) {
                    val word = if (parsed.rejected == 1) "entry" else "entries"
                    val note = buildList {
                        if (parsed.rejected > 0) add("${parsed.rejected} unsupported $word skipped.")
                        if (parsed.truncated) add("Only the first ${LoginImport.MAX_ROWS} rows were read.")
                    }.joinToString(" ")
                    Text(note, style = small(brand.muted))
                }
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    placeholder = { Text("Search sites") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("${selectedIds.size} selected", style = small(brand.muted))
                    TextButton(
                        enabled = !isSaving && filtered.isNotEmpty(),
                        onClick = {
                            selectedIds = if (allFilteredSelected) {
                                selectedIds - filtered.map { it.id }.toSet()
                            } else {
                                selectedIds + filtered.map { it.id }
                            }
                        },
                    ) {
                        Text(if (allFilteredSelected) "Clear" else "Select all")
                    }
                }
                LazyColumn(modifier = Modifier.fillMaxWidth().heightIn(max = 260.dp)) {
                    items(filtered, key = { it.id }) { candidate: ImportCandidate ->
                        val checked = candidate.id in selectedIds
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = !isSaving) {
                                    selectedIds = if (checked) selectedIds - candidate.id else selectedIds + candidate.id
                                }
                                .padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(
                                checked = checked,
                                enabled = !isSaving,
                                onCheckedChange = { isChecked ->
                                    selectedIds = if (isChecked) selectedIds + candidate.id else selectedIds - candidate.id
                                },
                            )
                            Column(modifier = Modifier.padding(start = 8.dp)) {
                                Text(candidate.site, style = body(brand.ink))
                                Text(maskImportAccount(candidate.account), style = small(brand.muted))
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            val count = selectedCandidates.size
            val label = when {
                isSaving -> "Saving…"
                count == 1 -> "Save 1 login"
                else -> "Save $count logins"
            }
            TextButton(
                enabled = !isSaving && selectedCandidates.isNotEmpty(),
                onClick = {
                    isSaving = true
                    scope.launch {
                        val outcome = savedLogins.importBatch(
                            selectedCandidates,
                            ImportConflictPolicy.KeepExisting,
                        )
                        isSaving = false
                        onComplete(outcome)
                    }
                },
            ) {
                Text(label)
            }
        },
        dismissButton = {
            TextButton(enabled = !isSaving, onClick = onDismiss) {
                Text("Cancel")
            }
        },
    )
}
