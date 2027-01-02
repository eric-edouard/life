package com.ericedouard.life.signin

import android.content.Intent
import android.provider.Settings
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.SecureTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalAutofillManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.R
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.fieldColors
import com.ericedouard.life.settings.inset
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.MIN_TOUCH_TARGET_DP
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.holdsHeight
import com.ericedouard.life.ui.isReducedMotion
import com.ericedouard.life.ui.shouldStackRow
import com.ericedouard.life.ui.small
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** Pre-folded login entry prepared once per read so 300+ logins filter with zero per-keystroke allocations. */
internal data class IndexedLogin(
    val login: SavedLogin,
    val id: String,
    val folded: String,
)

internal fun indexLogins(logins: List<SavedLogin>): List<IndexedLogin> = logins.map { login ->
    IndexedLogin(
        login = login,
        id = "${login.site}|${login.account}",
        folded = "${login.site}\n${login.account}".lowercase(),
    )
}

/** A prompt or storage provider may deliver a result even after the page was locked. */
internal suspend fun readUnlockedLogins(
    checkOwner: suspend (String) -> Outcome,
    read: suspend () -> Result<List<SavedLogin>>,
    denied: (Outcome.NotPassed) -> Unit,
): Result<List<SavedLogin>>? {
    val outcome = checkOwner("See your saved logins")
    currentCoroutineContext().ensureActive()
    val result = when (outcome) {
        is Outcome.NotPassed -> {
            denied(outcome)
            return null
        }
        is Outcome.Passed -> read()
    }
    currentCoroutineContext().ensureActive()
    return result
}

internal fun removeDeletedLogins(index: List<IndexedLogin>, deleted: Set<String>): List<IndexedLogin> =
    if (deleted.isEmpty()) index else index.filterNot { it.id in deleted }

internal fun showLoginSearch(count: Int?, text: CharSequence): Boolean =
    (count ?: 0) > 8 || text.isNotEmpty()

/** Reuse the locked plates' composition slots when the words arrive. */
internal fun loginRowKey(index: Int, entry: IndexedLogin?): String =
    if (index < 4) "plate:$index" else requireNotNull(entry).id

/** Logins subpage (§5.2): locked plates in row geometry, smooth unlock choreography, instant lock on `ON_STOP`. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun VaultLoginsBody(
    saved: SavedLogins,
    summary: VaultSummary,
    checkOwner: suspend (String) -> Outcome,
    padding: PaddingValues,
) {
    OutOfRecents()
    val summaryState by summary.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val reducedMotion = isReducedMotion

    var unlockJob by remember { mutableStateOf<Job?>(null) }
    var isOpen by remember { mutableStateOf(false) }
    var animateUnlock by remember { mutableStateOf(true) }
    var isUnlockingBusy by remember { mutableStateOf(false) }
    var indexed by remember { mutableStateOf<List<IndexedLogin>>(emptyList()) }
    var count by remember { mutableStateOf(summaryState.logins.lastValue) }
    var hasScreenLock by remember { mutableStateOf(summaryState.hasScreenLock) }
    var wereLost by remember { mutableStateOf(summaryState.loginsWereLost) }
    var readFailed by remember {
        val initial = summaryState.logins
        mutableStateOf(initial is VaultSummary.Read.Failed && initial.last == null)
    }
    var statusText by remember { mutableStateOf<String?>(null) }
    var statusIsProblem by remember { mutableStateOf(false) }
    var search by remember { mutableStateOf(TextFieldState()) }
    var deletedIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var failedDeleteIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var toDelete by remember { mutableStateOf<IndexedLogin?>(null) }
    var isAdding by remember { mutableStateOf(false) }

    fun lockNow(animated: Boolean) {
        unlockJob?.cancel()
        unlockJob = null
        isUnlockingBusy = false
        animateUnlock = animated
        isOpen = false
        indexed = emptyList()
        search = TextFieldState()
        deletedIds = emptySet()
        failedDeleteIds = emptySet()
        toDelete = null
    }

    // Security invariant: lock open logins immediately on ON_STOP with NO animation.
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { lockNow(animated = false) }

    suspend fun refreshMetadata() {
        hasScreenLock = saved.hasScreenLock()
        wereLost = saved.wereLost
        val result = saved.readAvailableLogins()
        result.fold(
            onSuccess = { list ->
                readFailed = false
                count = list.size
                wereLost = saved.wereLost
                if (isOpen) {
                    indexed = indexLogins(list)
                }
            },
            onFailure = {
                if (isOpen) {
                    statusText = "Couldn’t refresh saved logins."
                    statusIsProblem = true
                } else if (count == null) {
                    readFailed = true
                }
            },
        )
        summary.refreshLocal()
    }

    WhileInFront { refreshMetadata() }

    val startImport = rememberLoginImport(saved, onProblem = { why ->
        statusText = why
        statusIsProblem = why != null
    }) { outcome, isFile ->
        val (title, detail) = loginImportSummary(outcome, isFile)
        statusText = "$title. $detail".trim()
        statusIsProblem = false
        scope.launch { refreshMetadata() }
    }

    fun unlock() {
        if (unlockJob?.isActive == true || !hasScreenLock) return
        statusText = null
        statusIsProblem = false
        unlockJob = scope.launch {
            val busyJob = launch {
                delay(300L)
                isUnlockingBusy = true
            }
            val result = readUnlockedLogins(checkOwner, saved::readAvailableLogins) { outcome ->
                if (outcome != Outcome.NotPassed.cancelled) {
                    statusText = "Couldn’t confirm it’s you. Try again."
                    statusIsProblem = true
                }
            }
            busyJob.cancel()
            isUnlockingBusy = false
            result?.fold(
                onSuccess = { list ->
                    count = list.size
                    if (list.isNotEmpty()) {
                        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                        indexed = indexLogins(list)
                        deletedIds = emptySet()
                        failedDeleteIds = emptySet()
                        animateUnlock = true
                        isOpen = true
                    }
                    summary.refreshLocal()
                },
                onFailure = { readFailed = true },
            )
        }
    }

    val query = search.text.trim().toString()
    val foldedQuery = query.lowercase()
    val visibleLogins = remember(indexed, foldedQuery, isOpen) {
        if (!isOpen) emptyList()
        else if (foldedQuery.isEmpty()) indexed
        else indexed.filter { foldedQuery in it.folded }
    }
    LaunchedEffect(foldedQuery) {
        if (deletedIds.isNotEmpty()) {
            indexed = removeDeletedLogins(indexed, deletedIds)
            deletedIds = emptySet()
        }
        failedDeleteIds = emptySet()
    }

    val knownCount = count
    val isEmpty = hasScreenLock && !readFailed && knownCount == 0 && !isOpen
    val plateCount = minOf(4, knownCount ?: 0)
    // Reserve the search field's minimum height before the unlock button gives way to it.
    val slotHeight = if (showLoginSearch(knownCount, search.text)) 56.dp else 52.dp

    Box(Modifier.fillMaxSize().imePadding(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier.widthIn(max = READING_WIDTH).fillMaxWidth().padding(horizontal = 4.dp),
            contentPadding = padding,
        ) {
                item(key = "header") {
                    Said("Life asks before it uses one.", isLarge = true)
                    VaultActionPair(
                        firstLabel = "Add a login",
                        firstPrimary = false,
                        firstEnabled = hasScreenLock,
                        firstTag = "vault.addLogin",
                        onFirst = { isAdding = true },
                        secondLabel = "Bring logins",
                        secondPrimary = isEmpty,
                        secondEnabled = hasScreenLock,
                        secondTag = "vault.bringLogins",
                        onSecond = startImport,
                        modifier = Modifier.testTag("vault.logins.actions"),
                    )
                }

                when {
                    !hasScreenLock -> item(key = "no-lock") {
                        Said("Set a screen lock in Settings, then try again.", isProblem = true)
                        Said("Logins saved before are erased when the screen lock is turned off.")
                        Pill("Open security settings", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                            context.startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS))
                        }
                    }

                    readFailed -> item(key = "read-failed") {
                        Said("Couldn’t read saved logins.", isProblem = true)
                        Pill("Try again", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                            scope.launch { refreshMetadata() }
                        }
                    }

                    isEmpty -> item(key = "empty") {
                        if (wereLost) Said(SavedLogins.LOST, isProblem = true)
                        Said("None yet. You can also tap Save login when Life asks you to sign in.")
                        statusText?.let { VaultStatusLine(it, isProblem = statusIsProblem) }
                    }

                    else -> {
                        item(key = "slot") {
                            Box(
                                Modifier
                                    .fillMaxWidth()
                                    .inset
                                    .padding(vertical = 6.dp)
                                    .heightIn(min = slotHeight)
                                    .testTag("vault.logins.slot"),
                                contentAlignment = Alignment.CenterStart,
                            ) {
                                if (!isOpen) {
                                    Pill(
                                        text = "Show with screen lock",
                                        primary = true,
                                        modifier = Modifier.fillMaxWidth().testTag("vault.logins.show"),
                                        enabled = knownCount != null && knownCount > 0,
                                        isBusy = isUnlockingBusy,
                                        onClick = ::unlock,
                                    )
                                } else {
                                    Row(
                                        Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        if (showLoginSearch(knownCount, search.text)) {
                                            TextField(
                                                state = search,
                                                modifier = Modifier.weight(1f).testTag("vault.logins.search"),
                                                placeholder = { Text("Search ${knownCount ?: indexed.size} logins") },
                                                leadingIcon = {
                                                    Icon(painterResource(R.drawable.ic_search), contentDescription = null, modifier = Modifier.size(18.dp))
                                                },
                                                lineLimits = TextFieldLineLimits.SingleLine,
                                                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Search),
                                                shape = RoundedCornerShape(22.dp),
                                                colors = fieldColors(),
                                            )
                                        } else {
                                            val n = knownCount ?: indexed.size
                                            BasicText(
                                                if (n == 1) "1 login" else "$n logins",
                                                Modifier.weight(1f),
                                                style = body(Brand.current.muted),
                                            )
                                        }
                                        VaultRowPill(
                                            label = "Lock",
                                            contentDescription = "Lock logins",
                                            modifier = Modifier.testTag("vault.logins.lock"),
                                            onClick = { lockNow(animated = true) },
                                        )
                                    }
                                }
                            }
                            if (statusText != null) {
                                VaultStatusLine(statusText, isProblem = statusIsProblem)
                            }
                        }

                        items(
                            count = if (isOpen) visibleLogins.size else plateCount,
                            key = { loginRowKey(it, visibleLogins.getOrNull(it)) },
                        ) { idx ->
                            val item = visibleLogins.getOrNull(idx)
                            LoginPlateRow(
                                index = idx,
                                entry = item,
                                isOpen = isOpen,
                                animateUnlock = animateUnlock,
                                reducedMotion = reducedMotion,
                                isDeleted = item != null && item.id in deletedIds,
                                deleteFailed = item != null && item.id in failedDeleteIds,
                                onDelete = { toDelete = item },
                            )
                        }
                        if (!isOpen && knownCount != null && knownCount > 0) {
                            item(key = "locked-count") {
                                val label = if (knownCount == 1) "1 login, locked" else "$knownCount logins, locked"
                                Box(Modifier.fillMaxWidth().padding(top = 8.dp), contentAlignment = Alignment.Center) {
                                    BasicText(label, style = small(Brand.current.muted))
                                }
                            }
                        } else if (isOpen && visibleLogins.isEmpty() && query.isNotEmpty()) {
                            item(key = "no-match") {
                                Said("No login matches “$query”.")
                            }
                        }
                    }
                }
            }
    }

    if (isAdding) {
        AddLoginDialog(
            saved = saved,
            onDismiss = { isAdding = false },
            onSaved = {
                isAdding = false
                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                scope.launch { refreshMetadata() }
            },
        )
    }

    toDelete?.let { item ->
        val base = "${item.login.account} on ${item.login.site}"
        val message = if (summaryState.compared != null) {
            "$base\n\nA copy on your computer stays. Delete that in Sync."
        } else base
        AreYouSure("Delete this login?", message, "Delete", isDestructive = true) { isYes ->
            toDelete = null
            if (isYes) scope.launch {
                val ok = saved.delete(item.login)
                if (ok) {
                    failedDeleteIds = failedDeleteIds - item.id
                    deletedIds = deletedIds + item.id
                    count = (count ?: 1).minus(1).coerceAtLeast(0)
                    summary.refreshLocal()
                } else {
                    failedDeleteIds = failedDeleteIds + item.id
                }
            }
        }
    }
}

private val PLATE_BAR_FRACTIONS = floatArrayOf(0.56f, 0.38f, 0.50f, 0.44f)

/** One login row that shares exact geometry with its locked plate so unlock writes words in place (§6). */
@Composable
private fun LoginPlateRow(
    index: Int,
    entry: IndexedLogin?,
    isOpen: Boolean,
    animateUnlock: Boolean,
    reducedMotion: Boolean,
    isDeleted: Boolean,
    deleteFailed: Boolean,
    onDelete: () -> Unit,
) {
    val brand = Brand.current
    val staggerMs = if (reducedMotion || !animateUnlock) 0 else minOf(index, 3) * 40
    val openDelayMs = if (!isOpen || reducedMotion || !animateUnlock) 0 else if (index < 4) staggerMs else 240
    val durationMs = if (!animateUnlock) 0 else if (reducedMotion) 200 else 300

    val wordsAlpha by animateFloatAsState(
        targetValue = if (isOpen) 1f else 0f,
        animationSpec = tween(durationMillis = durationMs, delayMillis = openDelayMs),
        label = "loginWordsAlpha",
    )
    val bedAlpha by animateFloatAsState(
        targetValue = if (isOpen) 0f else 1f,
        animationSpec = tween(durationMillis = durationMs, delayMillis = if (isOpen && !reducedMotion && animateUnlock) 120 else 0),
        label = "loginBedAlpha",
    )
    val density = LocalDensity.current
    val stackTrailing = shouldStackRow(density.fontScale, hasTrailing = true)
    // Reserve the same two lines and Delete target before names are visible, including stacked large text.
    val wordsHeight = with(density) { body(brand.ink).lineHeight.toDp() + small(brand.muted).lineHeight.toDp() }
    val deleteHeight = maxOf(MIN_TOUCH_TARGET_DP.dp, with(density) { small(brand.ink).lineHeight.toDp() } + 20.dp)
    val contentHeight = if (stackTrailing) wordsHeight + 8.dp + deleteHeight else maxOf(wordsHeight, deleteHeight)

    Box(
        Modifier
            .fillMaxWidth()
            .inset
            .padding(vertical = 3.dp)
            .holdsHeight(isDeleted)
            .heightIn(min = contentHeight + 16.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(brand.tint.copy(alpha = brand.tint.alpha * bedAlpha))
            .alpha(if (isDeleted) 0.55f else 1f)
            .padding(horizontal = 8.dp, vertical = 8.dp),
    ) {
        if (!isOpen || (animateUnlock && bedAlpha > 0f)) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = if (stackTrailing) wordsHeight else contentHeight)
                    .graphicsLayer { alpha = bedAlpha }.clearAndSetSemantics {},
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.size(32.dp), contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.ic_key), contentDescription = null, modifier = Modifier.size(18.dp), tint = brand.ink)
                }
                Box(
                    Modifier
                        .fillMaxWidth(PLATE_BAR_FRACTIONS[index % PLATE_BAR_FRACTIONS.size])
                        .height(10.dp)
                        .clip(RoundedCornerShape(5.dp))
                        .background(brand.muted.copy(alpha = 0.4f)),
                )
            }
        }
        if (isOpen && entry != null) {
            val rowWords: @Composable (Modifier) -> Unit = { m ->
                Row(
                    m.graphicsLayer { alpha = wordsAlpha },
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    VaultLetterTile(entry.login.site)
                    Column(Modifier.weight(1f)) {
                        BasicText(entry.login.site, style = body(brand.ink))
                        key(entry.id) {
                            AnimatedContent(
                                targetState = Triple(isDeleted, deleteFailed, entry.login.account),
                                transitionSpec = { Motion.replaces(reducedMotion) },
                                label = "loginDetailReplace",
                            ) { (deleted, failed, account) ->
                                val detailText = when {
                                    deleted -> "Deleted"
                                    failed -> "Couldn’t delete this login."
                                    else -> account
                                }
                                val color = if (failed && !deleted) brand.flag else brand.muted
                                BasicText(
                                    detailText,
                                    maxLines = if (deleted || failed) Int.MAX_VALUE else 1,
                                    overflow = TextOverflow.MiddleEllipsis,
                                    style = small(color),
                                )
                            }
                        }
                    }
                }
            }

            if (stackTrailing) {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    rowWords(Modifier.fillMaxWidth().heightIn(min = wordsHeight))
                    if (!isDeleted) {
                        Box(Modifier.align(Alignment.End)) {
                            VaultRowPill("Delete", "Delete ${entry.login.site}, ${entry.login.account}", onClick = onDelete)
                        }
                    }
                }
            } else {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    rowWords(Modifier.weight(1f))
                    if (!isDeleted) {
                        VaultRowPill("Delete", "Delete ${entry.login.site}, ${entry.login.account}", onClick = onDelete)
                    }
                }
            }
        }
    }
}

/** Manual login entry dialog (§5.2): twin of [AddCardDialog]; clears password on `ON_STOP`, save, and close. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AddLoginDialog(
    saved: SavedLogins,
    onDismiss: () -> Unit,
    onSaved: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val autofill = LocalAutofillManager.current
    val website = remember { TextFieldState() }
    val account = remember { TextFieldState() }
    var password by remember { mutableStateOf(TextFieldState()) }
    var problem by remember { mutableStateOf<String?>(null) }
    var isSaving by remember { mutableStateOf(false) }
    var needsScreenLock by remember { mutableStateOf(false) }

    // Clear typed password on background; Website and Username stay across a background trip (§5.2).
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { password = TextFieldState() }
    WhileInFront {
        if (needsScreenLock && saved.hasScreenLock()) {
            needsScreenLock = false
            problem = null
        }
    }
    OutOfRecents()
    OutOfPasswordManager(listOf(password), beside = account)

    fun save() {
        if (isSaving) return
        val siteText = website.text.toString()
        val accountText = account.text.toString()
        val passwordText = password.text.toString()
        if (LoginImport.login(siteText, "a", "p") == null) {
            problem = "Type the address of an https website."
            return
        }
        val candidate = LoginImport.login(siteText, accountText, passwordText)
        if (candidate == null) {
            problem = "Check the website, username and password."
            return
        }
        autofill?.cancel()
        isSaving = true
        problem = null
        scope.launch {
            val result = saved.importBatch(listOf(candidate))
            isSaving = false
            when {
                result.saved == 1 || result.updated == 1 -> {
                    password = TextFieldState()
                    onSaved()
                }
                result.skipped == 1 -> {
                    problem = "Life already has this login. Delete it first if the password changed."
                }
                result.refusal == VaultRefusal.Cancelled -> {
                    problem = null
                }
                result.refusal == VaultRefusal.NoScreenLock -> {
                    problem = "Set a screen lock, then save again."
                    needsScreenLock = true
                }
                else -> {
                    problem = "Couldn’t save this login. Nothing was changed."
                }
            }
        }
    }

    AlertDialog(
        onDismissRequest = {
            if (!isSaving) {
                password = TextFieldState()
                onDismiss()
            }
        },
        title = { Text("Add a login") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(10.dp)) {
                Text(
                    "Saved on this phone, behind your screen lock. Life asks before it uses it.",
                    style = small(Brand.current.muted),
                )
                TextField(
                    state = website,
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("Website") },
                    lineLimits = TextFieldLineLimits.SingleLine,
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
                    shape = RoundedCornerShape(Brand.panel),
                    colors = fieldColors(),
                )
                Text(
                    "The address of its sign-in page, like accounts.shop.example.",
                    style = small(Brand.current.muted),
                )
                TextField(
                    state = account,
                    modifier = Modifier.fillMaxWidth().semantics { contentType = ContentType.Username },
                    label = { Text("Username or email") },
                    lineLimits = TextFieldLineLimits.SingleLine,
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
                    shape = RoundedCornerShape(Brand.panel),
                    colors = fieldColors(),
                )
                SecureTextField(
                    state = password,
                    modifier = Modifier.fillMaxWidth().semantics { contentType = ContentType.Password },
                    label = { Text("Password") },
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                    onKeyboardAction = { save() },
                    shape = RoundedCornerShape(Brand.panel),
                    colors = fieldColors(),
                )
                problem?.let { Text(it, Modifier.testTag("vault.login.problem"), style = small(Brand.current.flag)) }
            }
        },
        confirmButton = {
            SaveButton(
                words = if (isSaving) "Saving" else "Save with screen lock",
                isEnabled = !isSaving && website.text.isNotBlank() && account.text.isNotBlank() && password.text.isNotEmpty(),
                needsScreenLock = needsScreenLock,
                save = ::save,
                modifier = Modifier.testTag("vault.login.save"),
            )
        },
        dismissButton = {
            TextButton(
                enabled = !isSaving,
                onClick = {
                    password = TextFieldState()
                    onDismiss()
                },
            ) { Text("Cancel") }
        },
    )
}
