package com.ericedouard.life

import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.isBrokenSetup
import com.ericedouard.life.blocks.AnswerPart
import com.ericedouard.life.blocks.LifeBlock
import com.ericedouard.life.cards.AppointmentPage
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.cardPage
import com.ericedouard.life.evidence.EvidencePage
import com.ericedouard.life.files.ThreadFile
import com.ericedouard.life.matters.MatterHistoryPage
import com.ericedouard.life.matters.MatterInstructionsPage
import com.ericedouard.life.matters.MatterPage
import com.ericedouard.life.matters.Matters
import com.ericedouard.life.matters.ProjectPage
import com.ericedouard.life.messaging.ArchivedChatsPage
import com.ericedouard.life.messaging.ChatPage
import com.ericedouard.life.messaging.ChatRef
import com.ericedouard.life.messaging.ChatTarget
import com.ericedouard.life.messaging.DraftLandingPage
import com.ericedouard.life.messaging.MessageRef
import com.ericedouard.life.pendant.PairPendantPage
import com.ericedouard.life.pendant.PendantPage
import com.ericedouard.life.pendant.ReplacePendantPage
import com.ericedouard.life.people.People
import com.ericedouard.life.people.PersonPage
import com.ericedouard.life.screen.BrowserTurnPage
import com.ericedouard.life.screen.ComputerScreenPage
import com.ericedouard.life.sealedpage.ArtifactPreviewPage
import com.ericedouard.life.sealedpage.ArtifactRef
import com.ericedouard.life.search.Find
import com.ericedouard.life.search.Kind
import com.ericedouard.life.settings.hub.PairPage
import com.ericedouard.life.settings.SettingsArea
import com.ericedouard.life.settings.SettingsFind
import com.ericedouard.life.settings.SettingsLinkEnd
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.hub.SettingsPage
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.hub.SettingsPathPage
import com.ericedouard.life.settings.endOfLink
import com.ericedouard.life.settings.privacy.BackupPage
import com.ericedouard.life.shell.LifeRef
import com.ericedouard.life.shell.LinkAction
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.ScreenLink
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.shell.TabbedPages
import com.ericedouard.life.thread.EntryToShow
import com.ericedouard.life.thread.Jump
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.pluginchat.PluginChatRoute
import com.ericedouard.life.thread.SetupFix
import com.ericedouard.life.thread.ThreadEntry
import com.ericedouard.life.voice.RecordVoicePage
import com.ericedouard.life.voice.VoicesPage
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.launch

/** Settings, then the page `place` names: static links (`computer/updates`, etc.) open at once even before Settings loads. */
internal fun App.openSettingsAt(place: String?) {
    if (place == "computer/updates") {
        pages.replace(SettingsPathPage(SettingsPath.Updates))
        return
    }
    pages.replace(SettingsPage)
    if (place == null) return
    val model = store.settingsModel
    SettingsMap.openingOfLink(place, model.view)?.let {
        openSettings(it)
        return
    }
    viewModelScope.launch {
        launch { model.refresh() }
        when (val end = model.endOfLink(place, pages)) {
            is SettingsLinkEnd.Opens -> openSettings(end.opening)
            SettingsLinkEnd.IsNowhere -> toasts.say("This setting isn’t available here.")
            SettingsLinkEnd.Left -> {}
        }
    }
}

/** A pairing link he scanned: offered on its page, opened again if he left it meanwhile. False: it is no link of Life's. */
internal fun App.routeOfferPairing(link: String, autoStartIfFirst: Boolean = false): Boolean = offer(link, pages::open, autoStartIfFirst)

internal fun App.offer(link: String, open: (Page) -> Unit, autoStartIfFirst: Boolean = false): Boolean {
    if (pairing.isUnderWay) {
        toasts.say("Still pairing. Open that link again once it’s done.")
        return true
    }
    val isOffered = pairing.offer(link, autoStartIfFirst)
    // The pairing page would be behind setup: said where he is.
    if (!isOffered && isInSetup(store.pairing.status.value)) toasts.say(pairing.problem.orEmpty()) else open(PairPage)
    return isOffered
}

/** A search result opens what it found: a page, or its place in the Life chat. */
internal fun App.routeOpenFind(find: Find) {
    when (find.kind) {
        Kind.People -> pages.open(PersonPage(find.ref, find.title))
        Kind.Matters -> pages.open(MatterPage(find.ref, find.title))
        Kind.Projects -> pages.open(ProjectPage(find.ref, find.title))
        Kind.Settings -> {
            val view = store.settingsModel.view
            val place = store.reportedPendant.state.value.place(
                isConnectedHere = store.pendant.status.value.link.isConnectedHere,
                hasKnownPendant = store.pendant.chosen.value != null,
            )
            SettingsFind.all(view, true, place.presence).firstOrNull { it.searchID == find.ref && it.isBuilt }?.openingIn(view)?.let { openSettings(it) }
        }
        Kind.AskedLife -> {
            pages.closeAll(Tab.Life)
            if (find.entry != null) {
                entryToShow = EntryToShow(find.entry, thread.pagesRead)
                refresh()
            } else thread.go(Jump.Target.Row(find.ref))
        }
        else -> pages.open(EvidencePage(find.ref))
    }
}

/** A link in Life's words. False: it is no link of Life's. A pairing link there is only words: he scans, opens or pastes one. */
internal fun App.routeOpenFromWords(link: String): Boolean {
    if (!link.startsWith("life:", ignoreCase = true)) return false
    if (link.startsWith("life://open")) routeOpenLink(link)
    else if (!link.startsWith("life://")) routeOpenRef(LinkAction.decoded(link.substring("life:".length)))
    return true
}

/** A link from outside the app (a `life://` address): it navigates or offers a pairing, never acts. */
internal fun App.routeOpenLink(link: String) {
    val action = LinkAction.of(link)
    if (action == LinkAction.Pair) {
        offer(link, pages::replace)
        return
    }
    val endpoint = store.pairing.load()?.endpoint ?: return waitingLink.keep(link, store.pairing.status.value)
    if (action != LinkAction.Ignore) setup.makeWay()
    when (action) {
        is LinkAction.Open ->
            if (action.isForAnotherPairing(endpoint)) toasts.say("That link is from another pairing.")
            else {
                pages.closeAll(Tab.Life)
                // Any app may send a link: only one stamped by this app, as its notifications are, opens his computer's screen.
                if (action.client != null) routeOpenRef(action.ref) else pages.open(pageOf(action.ref))
            }
        is LinkAction.Screen ->
            if (action.isForAnotherPairing(endpoint)) toasts.say("That link is from another pairing.")
            else openScreen(action.screen)
        LinkAction.Pair, LinkAction.Ignore -> {}
    }
}

/** A `life:` ref tapped in Life's words, or linked. */
internal fun App.routeOpenRef(ref: String) {
    // A broken setup's notification opens its fix, as its line in the thread does.
    thread.knownPage?.card(ref)?.card?.takeIf { it.isBrokenSetup }?.let { return routeOpenFix(it) }
    val page = pageOf(ref)
    pages.open(if (page is CardPage) cardPage(page.ref) else page)
}

/** A broken setup's fix, from its line, its notification or Settings; any other request opens its card (the iPhone's `openFix`). */
internal fun App.routeOpenFix(request: RequestForOwner) {
    when (val fix = SetupFix.of(request)) {
        is SetupFix.Page -> openSettings(SettingsOpening(listOf(fix.path)))
        SetupFix.Backup -> pages.open(BackupPage)
        SetupFix.Card, null -> pages.open(CardPage(request.ref))
    }
}

/** A card opened before it was read, whose fix is on a page of its own ([routeOpenFix]). */
internal fun fixLeavesCard(request: RequestForOwner): Boolean = SetupFix.of(request)?.leavesCard == true

internal fun App.openScreen(screen: ScreenLink) {
    screenLinkPage(screen)?.let { pages.replace(it); return }
    when (screen) {
        ScreenLink.Thread -> pages.closeAll(Tab.Life)
        ScreenLink.Share -> if (!hasUnsavedWordingEdit) pages.closeAll(Tab.Life) else Unit
        ScreenLink.Talk -> if (!hasUnsavedWordingEdit) {
            pages.closeAll(Tab.Life)
            wantsField = true
        } else {
            Unit
        }
        ScreenLink.ComputerScreen -> {
            pages.replace(SettingsPage)
            openSettings(SettingsOpening(listOf(SettingsPath.Area(SettingsArea.Computer))))
        }
        ScreenLink.PairNewComputer -> {
            store.hostMove.markMoving()
            openHostMoveScanner(autoScan = true)
        }
        ScreenLink.AgentWork -> {
            pages.closeAll(Tab.Life)
            isSessionPillOpen = store.pairing.status.value.life != null
        }
        ScreenLink.Messaging -> pages.closeAll(Tab.Messaging)
        is ScreenLink.Settings -> openSettingsAt(screen.place)
        is ScreenLink.Entry -> {
            pages.closeAll(Tab.Life)
            entryToShow = EntryToShow(screen.id, thread.pagesRead)
            maybeStartLiveVoiceForEntry(screen.id)
            refresh()
        }
        ScreenLink.Pendant, ScreenLink.PendantPair, ScreenLink.PendantLight, ScreenLink.Voices -> Unit
    }
}

/** File IDs shown in `entries`: sent attachments, and the files and pictures its answers show. */
internal fun keptFileIds(entries: List<ThreadEntry>): Set<String> = buildSet {
    for (entry in entries) {
        for (file in entry.files) add(file.id)
        val answer = entry.answer ?: continue
        for (part in AnswerPart.of(answer)) {
            when (val block = (part as? AnswerPart.Block)?.block) {
                is LifeBlock.Files -> for (file in block.files) add(file.id)
                is LifeBlock.Pictures -> for (ref in block.refs) ThreadFile.madePicture(ref)?.id?.let(::add)
                else -> Unit
            }
        }
    }
}

/** Direct page destinations for typed [ScreenLink] routes. */
internal fun pageSurface(shown: TabbedPages.Shown): String = when (shown.page) {
    null -> when (shown.tab) {
        Tab.Life -> "ask_life"
        Tab.Messaging -> "chat_list"
        Tab.Search -> "search"
    }
    PairPage -> "pairing"
    PairPendantPage, ReplacePendantPage -> "pendant_pair"
    PendantPage -> "pendant_sync"
    is RecordVoicePage, is VoicesPage -> "voice_setup"
    is ChatPage, is DraftLandingPage -> "chat_send"
    ArchivedChatsPage -> "chat_list"
    is CardPage, is AppointmentPage -> "card_action"
    is ComputerScreenPage -> "computer_screen"
    is BrowserTurnPage -> "browser_turn"
    is MatterPage, is MatterHistoryPage, is MatterInstructionsPage -> "matter"
    is PersonPage -> "person"
    PluginChatPage -> "plugin_chat"
    is ArtifactPreviewPage -> "artifact_preview"
    SettingsPage, is SettingsPathPage -> "settings"
    else -> "other"
}

internal fun screenLinkPage(screen: ScreenLink): Page? = when (screen) {
    ScreenLink.Pendant, ScreenLink.PendantPair, ScreenLink.PendantLight -> PendantPage
    ScreenLink.Voices -> VoicesPage()
    else -> null
}

/** The page a `life:` ref opens. A kind with a page of its own is one more case here; any other is read in Life's words. */
fun pageOf(ref: String): Page {
    val kind = LifeRef.of(ref).kind
    val person = People.pageOf(ref)
    val message = MessageRef.parse(ref)
    return when {
        ref == "voices" -> VoicesPage()
        kind == "requestForOwner" -> CardPage(ref)
        kind == "appointment" -> AppointmentPage(appointmentId = ref)
        kind == "chat" && ChatRef.parse(ref) != null -> ChatPage(ChatTarget(chat = ref), name = null)
        kind == "message" && message != null -> ChatPage(message.chatTargetOrEmpty(), name = null, around = message.description)
        person != null -> PersonPage(person)
        Matters.hasPage(ref) -> MatterPage(ref)
        ArtifactRef.parse(ref) != null -> ArtifactPreviewPage(ArtifactRef.parse(ref)!!)
        else -> EvidencePage(ref)
    }
}

/** The side chat page, opened from the main session pill. */
data object PluginChatPage : Page {
    override val tab: Tab = Tab.Life
    override val hidesTabs: Boolean = true

    @Composable
    override fun Content(app: App) {
        val pairing by app.store.pairing.status.collectAsStateWithLifecycle()
        val network by app.store.network.network.collectAsStateWithLifecycle()
        PluginChatRoute(
            model = app.pluginChat,
            dictationHost = app.dictationHost,
            isPaired = pairing.life != null,
            network = network,
            onAttach = { _, uris, from, copied -> app.attachPluginChat(uris, from, copied) },
            onToast = app.toasts::say,
            onOpenFile = { app.pages.open(com.ericedouard.life.files.FilePage(it, isPluginChat = true)) },
            onGone = { if (app.pages.top.page == PluginChatPage) app.pages.back() },
            onLeave = app.pages::back,
        )
    }
}
