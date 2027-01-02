package com.ericedouard.life.signin

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.credentials.providerevents.ProviderEventsManager
import androidx.credentials.providerevents.exception.ImportCredentialsCancellationException
import androidx.credentials.providerevents.exception.ImportCredentialsException
import androidx.credentials.providerevents.exception.ImportCredentialsNoExportOptionException
import androidx.credentials.providerevents.exception.ImportCredentialsProviderConfigurationException
import androidx.credentials.providerevents.transfer.CredentialTypes
import androidx.credentials.providerevents.transfer.ImportCredentialsRequest
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.small
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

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

internal fun importAccountLabels(candidates: List<ImportCandidate>): Map<String, String> = buildMap {
    candidates.groupBy { it.site to maskImportAccount(it.account) }.values.forEach { group ->
        group.forEachIndexed { index, login ->
            val suffix = if (group.size > 1) " · Account ${index + 1}" else ""
            put(login.id, maskImportAccount(login.account) + suffix)
        }
    }
}

/** What an import did, in words. */
internal fun loginImportSummary(outcome: ImportBatchResult, isFile: Boolean): Pair<String, String> {
    val cards = outcome.cards ?: ImportBatchResult(0, 0, 0, 0)
    val written = outcome.saved + outcome.updated + cards.saved
    val skipped = outcome.skipped + cards.skipped
    val failed = outcome.failed + cards.failed
    val title = when {
        written == 0 -> if (skipped == 1) "Life already has this ${if (cards.skipped == 1) "card" else "login"}" else "Life already has them"
        else -> "${loginsAndCards(outcome.saved + outcome.updated, cards.saved)} saved on this phone"
    }
    val detail = buildList {
        if (written > 0) add(if (cards.saved == 0) "Life hasn’t signed in anywhere. It asks you first." else "Life hasn’t used any of it. It asks you first.")
        if (outcome.updated > 0) add("${outcome.updated} had a newer password.")
        if (skipped > 0 && written > 0) add(if (skipped == 1) "1 was already here." else "$skipped were already here.")
        if (failed > 0) add("$failed couldn’t be saved.")
        if (isFile) add("Delete the file now: anyone who opens it can read your passwords.")
    }.joinToString(" ")
    return title to detail
}

/** Why nothing was saved, said where he tapped Save. Null after his own Cancel. */
internal fun saveProblem(refusal: VaultRefusal?): String? = when (refusal) {
    VaultRefusal.Cancelled -> null
    VaultRefusal.NoScreenLock -> "Set a screen lock, then save again."
    VaultRefusal.TooManyTries -> "Too many tries. Lock this phone, open it, then save again."
    null -> "Nothing was saved. Try again."
}

/** Save, or the way to a screen lock while this phone is known to have none. */
@Composable
internal fun SaveButton(
    words: String,
    isEnabled: Boolean,
    needsScreenLock: Boolean,
    save: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    if (needsScreenLock) {
        TextButton(onClick = { context.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS)) }, modifier = modifier) { Text("Open security settings") }
    } else {
        TextButton(enabled = isEnabled, onClick = save, modifier = modifier) { Text(words) }
    }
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

/** Shared review dialog for onboarding and Settings -> Security -> Your Vault. */
@Composable
internal fun LoginImportReviewDialog(
    savedLogins: SavedLogins,
    parsed: ImportParseResult,
    isFile: Boolean,
    onDismiss: () -> Unit,
    onComplete: (ImportBatchResult) -> Unit,
) {
    OutOfRecents()
    val brand = Brand.current
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    // He picked them in the other app a moment ago; a file holds whatever it holds.
    var selectedIds by remember { mutableStateOf(if (isFile) emptySet() else parsed.candidates.map { it.id }.toSet()) }
    var selectedCards by remember { mutableStateOf(parsed.cards.indices.toSet()) }
    var isSaving by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var needsScreenLock by remember { mutableStateOf(false) }
    // Back with a screen lock set: only his next tap saves.
    WhileInFront {
        if (needsScreenLock && savedLogins.hasScreenLock()) {
            needsScreenLock = false
            problem = null
        }
    }

    val labels = remember(parsed) { importAccountLabels(parsed.candidates) }
    val filteredCards = parsed.cards.indices.filter { parsed.cards[it].face.name.contains(query.trim(), ignoreCase = true) }
    val filtered = remember(parsed, query) {
        val q = query.trim().lowercase()
        if (q.isEmpty()) parsed.candidates else parsed.candidates.filter {
            it.site.lowercase().contains(q) || it.account.lowercase().contains(q)
        }
    }
    val selectedCandidates = remember(parsed, selectedIds) {
        parsed.candidates.filter { it.id in selectedIds }
    }
    val hasFound = filtered.isNotEmpty() || filteredCards.isNotEmpty()
    val allFilteredSelected = hasFound && filtered.all { it.id in selectedIds } && selectedCards.containsAll(filteredCards)

    AlertDialog(
        onDismissRequest = { if (!isSaving) onDismiss() },
        title = { Text("${loginsAndCards(parsed.candidates.size, parsed.cards.size)} arrived") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val note = buildList {
                    add(if (isFile) "Tap the ones Life should keep." else "Tap any you want to leave out.")
                    if (parsed.rejected == 1) add("1 other item stays behind: Life takes website logins and valid cards only.")
                    if (parsed.rejected > 1) add("${parsed.rejected} other items stay behind: Life takes website logins and valid cards only.")
                    if (parsed.truncated) add("Only the first ${LoginImport.MAX_ROWS} fit in one go.")
                }.joinToString(" ")
                Text(note, style = small(brand.muted))
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    placeholder = { Text("Search") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // In the count's place, so nothing under it moves. Save counts them too.
                    Text(
                        problem ?: "${selectedIds.size + selectedCards.size} selected",
                        Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite },
                        style = small(if (problem == null) brand.muted else brand.flag),
                    )
                    TextButton(
                        enabled = !isSaving && hasFound,
                        onClick = {
                            selectedCards = if (allFilteredSelected) selectedCards - filteredCards.toSet() else selectedCards + filteredCards
                            selectedIds = if (allFilteredSelected) {
                                selectedIds - filtered.map { it.id }.toSet()
                            } else {
                                selectedIds + filtered.map { it.id }
                            }
                        },
                    ) {
                        Text(if (allFilteredSelected) "Deselect all" else "Select all")
                    }
                }
                LazyColumn(modifier = Modifier.fillMaxWidth().heightIn(max = 260.dp)) {
                    items(filteredCards, key = { it.toString() }) { card ->
                        val face = parsed.cards[card].face
                        val matches = parsed.cards.indices.filter { parsed.cards[it].face == face }
                        val suffix = if (matches.size > 1) " · Card ${matches.indexOf(card) + 1}" else ""
                        Choice(face.name + suffix, face.expires, card in selectedCards, isEnabled = !isSaving) { isChecked ->
                            selectedCards = if (isChecked) selectedCards + card else selectedCards - card
                        }
                    }
                    items(filtered, key = { it.id }) { candidate: ImportCandidate ->
                        Choice(candidate.site, labels.getValue(candidate.id), candidate.id in selectedIds, isEnabled = !isSaving) { isChecked ->
                            selectedIds = if (isChecked) selectedIds + candidate.id else selectedIds - candidate.id
                        }
                    }
                }
            }
        },
        confirmButton = {
            val label = if (isSaving) "Saving…" else "Save ${loginsAndCards(selectedCandidates.size, selectedCards.size)}"
            SaveButton(label, !isSaving && (selectedCandidates.isNotEmpty() || selectedCards.isNotEmpty()), needsScreenLock, save = {
                isSaving = true
                problem = null
                scope.launch {
                    val outcome = savedLogins.importBatch(selectedCandidates, parsed.cards.filterIndexed { index, _ -> index in selectedCards })
                    isSaving = false
                    // All of it is saved or none: with none, what he picked stays for his next tap.
                    if (outcome.failed + (outcome.cards?.failed ?: 0) > 0) {
                        problem = saveProblem(outcome.refusal)
                        needsScreenLock = outcome.refusal == VaultRefusal.NoScreenLock
                    } else {
                        onComplete(outcome)
                    }
                }
            })
        },
        dismissButton = {
            TextButton(enabled = !isSaving, onClick = onDismiss) {
                Text("Cancel")
            }
        },
    )
}

/** One thing that arrived, kept or left out by a tap anywhere on it. */
@Composable
private fun Choice(title: String, detail: String, isChecked: Boolean, isEnabled: Boolean, set: (Boolean) -> Unit) {
    val brand = Brand.current
    Row(
        modifier = Modifier.fillMaxWidth().clickable(enabled = isEnabled) { set(!isChecked) }.padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked = isChecked, enabled = isEnabled, onCheckedChange = set)
        Column(modifier = Modifier.padding(start = 8.dp)) {
            Text(title, style = body(brand.ink))
            Text(detail, style = small(brand.muted))
        }
    }
}

/** The way in for logins and cards, the same in setup and Settings: Android's own list of password apps, then what arrived to look
 * over. With no app to send them, or when he asks, a file with how to get it. Returns what starts it. */
@Composable
internal fun rememberLoginImport(savedLogins: SavedLogins, onProblem: (String?) -> Unit, onDone: (ImportBatchResult, isFile: Boolean) -> Unit): () -> Unit {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var arrived by remember { mutableStateOf<Pair<ImportParseResult, Boolean>?>(null) }
    var fileWhy by remember { mutableStateOf<String?>(null) }
    var isAsking by remember { mutableStateOf(false) }

    fun receive(parsed: ImportParseResult?, isFile: Boolean) {
        val why = when {
            parsed == null -> if (isFile) "Life couldn’t read that file." else "Nothing arrived. Try again."
            parsed.candidates.isNotEmpty() || parsed.cards.isNotEmpty() -> {
                arrived = parsed to isFile
                return
            }
            !isFile -> "None of what arrived was a website login or a valid card."
            parsed.truncated -> "That file is too large to import."
            else -> "No website logins were found in that file."
        }
        // For a file, the same step again, to choose another.
        if (isFile) fileWhy = why else onProblem(why)
    }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) scope.launch { receive(readAndParseImportCsv(context, uri), isFile = true) }
    }

    fileWhy?.let { why ->
        AlertDialog(
            onDismissRequest = { fileWhy = null },
            title = { Text("Bring them in a file") },
            text = { Text("$why\n\n$FILE_STEPS") },
            confirmButton = {
                TextButton(onClick = {
                    fileWhy = null
                    picker.launch(arrayOf("text/csv", "text/comma-separated-values", "text/plain"))
                }) { Text("Choose file") }
            },
            dismissButton = { TextButton(onClick = { fileWhy = null }) { Text("Cancel") } },
        )
    }
    arrived?.let { (parsed, isFile) ->
        LoginImportReviewDialog(savedLogins, parsed, isFile, onDismiss = { arrived = null }) { outcome ->
            arrived = null
            onDone(outcome, isFile)
        }
    }

    return {
        if (!isAsking) {
            isAsking = true
            onProblem(null)
            scope.launch {
                try {
                    val json = ProviderEventsManager.create(context).importCredentials(
                        context,
                        ImportCredentialsRequest(
                            setOf(CredentialTypes.CREDENTIAL_TYPE_BASIC_AUTH, CredentialTypes.CREDENTIAL_TYPE_CREDIT_CARD), emptySet(),
                        ),
                    ).response.responseJson
                    receive(withContext(Dispatchers.Default) { LoginImport.parseTransfer(json) }, isFile = false)
                } catch (_: ImportCredentialsCancellationException) {
                    // He closed the list: his app may not be in it.
                    fileWhy = "Your app wasn’t in the list?"
                } catch (_: ImportCredentialsNoExportOptionException) {
                    fileWhy = "No app on this phone can send its logins to Life yet."
                } catch (_: ImportCredentialsProviderConfigurationException) {
                    fileWhy = "This phone can’t move logins between apps."
                } catch (_: ImportCredentialsException) {
                    fileWhy = "The other app didn’t send its logins."
                } finally {
                    isAsking = false
                }
            }
        }
    }
}

/** Google's own words for its phone app (help page of Chrome on Android). */
private const val FILE_STEPS = "In Chrome:\n1. Tap More, then Settings\n2. Tap Autofill and passwords\n3. Tap Google Password Manager, then Settings\n" +
    "4. Tap Export passwords\n\nIn another app, look for Export and pick CSV, the kind of file Life reads.\n\nAnyone who opens that file can read your passwords. Delete it once your logins are here."
