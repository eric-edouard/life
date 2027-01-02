package com.ericedouard.life.signin

import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.SecureTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalAutofillManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.R
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.fieldColors
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import com.ericedouard.life.ui.title
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** Dedicated pushed 1Password page (§5.6) with Disconnect confirmation and `ON_STOP` token wipe. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun VaultOnePasswordBody(
    summary: VaultSummary,
    api: () -> LifeAPI?,
    isOutOfReach: Boolean,
    openSites: () -> Unit,
    padding: PaddingValues,
) {
    OutOfRecents()
    val summaryState by summary.state.collectAsStateWithLifecycle()
    val openLink = LocalOpenLink.current
    val scope = rememberCoroutineScope()
    val autofill = LocalAutofillManager.current

    var status by remember { mutableStateOf(summaryState.onePassword.lastValue) }
    var isInitialReading by remember { mutableStateOf(status == null) }
    var showReadingSpinner by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var isBusy by remember { mutableStateOf(false) }
    var isCheckingToken by remember { mutableStateOf(false) }
    var isPasting by remember { mutableStateOf(false) }
    var confirmDisconnect by remember { mutableStateOf(false) }
    var justDisconnected by remember { mutableStateOf(false) }
    var token by remember { mutableStateOf(TextFieldState()) }
    var pendingAutoSignIn by remember { mutableStateOf<Boolean?>(null) }

    // Clear token on background and on dispose (§5.6 & §8).
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { token = TextFieldState() }
    DisposableEffect(Unit) { onDispose { token = TextFieldState() } }

    LaunchedEffect(isInitialReading) {
        if (isInitialReading) {
            delay(300L)
            showReadingSpinner = true
        } else {
            showReadingSpinner = false
        }
    }

    suspend fun ask(step: suspend LifeAPI.() -> OnePassword, isConnect: Boolean = false) {
        if (isBusy) return
        isBusy = true
        if (isConnect) isCheckingToken = true
        try {
            val fresh = (api() ?: throw LifeError.NotPaired).step()
            status = fresh
            summary.updateOnePassword(fresh)
            problem = null
            if (fresh.connected) {
                isPasting = false
                justDisconnected = false
            }
        } catch (e: LifeError) {
            currentCoroutineContext().ensureActive()
            problem = e.reason
            if (e == LifeError.Unreachable) status = null
        } finally {
            isBusy = false
            isCheckingToken = false
            isInitialReading = false
        }
    }

    fun setAutoSignIn(on: Boolean) {
        if (pendingAutoSignIn != null) return
        pendingAutoSignIn = on
        scope.launch {
            try {
                val fresh = (api() ?: throw LifeError.NotPaired).setOnePasswordAutoSignIn(on)
                status = fresh
                summary.updateOnePassword(fresh)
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
            ask(step = {
                val pasted = token.text.trim().toString()
                token = TextFieldState()
                connectOnePassword(pasted)
            }, isConnect = true)
        }
    }

    WhileInFront { ask({ readOnePassword() }) }

    val shown = status
    val isHealthyConnected = shown != null && shown.connected && shown.opFound && shown.opSupported
    val hasRetainedSites = !summaryState.retainedSessions.lastValue.isNullOrEmpty()

    SettingsColumn(padding) {
            if (!isLargeText) {
                OnePasswordRelayPicture(isConnected = isHealthyConnected)
            }

            when {
                isInitialReading && shown == null -> {
                    if (showReadingSpinner) {
                        Box(Modifier.fillMaxWidth().padding(vertical = 32.dp), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = Brand.current.muted)
                        }
                    }
                }

                shown == null -> {
                    StageTitle("1Password", "Your computer isn’t answering.")
                    Pill(
                        "Try again",
                        primary = true,
                        modifier = Modifier.fillMaxWidth().inset.padding(vertical = 8.dp).testTag("settings.vault.1password.retry"),
                        isBusy = isBusy,
                    ) { scope.launch { ask({ readOnePassword() }) } }
                    VaultStatusLine(problem, isProblem = problem != null)
                }

                shown.connected && (!shown.opFound || !shown.opSupported) -> {
                    StageTitle(
                        "1Password needs attention",
                        "The connection is still saved, but sign-ins won’t work until op 2.18 or later is on your computer.",
                    )
                    OnePasswordFacts(shown)
                    Pill(
                        "Check again",
                        primary = true,
                        modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp).testTag("settings.vault.1password.check"),
                        isBusy = isBusy,
                    ) { scope.launch { ask({ readOnePassword() }) } }
                    Pill(
                        "Disconnect",
                        primary = false,
                        modifier = Modifier.fillMaxWidth().inset.padding(vertical = 4.dp).testTag("settings.vault.1password.disconnect"),
                        enabled = !isBusy && !isOutOfReach,
                    ) { confirmDisconnect = true }
                    VaultStatusLine(problem, isProblem = problem != null)
                }

                shown.connected -> {
                    val vaultLabel = shown.vaultName?.takeIf { it.isNotBlank() } ?: "you granted"
                    StageTitle("1Password is connected", "Life sees only the vault $vaultLabel.")
                    OnePasswordFacts(shown)
                    SwitchRow(
                        title = "Sign in without asking",
                        detail = AUTO_SIGN_IN_DETAIL,
                        isOn = pendingAutoSignIn ?: shown.autoSignIn,
                        isEnabled = !isOutOfReach && pendingAutoSignIn == null,
                    ) { setAutoSignIn(it) }
                    Pill(
                        "Disconnect",
                        primary = false,
                        modifier = Modifier.fillMaxWidth().inset.padding(top = 12.dp, bottom = 4.dp).testTag("settings.vault.1password.disconnect"),
                        enabled = !isBusy && !isOutOfReach,
                    ) { confirmDisconnect = true }
                    VaultStatusLine(problem, isProblem = problem != null)
                }

                !shown.opFound -> {
                    StageTitle("One thing is missing", "Your computer needs 1Password’s command line tool first.")
                    NumberedStep(1, "Install “op” 2.18 or later on your computer.")
                    NumberedStep(2, "Come back here.")
                    Pill(
                        "Check again",
                        primary = true,
                        modifier = Modifier.fillMaxWidth().inset.padding(top = 12.dp, bottom = 4.dp).testTag("settings.vault.1password.check"),
                        isBusy = isBusy,
                    ) { scope.launch { ask({ readOnePassword() }) } }
                    Pill("Open 1Password’s guide", primary = false, Modifier.fillMaxWidth().inset.padding(vertical = 4.dp)) {
                        openLink(TOOL_GUIDE)
                    }
                    VaultStatusLine(problem, isProblem = problem != null)
                }

                !shown.opSupported -> {
                    val ver = shown.opVersion ?: "an older version"
                    StageTitle("Update 1Password’s tool", "Your computer has op $ver. Life needs 2.18 or later.")
                    Pill(
                        "Check again",
                        primary = true,
                        modifier = Modifier.fillMaxWidth().inset.padding(top = 12.dp, bottom = 4.dp).testTag("settings.vault.1password.check"),
                        isBusy = isBusy,
                    ) { scope.launch { ask({ readOnePassword() }) } }
                    Pill("Open 1Password’s guide", primary = false, Modifier.fillMaxWidth().inset.padding(vertical = 4.dp)) {
                        openLink(TOOL_GUIDE)
                    }
                    VaultStatusLine(problem, isProblem = problem != null)
                }

                isPasting || isCheckingToken -> {
                    OutOfPasswordManager(listOf(token))
                    StageTitle(
                        if (isCheckingToken) "Checking the token" else "Paste the token",
                        if (isCheckingToken) "Your computer asks 1Password." else "It is kept on your computer, never on this phone.",
                    )
                    SecureTextField(
                        state = token,
                        modifier = Modifier.fillMaxWidth().inset.padding(vertical = 6.dp).testTag("settings.vault.1password.token"),
                        enabled = !isCheckingToken,
                        label = { Text("Service account token") },
                        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
                        onKeyboardAction = { connect() },
                        shape = RoundedCornerShape(Brand.panel),
                        colors = fieldColors(),
                    )
                    Pill(
                        text = if (isCheckingToken) "Checking" else "Connect",
                        primary = true,
                        modifier = Modifier.fillMaxWidth().inset.padding(vertical = 6.dp).testTag("settings.vault.1password.submit"),
                        enabled = !isCheckingToken && token.text.isNotBlank() && !isOutOfReach,
                        isBusy = isCheckingToken,
                        onClick = ::connect,
                    )
                    VaultStatusLine(problem, isProblem = problem != null)
                }

                else -> {
                    StageTitle("Connect 1Password", "Life can sign in for you, and asks before it uses a login.")
                    NumberedStep(1, "Put logins in a vault of their own.")
                    NumberedStep(2, "Make a service account that reads only it.")
                    NumberedStep(3, "Paste its token here.")
                    Pill(
                        "I have the token",
                        primary = true,
                        modifier = Modifier.fillMaxWidth().inset.padding(top = 12.dp, bottom = 4.dp).testTag("settings.vault.1password.connect"),
                        enabled = !isOutOfReach,
                    ) {
                        problem = null
                        isPasting = true
                    }
                    Pill("Open 1Password’s guide", primary = false, Modifier.fillMaxWidth().inset.padding(vertical = 4.dp)) {
                        openLink(ACCOUNT_GUIDE)
                    }
                    if (justDisconnected && hasRetainedSites) {
                        Said("Sites you kept signed in stay so until you sign out of them.")
                        VaultHubRow(
                            title = "Signed-in sites",
                            detail = "${summaryState.retainedSessions.lastValue?.size ?: 0} sites",
                            leading = { VaultIconTile(R.drawable.ic_globe) },
                            onClick = openSites,
                        )
                    }
                    VaultStatusLine(problem, isProblem = problem != null)
                }
            }
        }

    if (confirmDisconnect) {
        AreYouSure(
            title = "Disconnect 1Password?",
            message = "The token is deleted from your computer, and any 1Password sign-in in progress stops.",
            action = "Disconnect",
            isDestructive = true,
        ) { isYes ->
            confirmDisconnect = false
            if (isYes) scope.launch {
                ask({ disconnectOnePassword() })
                if (status?.connected == false) justDisconnected = true
            }
        }
    }
}

@Composable
private fun StageTitle(headingText: String, lead: String) {
    BasicText(
        headingText,
        Modifier.inset.padding(top = 4.dp, bottom = 4.dp).semantics { heading() },
        style = title(Brand.current.ink),
    )
    Said(lead, isLarge = true)
}

@Composable
private fun OnePasswordFacts(status: OnePassword) {
    val brand = Brand.current
    Column(Modifier.fillMaxWidth().inset.padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        status.vaultName?.takeIf { it.isNotBlank() }?.let { vault ->
            FactLine("Vault", vault)
        }
        val toolValue = when {
            !status.opFound -> "Not installed"
            !status.opSupported -> status.opVersion?.let { "op $it, too old" } ?: "Too old"
            else -> status.opVersion?.let { "op $it" } ?: "Installed"
        }
        FactLine("Tool", toolValue, isFlagged = !status.opFound || !status.opSupported)
    }
}

@Composable
private fun FactLine(label: String, value: String, isFlagged: Boolean = false) {
    val brand = Brand.current
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        BasicText(label, style = small(brand.muted))
        BasicText(value, style = small(if (isFlagged) brand.flag else brand.ink))
    }
}

@Composable
private fun NumberedStep(number: Int, text: String) {
    val brand = Brand.current
    Row(
        Modifier.fillMaxWidth().inset.padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            Modifier.size(24.dp).clip(CircleShape).background(brand.tint),
            contentAlignment = Alignment.Center,
        ) {
            BasicText(
                number.toString(),
                style = small(brand.ink).copy(fontWeight = FontWeight.SemiBold, fontSize = 13.sp),
            )
        }
        BasicText(text, Modifier.weight(1f), style = body(brand.ink))
    }
}

@Composable
private fun OnePasswordRelayPicture(isConnected: Boolean) {
    val brand = Brand.current
    val opTint = Color(if (isSystemInDarkTheme()) 0xFF5B91FF else 0xFF145FE4)
    Row(
        Modifier.fillMaxWidth().padding(vertical = 12.dp).clearAndSetSemantics {},
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(64.dp).clip(CircleShape).background(brand.tint), contentAlignment = Alignment.Center) {
            Icon(painterResource(R.drawable.ic_1password), contentDescription = null, modifier = Modifier.size(34.dp), tint = opTint)
        }
        Box(
            Modifier
                .padding(horizontal = 12.dp)
                .width(56.dp)
                .height(5.dp)
                .clip(RoundedCornerShape(3.dp))
                .background(if (isConnected) brand.ok else brand.muted.copy(alpha = 0.45f)),
        )
        Box(Modifier.size(64.dp).clip(CircleShape).background(brand.tint), contentAlignment = Alignment.Center) {
            Icon(painterResource(R.drawable.ic_mark), contentDescription = null, modifier = Modifier.size(28.dp), tint = brand.ink)
        }
    }
}

private const val AUTO_SIGN_IN_DETAIL =
    "For a task you started, Life reads a site with the one saved login that matches, in a one-time session. " +
        "Codes, CAPTCHAs and anything beyond reading still ask you. A harmful page could make it ask for another " +
        "login in this vault, so keep sensitive ones out. Turning this off stops its sign-ins in progress."

private const val TOOL_GUIDE = "https://developer.1password.com/docs/cli/get-started/"
private const val ACCOUNT_GUIDE = "https://developer.1password.com/docs/service-accounts/get-started/"
