package com.ericedouard.life.signin

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.SecureTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalAutofillManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.App
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.AskForChange
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.RowButton
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsHeading
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.fieldColors
import com.ericedouard.life.settings.inset
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.Pill
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** What Life may use for him, on his yes each time: the payment cards kept on this phone, its logins, listed after his check
 * and never with a password, and the one 1Password vault he granted. */
@Composable
internal fun VaultPage(app: App) = PageFrame(app, "Your Vault", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Security)) }) { padding ->
    SettingsColumn(padding) {
        Said("On this phone, behind your screen lock. You approve each use.", isLarge = true)
        SettingsRow(app, SettingsPath.VaultSync, "Sync with your computer", "Choose which logins and cards to copy")
        SavedOnPhonePart(app)
        RetainedSessionsPart(app)
        OnePasswordPart(app)
    }
}

/** The paired computer's password kept behind strong biometrics for Run once (and Unlock): one row to delete it. */
@Composable
private fun ComputerPasswordPart(app: App, onKeptChanged: (Boolean) -> Unit) {
    var keptLink by remember { mutableStateOf<String?>(null) }
    var confirmDelete by remember { mutableStateOf<String?>(null) }
    var deleteFailed by remember { mutableStateOf(false) }

    fun refreshKept() {
        val next = app.store.pairedMacLink()?.takeIf { app.store.macPassword.isKept(it) }
        if (next != keptLink) {
            deleteFailed = false
            confirmDelete = null
        }
        keptLink = next
        onKeptChanged(next != null)
    }

    WhileInFront { refreshKept() }
    val link = keptLink ?: return
    PlainRow(
        "Computer password",
        "Kept on this phone for Unlock and Run once",
        trailing = { RowButton("Delete", "Delete the computer password") { confirmDelete = link } },
    )
    if (deleteFailed) Said("Couldn’t delete the computer password. Try again.", isProblem = true)
    confirmDelete?.let { expected ->
        AreYouSure(
            "Delete the computer password?",
            "You type it again the next time you unlock or run something.",
            "Delete",
            isDestructive = true,
        ) { isYes ->
            confirmDelete = null
            if (isYes) {
                deleteFailed = app.store.pairedMacLink() != expected || !app.store.unlockStore.forget(expected)
                if (!deleteFailed) refreshKept()
            }
        }
    }
}

@Composable
private fun SavedOnPhonePart(app: App) {
    val saved = app.store.savedLogins
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var count by remember { mutableStateOf<Int?>(null) }
    var cards by remember { mutableStateOf<List<SavedCard>>(emptyList()) }
    var hasComputerPassword by remember { mutableStateOf(false) }
    /** Null until his check let him see them. */
    var shown by remember { mutableStateOf<List<SavedLogin>?>(null) }
    var toDelete by remember { mutableStateOf<SavedLogin?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var importStatus by remember { mutableStateOf<String?>(null) }

    suspend fun read() {
        cards = saved.cards()
        val logins = saved.list()
        count = logins.size
        if (shown != null) shown = logins
    }

    val startImport = rememberLoginImport(saved, onProblem = { importStatus = it }) { outcome, isFile ->
        val (title, detail) = loginImportSummary(outcome, isFile)
        importStatus = "$title. $detail".trim()
        scope.launch { read() }
    }

    WhileInFront { read() }
    CardsPart(saved, cards, bringFromApp = startImport, reread = ::read)
    SettingsHeading("Logins")
    ComputerPasswordPart(app) { hasComputerPassword = it }
    PlainRow(
        "Saved on this phone",
        when (val number = count) {
            null -> null
            0 -> when {
                saved.wereLost -> SavedLogins.LOST
                hasComputerPassword -> null
                else -> "None yet. When Life asks you to sign in somewhere, tap Save login there. It needs a screen lock on this phone."
            }
            1 -> "1 login"
            else -> "$number logins"
        },
    )
    problem?.let { Said(it, isProblem = true) }
    if (shown != null) OutOfRecents()
    shown?.forEach { login ->
        PlainRow(login.site, login.account, trailing = { RowButton("Delete", "${login.account} on ${login.site}") { toDelete = login } })
    }
    if (shown == null && (count ?: 0) > 0) {
        Pill("Show logins", primary = true, Modifier.inset.padding(vertical = 4.dp)) {
            scope.launch {
                when (val outcome = app.store.ownerPrompt.check("See your saved logins")) {
                    is Outcome.NotPassed -> problem = outcome.why
                    is Outcome.Passed -> {
                        problem = null
                        shown = saved.list()
                    }
                }
            }
        }
    }
    toDelete?.let { login ->
        AreYouSure("Delete this login?", "${login.account} on ${login.site}", "Delete", isDestructive = true) { isYes ->
            toDelete = null
            if (isYes) scope.launch {
                problem = if (saved.delete(login)) null else "The login wasn’t deleted. Try again."
                read()
            }
        }
    }
    SettingsRow("Bring logins", "From your password app", open = startImport)
    importStatus?.let { Said(it) }
}

/** Explicitly opted-in retained browser sessions kept on his computer (`GET /sign-in/sessions`, `POST /sign-in/sessions/revoke`). */
@Composable
private fun RetainedSessionsPart(app: App) {
    val scope = rememberCoroutineScope()
    var sessions by remember { mutableStateOf<List<RetainedSession>>(emptyList()) }
    var toRevoke by remember { mutableStateOf<RetainedSession?>(null) }
    var readError by remember { mutableStateOf<String?>(null) }
    var revokeStatus by remember { mutableStateOf<String?>(null) }
    var isRevokeProblem by remember { mutableStateOf(false) }

    suspend fun read() {
        val api = app.store.api() ?: return
        try {
            sessions = api.readRetainedSessions()
            readError = null
        } catch (_: LifeError) {
            currentCoroutineContext().ensureActive()
            readError = "Life couldn’t check which sites are signed in."
        }
    }

    WhileInFront { read() }
    if (sessions.isEmpty() && readError == null && revokeStatus == null) return
    SettingsHeading("Signed in on your computer")
    sessions.forEach { session ->
        val detail = if (session.state == "revoking") "${session.account} · Signing out…" else session.account
        PlainRow(
            session.siteLabel,
            detail,
            trailing = { RowButton("Sign out", "${session.account} on ${session.siteLabel}") { toRevoke = session } },
        )
    }
    readError?.let { Said(it, isProblem = true) }
    revokeStatus?.let { Said(it, isProblem = isRevokeProblem) }
    toRevoke?.let { session ->
        AreYouSure(
            "Sign out on your computer?",
            "${session.account} on ${session.siteLabel}",
            "Sign out",
            isDestructive = true,
        ) { isYes ->
            toRevoke = null
            if (isYes) scope.launch {
                val api = app.store.api() ?: return@launch
                val outcome = try {
                    api.revokeRetainedSession(session.id)
                } catch (_: LifeError) {
                    currentCoroutineContext().ensureActive()
                    isRevokeProblem = true
                    revokeStatus = "Life couldn’t sign out of ${session.siteLabel}. Try again."
                    return@launch
                }
                isRevokeProblem = false
                revokeStatus = if (outcome == RevokeSessionOutcome.Pending) {
                    "Signing out of ${session.siteLabel} will finish once the browser closes."
                } else {
                    null
                }
                read()
            }
        }
    }
}

/** 1Password on his computer: a service account's token for one vault, pasted here, or disconnected. The token is in the
 * field alone, gone as it is sent and with the page: `rememberTextFieldState` would put it in the saved state. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun OnePasswordPart(app: App) {
    val openLink = LocalOpenLink.current
    val scope = rememberCoroutineScope()
    val autofill = LocalAutofillManager.current
    val isOutOfReach by app.store.answers.isOutOfReach.collectAsStateWithLifecycle()
    var status by remember { mutableStateOf<OnePassword?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var isBusy by remember { mutableStateOf(false) }
    var isConnecting by remember { mutableStateOf(false) }
    var token by remember { mutableStateOf(TextFieldState()) }
    // His newest tap on the switch, until his computer answers: apart from `isBusy`, so nothing on screen goes meanwhile.
    var pendingAutoSignIn by remember { mutableStateOf<Boolean?>(null) }

    suspend fun ask(step: suspend LifeAPI.() -> OnePassword) {
        if (isBusy) return
        isBusy = true
        try {
            status = (app.store.api() ?: throw LifeError.NotPaired).step()
            problem = null
            if (status?.connected == true) isConnecting = false
        } catch (e: LifeError) {
            currentCoroutineContext().ensureActive()
            problem = e.reason
            // It may have connected or disconnected: only his computer knows.
            if (e == LifeError.Unreachable) status = null
        } finally {
            isBusy = false
        }
    }
    fun setAutoSignIn(on: Boolean) {
        if (pendingAutoSignIn != null) return
        pendingAutoSignIn = on
        scope.launch {
            try {
                status = (app.store.api() ?: throw LifeError.NotPaired).setOnePasswordAutoSignIn(on)
                problem = null
            } catch (e: LifeError) {
                currentCoroutineContext().ensureActive()
                problem = e.reason
            } finally {
                pendingAutoSignIn = null
            }
        }
    }
    fun connect() {
        if (token.text.isBlank() || isBusy || isOutOfReach) return
        autofill?.cancel()
        scope.launch {
            ask {
                // Out of the field only now: had a check of 1Password begun meanwhile, it would still be there.
                val pasted = token.text.trim().toString()
                token = TextFieldState()
                connectOnePassword(pasted)
            }
        }
    }

    @Composable
    fun button(words: String, isPrimary: Boolean = false, onClick: () -> Unit) =
        Pill(words, isPrimary, Modifier.inset.padding(vertical = 4.dp), onClick = onClick)

    WhileInFront { ask { readOnePassword() } }
    val shown = status
    PlainRow("1Password", shown?.line ?: "Unknown")
    problem?.let { Said(it, isProblem = true) }
    when {
        isBusy -> Said(if (shown == null) "Checking 1Password on your computer…" else "One moment…")
        isOutOfReach -> Said("This needs your computer.")
        shown == null -> button("Try again") { scope.launch { ask { readOnePassword() } } }
        shown.connected -> {
            if (!shown.opFound || !shown.opSupported) {
                val action = if (shown.opFound) "Update" else "Install"
                Said("$action 1Password’s command line tool on your computer.", isProblem = true)
            }
            Said(
                "Life reads only the vault you granted to this service account. Disconnecting deletes the token from your computer " +
                    "and stops sign-ins in progress. Sites you chose to stay signed in to remain signed in.",
            )
            SwitchRow("Sign in without asking", AUTO_SIGN_IN_DETAIL, pendingAutoSignIn ?: shown.autoSignIn) { setAutoSignIn(it) }
            button("Disconnect") { scope.launch { ask { disconnectOnePassword() } } }
        }
        !shown.opFound || !shown.opSupported -> {
            Said(
                if (shown.opFound) "Update 1Password’s command-line tool (op) on your computer to 2.18 or later. You can still type a login on a card."
                else "Install 1Password’s command-line tool (op 2.18 or later) on your computer. You can still type a login on a card.",
            )
            button("Open 1Password’s guide") { openLink(TOOL_GUIDE) }
            button("Check again") { scope.launch { ask { readOnePassword() } } }
        }
        !isConnecting -> {
            Said("Life asks before it uses a login.")
            button("Connect", isPrimary = true) { isConnecting = true }
        }
        else -> {
            OutOfRecents()
            OutOfPasswordManager(listOf(token))
            STEPS.forEachIndexed { index, words -> Said("${index + 1}. $words") }
            button("Open 1Password’s guide") { openLink(ACCOUNT_GUIDE) }
            SecureTextField(
                token, Modifier.fillMaxWidth().inset.padding(vertical = 4.dp), label = { Text("Service account token") },
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
                onKeyboardAction = { connect() }, shape = RoundedCornerShape(Brand.panel), colors = fieldColors(),
            )
            if (token.text.isNotBlank()) button("Connect", isPrimary = true) { connect() }
        }
    }
}

private const val AUTO_SIGN_IN_DETAIL =
    "For a task you started, Life reads a site with the one saved login that matches, in a one-time session. " +
        "Codes, CAPTCHAs and anything beyond reading still ask you. A harmful page could make it ask for another " +
        "login in this vault, so keep sensitive ones out. Turning this off stops its sign-ins in progress."

private const val TOOL_GUIDE = "https://developer.1password.com/docs/cli/get-started/"
private const val ACCOUNT_GUIDE = "https://developer.1password.com/docs/service-accounts/get-started/"

/** The guide, in order. A service account never sees the built-in Personal or Private vault, which most people miss. */
private val STEPS = listOf(
    "Put the logins you want Life to use in a vault other than Personal or Private. 1Password never lets a service account see those.",
    "On 1password.com, open Developer, then Service Accounts, and create one with read access to that vault only.",
    "Copy the token it shows once, and paste it below.",
)
