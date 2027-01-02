package com.ericedouard.life.settings.privacy

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.onboarding.ComputerMomentWords
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.AskForChange
import com.ericedouard.life.settings.ChoiceRow
import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.IntegrationAppearance
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.PrivacyPage
import com.ericedouard.life.settings.RemindAgain
import com.ericedouard.life.settings.RowButton
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.Setting
import com.ericedouard.life.settings.SettingGroups
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsAsk
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.SettingsFrame
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsModel
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsPlace
import com.ericedouard.life.settings.SettingsRow
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.SwitchRow
import com.ericedouard.life.settings.TryAgain
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.inset
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.settings.items
import com.ericedouard.life.settings.networks.estimateHistory
import com.ericedouard.life.settings.phone.ComputerStepSheet
import com.ericedouard.life.settings.phone.PhoneSignInSheet
import com.ericedouard.life.settings.phone.isLifeReached
import com.ericedouard.life.settings.text
import com.ericedouard.life.shell.PageFrame
import com.ericedouard.life.ui.Pill
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement

private const val SOURCES = "sources"
private const val UNREAD = "Life can’t say what it reads now."

/** What Life does with a source. */
enum class SourceUse(val title: String) { Shown("In memory"), Hidden("Hidden from memory"), Off("Off") }

/** One app or service Life can read (the iPhone's `PrivacyFacts.swift`). */
data class DataSource(
    val id: String, val name: String,
    /** What Life has of it, in Life's words. */
    val holds: String?,
    val isOn: Boolean, val isHidden: Boolean,
    /** What keeps an on source from being read now, or a messaging app that is signed out, on or off. */
    val problem: String?,
    /** Why, in Life's words. */
    val why: String?,
    /** Optional server-sent visual metadata for plugin sources. */
    val appearance: IntegrationAppearance? = null,
) {
    val use get() = if (!isOn) SourceUse.Off else if (isHidden) SourceUse.Hidden else SourceUse.Shown

    /** On, hidden, or holding something from before. The rest are Other sources. */
    val isInUse get() = isOn || isHidden || holds != null

    /** Under its name; null when Life reads it as it should. */
    val word: String? get() = problem ?: if (!isOn) "Off" else "Hidden".takeIf { isHidden }

    companion object {
        /** Every source Life offers, in its order; null when it isn't known which are on, or which are hidden. */
        fun all(view: SettingsView, integrations: List<Integration>?, shown: (Setting) -> JsonElement?): List<DataSource>? {
            fun held(key: String) = view.setting(key)?.let { setting -> shown(setting)?.takeIf(setting::isKnown)?.items }
            val on = held(SOURCES) ?: return null
            val hidden = held(SettingsMap.HIDDEN_SOURCES) ?: return null
            return view.setting(SOURCES)!!.choices?.mapNotNull { choice ->
                val id = choice.value.text ?: return@mapNotNull null
                val from = integrations?.firstOrNull { it.source == id || it.network == id }
                val isOn = choice.value in on
                DataSource(
                    id, choice.label, from?.holds ?: from?.backfill, isOn, choice.value in hidden,
                    from?.let { problem(it, isOn) }, from?.why, from?.appearance,
                )
            }
        }

        private fun problem(from: Integration, isOn: Boolean): String? = when {
            from.network != null && from.hasStopped -> "Signed out"
            isOn && (from.state == Integration.State.Broken || from.state == Integration.State.WaitingOnUser) -> "Needs attention"
            else -> null
        }
    }
}

/** His pick of what Life does with `source`, as `view` showed it. It hides before it reads, and reads before it shows, so
 * nothing hidden appears on the way; a step Life didn't take ends it there. */
fun SettingsModel.choose(use: SourceUse, source: DataSource, view: SettingsView, onHidden: () -> Unit = {}) = when (use) {
    SourceUse.Off -> read(false, source, view)
    SourceUse.Shown -> read(true, source, view) { hide(false, source, it, onHidden = onHidden) }
    SourceUse.Hidden -> hide(true, source, view, onHidden = onHidden) { read(true, source, it) }
}

private fun SettingsModel.read(isOn: Boolean, source: DataSource, view: SettingsView, next: (SettingsView) -> Unit = {}) {
    if (isOn == source.isOn) return next(view)
    if (!isOn) return put(SOURCES, source, false, view, next)
    val why = view.setting(SOURCES)?.info?.note ?: "What Life reads also goes to the AI you chose."
    ask(view, "Read ${source.name}?", why, "Turn on", isDestructive = false) { put(SOURCES, source, true, view, next) }
}

fun SettingsModel.hide(isHidden: Boolean, source: DataSource, view: SettingsView, onHidden: () -> Unit = {}, next: (SettingsView) -> Unit = {}) {
    val afterHide: (SettingsView) -> Unit = { updated ->
        if (isHidden) onHidden()
        next(updated)
    }
    if (isHidden == source.isHidden) {
        // Another phone may have shown it since: hidden for sure before anything reads it.
        return if (isHidden) put(SettingsMap.HIDDEN_SOURCES, source, true, view, afterHide) else next(view)
    }
    ask(
        view, if (isHidden) "Hide ${source.name} from memory?" else "Show ${source.name} in memory?",
        if (isHidden) "Your days, search, people and matters leave it out. Life keeps what it has, so showing it again is instant. Summaries about people and projects may still mention it."
        else "Everything Life read from ${source.name} comes back into your days, search, people and matters.",
        if (isHidden) "Hide" else "Show", isDestructive = isHidden,
    ) { put(SettingsMap.HIDDEN_SOURCES, source, isHidden, view, afterHide) }
}

/** Every source shares these two lists: only this one's place in it changes. `next` gets what Life holds after it. */
private fun SettingsModel.put(key: String, source: DataSource, isIn: Boolean, asked: SettingsView, next: (SettingsView) -> Unit) {
    val setting = asked.setting(key) ?: return
    changePart(setting, isConfirmed = true, kept = { view?.takeIf { it.readFrom == asked.readFrom }?.let(next) }) {
        setting.withOption(it, source.id, isIn)
    }
}

private fun effect(use: SourceUse, isHidden: Boolean) = when {
    use == SourceUse.Shown -> "Life reads it and remembers what matters."
    use == SourceUse.Hidden -> "Life keeps reading it, but leaves it out of your memory."
    isHidden -> "Life doesn’t read it. What it already knows stays hidden."
    else -> "Life doesn’t read it. What it already knows stays."
}

internal fun sourcesLine(view: SettingsView, model: SettingsModel): String? =
    DataSource.all(view, null, model::shown)?.count { it.isOn }?.let { if (it == 1) "1 source on" else "$it sources on" }

@Composable
private fun sources(app: App, view: SettingsView): List<DataSource>? {
    val model = app.store.settingsModel
    WhileInFront { model.refreshIntegrations() }
    return DataSource.all(view, model.integrations, model::shown)
}

/** What Life reads now, or did; then what else it could. */
@Composable
internal fun DataSourcesRows(app: App, view: SettingsView) {
    val sources = sources(app, view)
    if (sources == null) {
        Said(UNREAD)
        TryAgain(app, "Check again")
    } else {
        val (used, others) = sources.partition { it.isInUse }
        if (used.isEmpty()) Said("Life reads nothing yet.")
        used.forEach { SourceRow(app, it, it.word ?: it.holds) }
        GoogleAccountsRow(app)
        if (others.isNotEmpty()) SettingsRow("Other sources", "${others.size} you can add") { app.pages.open(OtherSourcesPage) }
    }
    SettingGroups(app, view, SettingsMap.groups(PrivacyPage.Sources, view, com.ericedouard.life.pendant.pendantPlace(app)))
}

@Composable
private fun SourceRow(app: App, source: DataSource, line: String?) =
    SettingsRow(source.name, line, isFlagged = source.problem != null) { app.pages.open(SourcePage(source.id, source.name)) }

/** What Life could read and doesn't. */
data object OtherSourcesPage : SettingsPlace {
    @Composable override fun Content(app: App) =
        SettingsFrame(app, "Other sources", "What else can Life read?", SettingsAsk.of(SettingsArea.Privacy)) { view ->
            val others = sources(app, view)?.filter { !it.isInUse }
            if (others == null) Said(UNREAD) else if (others.isEmpty()) Said("Life already reads everything it can.")
            others?.forEach { SourceRow(app, it, it.problem) }
        }
}

/** One source: whether Life reads it, and whether memory shows it. */
data class SourcePage(val id: String, val name: String) : SettingsPlace {
    @Composable override fun Content(app: App) = SettingsFrame(app, name, ask = SettingsAsk.of(SettingsArea.Privacy)) { view ->
        val source = sources(app, view)?.firstOrNull { it.id == id }
        if (source == null) {
            Said(UNREAD)
            TryAgain(app, "Check again")
        } else {
            Source(app, view, source)
        }
    }
}

@Composable
private fun Source(app: App, view: SettingsView, source: DataSource) {
    val model = app.store.settingsModel
    val keys = listOf(SOURCES, SettingsMap.HIDDEN_SOURCES)
    // One change at a time: a tap while one is on its way does nothing.
    fun change(run: () -> Unit) { if (keys.none(model::isBusy)) run() }
    source.holds?.let { Said(it, isLarge = true) }
    RemindAgain(app, "When ${source.name} is signed out", "network:${source.id}")
    source.problem?.let { problem -> Said(source.why?.takeIf { source.isOn } ?: problem, isProblem = true) }
    val clearHidden: () -> Unit = {
        app.store.search.forget()
        app.store.scope.launch(Dispatchers.IO) { app.store.clipAudio.clear() }
    }
    Column(Modifier.selectableGroup()) {
        SourceUse.entries.forEach { use ->
            ChoiceRow(use.title, use == source.use) { change { model.choose(use, source, view, onHidden = clearHidden) } }
        }
    }
    Said(effect(source.use, source.isHidden))
    if (!source.isOn && source.isInUse) {
        SwitchRow("Hide what it already knows", isOn = source.isHidden) { change { model.hide(it, source, view, onHidden = clearHidden) } }
    }
    keys.mapNotNull(model::refusal).distinct().forEach { Said(it, isProblem = true) }
}

internal data object HistoryPage : SettingsPlace {
    @Composable
    override fun Content(app: App) {
        PageFrame(app, "History") { padding ->
            HistoryPageContent(
                padding = padding,
                model = app.store.settingsModel,
                isOffline = app.isLifeReached == false,
                estimate = { iso ->
                    val api = app.store.api() ?: throw IllegalStateException("Not connected")
                    api.estimateHistory(iso)
                },
                onClose = { app.pages.back() },
            )
        }
    }
}

/** The accounts as the page last read them; a read that failed keeps them, and says why. */
private class GoogleAccountsRead(private val app: App) {
    var shown by mutableStateOf<GoogleAccounts?>(null)
        private set
    var failure by mutableStateOf<String?>(null)
        private set

    suspend fun read() {
        try {
            shown = (app.store.api() ?: throw LifeError.NotPaired).readGoogleAccounts()
            failure = null
        } catch (e: LifeError) {
            currentCoroutineContext().ensureActive()
            failure = e.reason
        }
    }
}

/** In Data sources. Unread, it says nothing: its page says why. */
@Composable
internal fun GoogleAccountsRow(app: App) {
    val google = remember(app) { GoogleAccountsRead(app) }
    WhileInFront { google.read() }
    SettingsRow(
        app, SettingsPath.GoogleAccounts, "Google accounts", google.shown?.summary,
        isFlagged = google.shown?.accounts?.any { it.needsSignIn } == true,
    )
}

/** Every Google account Life uses: what each one gives, the one to sign in to again, and one more (the iPhone's `GoogleAccountsPage`). */
@Composable
internal fun GoogleAccountsContent(app: App) {
    val google = remember(app) { GoogleAccountsRead(app) }
    val scope = rememberCoroutineScope()
    /** Empty for one more account. */
    var signingIn by remember { mutableStateOf<String?>(null) }
    WhileInFront { google.read() }
    PageFrame(app, "Google accounts", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Privacy)) }) { padding ->
        SettingsColumn(padding) {
            Said("Which accounts does Life use?", isLarge = true)
            val shown = google.shown
            shown?.accounts?.forEach { account ->
                if (account.needsSignIn) {
                    PlainRow(
                        account.address, account.line,
                        Modifier.clickable(role = Role.Button) { app.pages.open(GoogleAccountPage(account)) },
                        isFlagged = true,
                        trailing = { RowButton("Sign in", account.address) { signingIn = account.address } },
                    )
                } else {
                    SettingsRow(account.address, account.line) { app.pages.open(GoogleAccountPage(account)) }
                }
            }
            val failure = google.failure
            when {
                failure != null -> {
                    Said(failure, isProblem = true)
                    Pill("Try again", primary = false, Modifier.inset.padding(vertical = 4.dp)) { scope.launch { google.read() } }
                }
                shown == null -> Said("One moment")
                else -> {
                    if (shown.accounts.isEmpty()) Said("None yet.")
                    Pill(
                        if (shown.accounts.isEmpty()) "Add an account" else "Add another", primary = shown.accounts.isEmpty(),
                        Modifier.inset.padding(vertical = 12.dp),
                    ) { signingIn = "" }
                }
            }
        }
    }
    signingIn?.let { address ->
        GoogleSignIn(app, address) {
            signingIn = null
            scope.launch { google.read() }
        }
    }
}

/** Google's own sign-in, here or at the computer. `address` is empty for one more account; `isForDraft`: a mail Google
 * refused goes from it; `asksAgain`: the computer checked this account itself, so its step reading done ends nothing. */
@Composable
internal fun GoogleSignIn(
    app: App, address: String, isForDraft: Boolean = false, asksAgain: Boolean = false, close: () -> Unit,
) {
    var isAtComputer by remember { mutableStateOf(false) }
    if (isAtComputer) {
        ComputerStepSheet(
            app, "google", opensAtOnce = true, asksAgain = asksAgain,
            draftAddress = address.takeIf { isForDraft }, close = close,
        )
    } else {
        PhoneSignInSheet(
            app,
            ComputerMomentWords(
                title = address.ifEmpty { "Which Google address?" }, lead = "Google’s own page opens next, on this phone.",
                doneTitle = address.ifEmpty { "Account added" }, doneLead = "",
            ),
            address, atComputer = { isAtComputer = true }, close = close,
        )
    }
}

/** One Google account, as the list showed it: what Life does with it, and the way to take it away. */
data class GoogleAccountPage(val account: GoogleAccount) : SettingsPlace {
    @Composable override fun Content(app: App) {
        val google = remember(app) { GoogleAccountsRead(app) }
        val scope = rememberCoroutineScope()
        var isAsking by remember { mutableStateOf(false) }
        var isSigningIn by remember { mutableStateOf(false) }
        var isRemoving by remember { mutableStateOf(false) }
        var isRemoved by remember { mutableStateOf(false) }
        var failure by remember { mutableStateOf<String?>(null) }
        // Unread, the page stays as the list showed it. Gone from the list, it was removed elsewhere.
        WhileInFront { if (!isRemoved && !isRemoving) google.read() }
        val latest = google.shown?.accounts?.firstOrNull { it.address == account.address }
        val now = latest ?: account
        val isGone = isRemoved || (google.shown != null && latest == null)

        fun remove() {
            if (isRemoving) return
            isRemoving = true
            failure = null
            scope.launch {
                try {
                    (app.store.api() ?: throw LifeError.NotPaired).removeGoogleAccount(account.address)
                    isRemoved = true
                    app.store.settingsModel.refresh()
                } catch (e: LifeError) {
                    currentCoroutineContext().ensureActive()
                    failure = e.reason
                } finally {
                    isRemoving = false
                }
            }
        }

        PageFrame(app, "Google account", field = { AskForChange(app, SettingsAsk.of(SettingsArea.Privacy)) }) { padding ->
            SettingsColumn(padding) {
                if (isGone) {
                    Said("${account.address} is removed", isLarge = true)
                    Said("What Life already remembers stays.")
                } else {
                    Said(account.address, isLarge = true)
                    Said(now.about)
                    if (isRemoving) {
                        Said("One moment")
                    } else {
                        if (now.needsSignIn) {
                            Pill("Sign in", primary = true, Modifier.inset.padding(vertical = 4.dp)) { isSigningIn = true }
                        }
                        Pill("Remove", primary = false, Modifier.inset.padding(vertical = 4.dp)) { isAsking = true }
                    }
                    failure?.let { Said(it, isProblem = true) }
                }
            }
        }
        if (isAsking) {
            AreYouSure(
                "Remove ${account.address}?",
                "${now.removal}\n\nWhat Life already remembers stays. Nothing changes in your Google account.",
                "Remove", isDestructive = true, no = "Keep it",
            ) { isYes ->
                isAsking = false
                if (isYes) remove()
            }
        }
        if (isSigningIn) {
            GoogleSignIn(app, account.address) {
                isSigningIn = false
                scope.launch { google.read() }
            }
        }
    }
}
