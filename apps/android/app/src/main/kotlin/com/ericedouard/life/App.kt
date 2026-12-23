package com.ericedouard.life

import android.app.Application
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.readDesignCatalog
import com.ericedouard.life.evidence.EvidencePage
import com.ericedouard.life.evidence.EvidenceReads
import com.ericedouard.life.maclink.AppMacLink
import com.ericedouard.life.onboarding.Setup
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pairing.PairOffer
import com.ericedouard.life.pairing.PairingModel
import com.ericedouard.life.pairing.PairingStatus
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.pendant.PendantStep
import com.ericedouard.life.settings.PhoneSettings
import com.ericedouard.life.settings.SettingSave
import com.ericedouard.life.settings.SettingsPage
import com.ericedouard.life.shell.LifeRef
import com.ericedouard.life.shell.LinkAction
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.ScreenLink
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.thread.EntryToShow
import com.ericedouard.life.thread.NotificationsStep
import com.ericedouard.life.thread.ThreadModel
import com.ericedouard.life.toasts.Toast
import com.ericedouard.life.toasts.Toasts
import com.ericedouard.life.ui.Design
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonPrimitive

/** What the app holds while it runs, kept through a rotation, a fold or a resize: its models, its pages, its toasts. */
class App(application: Application) : AndroidViewModel(application) {
    val store = Store.of(application)
    val pages = TabbedPages()
    val toasts = Toasts()
    val thread = ThreadModel(store::api, store.answers, viewModelScope, store.reads) { pairingId, page ->
        // An ask may end after he left the app, or behind a page: only the thread in front tells him.
        if (pages.isThreadInFront && !setup.record.isOpen) withContext(Dispatchers.IO) { store.told.shown(pairingId, page) }
    }
    val pairing = PairingModel(store.pairing, AppMacLink.of(application), viewModelScope, readThread = ::paired)

    /** Setup's steps, in the order they are asked: a feature adds its own here. */
    val setup: Setup = Setup(
        listOf(NotificationsStep, PendantStep), { store.setup.record }, { store.setup.record = it }, isDone = { it.isDone(this) },
    )

    /** Setup fills the screen. A pairing link followed from it is answered on Settings instead. */
    fun isInSetup(pairedWith: PairingStatus) = pairedWith.life != null && setup.record.isOpen && pairing.offer == null

    private val drafts = mutableMapOf<String, TextFieldState>()

    /** The words in the Ask Life field that speaks to `subject` (a card's ref; empty: the thread): kept while he looks elsewhere. */
    fun draft(subject: String): TextFieldState = drafts.getOrPut(subject) { TextFieldState() }

    val evidence = EvidenceReads(store::api)

    /** The entry a link asked for: the thread shows it once it holds it. */
    var entryToShow by mutableStateOf<EntryToShow?>(null)

    var design by mutableStateOf(Design.builtIn)
        private set

    init {
        if (store.pairing.status.value.let { it.life != null || Half.Life in it.unread }) setup.beginClosed()
        // Life no longer knows this phone: nothing of it stays, on screen or on disk.
        viewModelScope.launch {
            store.pairing.status.map { it.isPairedWithLife }.distinctUntilChanged().drop(1).collect { if (!it) forget() }
        }
        // Said on another phone, or in Settings.
        viewModelScope.launch {
            store.settings.phone.map { it.hasNoPendant }.distinctUntilChanged().collect { it?.let(setup::setNoPendant) }
        }
        // A link nobody said yes to goes as Settings closes. One he did goes on, and says how it ended.
        viewModelScope.launch {
            var wasOnSettings = false
            snapshotFlow { pages.isOpen(SettingsPage) to pairing.isUnderWay }.collect { (isOnSettings, isUnderWay) ->
                if (!isOnSettings && !isUnderWay) closePairing(wasSeen = wasOnSettings)
                wasOnSettings = isOnSettings
            }
        }
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                store.reads.dropOthers()
                store.api()?.let { store.reads.read(it.pairingId, DESIGN) }
            }?.let(Design::of)?.let { design = it }
        }
    }

    private fun closePairing(wasSeen: Boolean) {
        val offer = pairing.offer
        if (!wasSeen && offer?.phase == PairOffer.Phase.Done) {
            toasts.post(
                if (offer.isPaired) Toast("Paired", tone = Toast.Tone.Done)
                else Toast("Pairing did not finish", detail = "Open the link again, or make a new one on your computer.", tone = Toast.Tone.Problem),
            )
        }
        pairing.dismiss()
        pairing.problem = null
    }

    /** Paired with Life, perhaps another: every page of the last one closes but Settings, which says how pairing goes.
     * Why his thread did not read, or null. */
    private suspend fun paired(): String? {
        setup.begin()
        val isOnSettings = pages.isOpen(SettingsPage)
        forget()
        if (isOnSettings) pages.open(SettingsPage)
        viewModelScope.launch { store.settingsModel.refresh() }
        viewModelScope.launch { readLook() }
        return if (thread.refresh()) null else thread.problem
    }

    /** "Open Life" at setup's end: his thread, whatever was open behind. */
    fun finishSetup() {
        pages.closeAll()
        setup.close()
        refresh()
    }

    /** Whether he has no pendant, for Life too (`phone.noPendant`), so it stops asking about one. */
    fun sayNoPendant(hasNone: Boolean) {
        setup.setNoPendant(hasNone)
        store.scope.launch {
            val save = store.settingsModel.save(PhoneSettings.NO_PENDANT, JsonPrimitive(hasNone))
            if (save is SettingSave.Refused || save is SettingSave.Unknown) toasts.say("Your computer wasn’t told about your pendant.")
        }
    }

    private suspend fun forget() {
        pages.closeAll()
        toasts.clear()
        drafts.values.forEach { it.clearText() }
        evidence.words.clear()
        entryToShow = null
        design = Design.builtIn
        withContext(Dispatchers.IO) { store.reads.dropOthers() }
    }

    /** The look he set, as Life keeps it. Unreachable, or a catalog this build cannot draw whole: it stays as it is. */
    suspend fun readLook() {
        val api = store.api() ?: return
        try {
            val text = api.readDesignCatalog()
            // Paired again meanwhile: another Life's answer.
            if (store.pairing.load()?.pairingId != api.pairingId) return
            design = Design.of(text) ?: return
            withContext(Dispatchers.IO) { store.reads.write(api.pairingId, DESIGN, text) }
        } catch (_: LifeError) {
        }
    }

    /** He asks for the thread again: Try again, on a read that failed. */
    fun refresh() {
        viewModelScope.launch { thread.refresh() }
    }

    /** A pairing link he scanned: offered on Settings, opened again if he left it meanwhile. False: it is no link of Life's. */
    fun offerPairing(link: String): Boolean = offer(link, pages::open)

    private fun offer(link: String, open: (Page) -> Unit): Boolean {
        if (pairing.isUnderWay) {
            toasts.say("Still pairing. Open that link again once it’s done.")
            return true
        }
        val isOffered = pairing.offer(link)
        // Settings would be behind setup: said where he is.
        if (!isOffered && isInSetup(store.pairing.status.value)) toasts.say(pairing.problem.orEmpty()) else open(SettingsPage)
        return isOffered
    }

    /** A link in Life's words. False: it is no link of Life's. A pairing link there is only words: he scans, opens or pastes one. */
    fun openFromWords(link: String): Boolean {
        if (!link.startsWith("life:", ignoreCase = true)) return false
        if (link.startsWith("life://open")) openLink(link)
        else if (!link.startsWith("life://")) openRef(LinkAction.decoded(link.substring("life:".length)))
        return true
    }

    /** A link from outside the app (a `life://` address): it navigates or offers a pairing, never acts. */
    fun openLink(link: String) {
        val action = LinkAction.of(link)
        if (action == LinkAction.Pair) {
            offer(link, pages::replace)
            return
        }
        val endpoint = store.pairing.load()?.endpoint ?: return
        if (action != LinkAction.Ignore) setup.makeWay()
        when (action) {
            is LinkAction.Open ->
                if (action.isForAnotherPairing(endpoint)) toasts.say("That link is from another pairing.")
                else { pages.closeAll(Tab.Life); openRef(action.ref) }
            is LinkAction.Screen -> open(action.screen)
            LinkAction.Pair, LinkAction.Ignore -> {}
        }
    }

    /** A `life:` ref tapped in Life's words, or linked. A kind with a page of its own is one more case here. */
    fun openRef(ref: String) {
        pages.open(if (LifeRef.of(ref).kind == "requestForOwner") CardPage(ref) else EvidencePage(ref))
    }

    private fun open(screen: ScreenLink) = when (screen) {
        ScreenLink.Thread, ScreenLink.Share -> pages.closeAll(Tab.Life)
        ScreenLink.Pendant -> pages.replace(PendantPage)
        ScreenLink.Messaging -> pages.closeAll(Tab.Messaging)
        is ScreenLink.Settings -> pages.replace(SettingsPage)
        is ScreenLink.Entry -> {
            pages.closeAll(Tab.Life)
            entryToShow = EntryToShow(screen.id, thread.pagesRead)
            refresh()
        }
        ScreenLink.Voices -> toasts.say("Naming voices isn’t on Android yet.")
    }

    private companion object {
        const val DESIGN = "design"
    }
}
