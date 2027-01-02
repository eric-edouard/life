package com.ericedouard.life

import android.app.Application
import android.text.format.DateFormat
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import java.util.Date
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.Discards
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.RequestThreadItem
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.DRAWN_DRAFT_FIELDS
import com.ericedouard.life.cards.cardToAnswer
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.home.HomeWidget
import com.ericedouard.life.matters.MatterHistoryPage
import com.ericedouard.life.matters.MatterInstructionsPage
import com.ericedouard.life.matters.MatterPage
import com.ericedouard.life.connector.ChatMarksChange
import com.ericedouard.life.messaging.ChatPage
import com.ericedouard.life.messaging.ChatTarget
import com.ericedouard.life.connector.changeHiddenInLife
import com.ericedouard.life.people.PartyFace
import com.ericedouard.life.people.PersonPage
import com.ericedouard.life.settings.HiddenInLife
import com.ericedouard.life.settings.HiddenInLifeTarget
import com.ericedouard.life.settings.PrivacyPage
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.hub.SettingsPathPage
import com.ericedouard.life.settings.lives.LivesScene
import com.ericedouard.life.settings.openComputerSetup
import com.ericedouard.life.shell.Page
import com.ericedouard.life.shell.Tab
import com.ericedouard.life.thread.DismissedThreadAppearances
import com.ericedouard.life.toasts.Toast
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Opens a hidden person, chat, or matter from Settings and ties its view token to its stack entry (#5468). */
internal fun App.doOpenHiddenPage(page: Page) {
    if (pages.top.page == page) return
    val token = hidden.beginView()
    pages.open(page)
    hiddenPageViews.put(pages.top.id, token)?.let(hidden::endView)
}

/** Opens a hidden chat from Settings without requiring `settings/` to import `messaging/`. */
internal fun App.openHiddenChat(chatRef: String, name: String?) =
    openHiddenPage(ChatPage(ChatTarget(chat = chatRef), name))

/** What the pages of connected Lives read and open, from the app. */
@Composable
internal fun App.livesScene(): LivesScene {
    val isOutOfReach by store.answers.isOutOfReach.collectAsStateWithLifecycle()
    val time = DateFormat.getTimeFormat(LocalContext.current)
    return LivesScene(
        model = store.connectedLives,
        people = people.directory.orEmpty(),
        loadPeople = { people.loadDirectory() },
        called = store.settingsModel.view?.profile?.called?.ifEmpty { null },
        isOutOfReach = isOutOfReach,
        dictationHost = dictationHost,
        face = { party, size -> PartyFace(this, party, size) },
        clock = { time.format(Date.from(it)) },
        open = { openSettings(SettingsOpening(listOf(it))) },
        back = pages::back,
    )
}

/** Opens setup step `step` on his computer, and says whether it opened. */
internal fun App.doOpenOnComputer(step: String) {
    viewModelScope.launch {
        try {
            store.api()?.openComputerSetup(step) ?: return@launch
            toasts.say("Open on your computer")
        } catch (e: LifeError) {
            toasts.post(Toast("It didn’t open on your computer.", detail = e.reason, tone = Toast.Tone.Problem))
        }
    }
}

/** Check, on the card `ref`: Life reads it again and says whether his answer came. */
internal fun App.doCheck(ref: String) {
    viewModelScope.launch {
        if (!thread.refresh()) return@launch toasts.say("Life can’t say yet. Try again when your computer answers.")
        val card = thread.page?.card(ref) ?: return@launch
        if (store.answers.isLifesDoubt(card)) toasts.say("Life isn’t sure it went. Look for it before you answer again.")
        else store.answers.checked(card)
    }
}

/** Discard, on a card or chat draft: the draft goes from every page at once, and Life hears it once its Undo is over. */
internal fun App.doDiscard(
    option: RequestForOwner.Option,
    card: RequestForOwner,
    cardNow: () -> RequestForOwner? = { thread.page.cardToAnswer(card.ref) },
) {
    val about = "discard-${card.ref}"
    draftEdits.setAside(card.ref)
    val isGone = discards.discard(
        option, card, DRAWN_DRAFT_FIELDS, cardNow = cardNow, ended = {
            toasts.withdraw(about)
            draftEdits.forget(card.ref)
        },
        refused = { why -> toasts.post(Toast("Draft not discarded", detail = why, tone = Toast.Tone.Problem)) },
        unsure = { why -> toasts.post(Toast("Life may not have discarded it", detail = why, tone = Toast.Tone.Problem)) },
    )
    if (!isGone) return
    val undo = Toast.Action("Undo") {
        discards.undo(card.ref)
        toasts.withdraw(about)
    }
    toasts.post(Toast("Draft discarded", action = undo), about, Discards.UNDO_MILLIS)
    if (pages.top.page == CardPage(card.ref)) pages.back()
}

/** Quietly hides an open card's current appearance from the thread until its version or evidence changes (`#5489`). */
internal fun App.doDismissFromThread(ask: RequestThreadItem) {
    val scope = currentDismissalScope() ?: return
    val base = if (dismissedAppearances.scope == scope) dismissedAppearances else DismissedThreadAppearances(scope = scope)
    val next = base.dismiss(ask)
    if (next == base) return
    dismissedAppearances = next
    if (dismissalsRestored) {
        viewModelScope.launch(Dispatchers.IO) { store.dismissedAppearances.save(next) }
    } else {
        dismissalsDirtyBeforeRestore = true
    }
    val about = "dismiss-${ask.ref}"
    val undo = Toast.Action("Undo") {
        undoDismissFromThread(ask.ref)
        toasts.withdraw(about)
    }
    toasts.post(Toast("Hidden from thread", action = undo), about, Discards.UNDO_MILLIS)
}

/** Restores a quietly hidden card appearance in the thread (`#5489`). */
internal fun App.doUndoDismissFromThread(ref: String) {
    val scope = currentDismissalScope() ?: return
    if (dismissedAppearances.scope != scope) return
    val next = dismissedAppearances.undo(ref)
    if (next == dismissedAppearances) return
    dismissedAppearances = next
    if (dismissalsRestored) {
        viewModelScope.launch(Dispatchers.IO) { store.dismissedAppearances.save(next) }
    } else {
        dismissalsDirtyBeforeRestore = true
    }
}

/** Saves the active hand edit without sending; restores words on refusal and refreshes on success (A161). */
internal fun App.doCommitDraftEdit(onSaved: (() -> Unit)? = null) {
    val submission = draftEdits.commit() ?: return
    val request = submission.toAnswerRequest() ?: return
    val capturedPairing = store.pairing.load()?.pairingId
    viewModelScope.launch {
        draftEdits.waitForHandBack(submission.edit.matter)
        val state = store.answers.editDraft(request)
        if (store.pairing.load()?.pairingId != capturedPairing) return@launch
        val made = state.result?.editedCard?.cardVersion
        val succeeded = state is ActionState.Succeeded
        draftEdits.saveSettled(submission.edit.ref, isTaken = succeeded, madeVersion = made)
        if (succeeded) {
            thread.refresh()
            onSaved?.invoke()
        } else if (state !is ActionState.Idle) {
            val why = (state as? ActionState.Failed)?.failure?.reason ?: "Couldn’t save your edit."
            toasts.post(Toast("Draft not saved", detail = why, tone = Toast.Tone.Problem))
        }
    }
}

/** Toggles temporary "Show hidden for now" inside `Settings > Privacy > Hidden` (#5468). */
internal suspend fun App.doSetShowsHiddenInLife(show: Boolean) {
    if (!hidden.setRevealing(show)) return
    if (!show) withContext(Dispatchers.IO) { store.reads.clear() }
    store.settingsModel.refresh()
    refreshAfterVisibilityChange()
}

/** Hides a person, chat, or matter in Life with Undo toast (#5468). */
internal fun App.doHideInLife(target: HiddenInLifeTarget) {
    viewModelScope.launch {
        val api = store.api() ?: return@launch toasts.say("Life isn’t reachable right now.")
        try {
            api.changeHiddenInLife(ChatMarksChange(target.scope, hiddenInLife = true))
            when (target) {
                is HiddenInLifeTarget.Chat -> codes.invalidate(setOf(target.ref))
                is HiddenInLifeTarget.Person -> codes.invalidate(setOf(target.ref))
                is HiddenInLifeTarget.Matter -> Unit
            }
            store.clearDeliveredNotifications()
            store.settingsModel.refresh()
            hidden.afterHide()
            refreshAfterVisibilityChange()
            toasts.post(Toast("Hidden in Life", action = Toast.Action("Undo") { showInLife(target, showToast = false) }))
        } catch (e: LifeError) {
            toasts.post(Toast("Couldn’t hide in Life", detail = e.reason, tone = Toast.Tone.Problem))
        }
    }
}

/** Restores visibility of a hidden person, chat, or matter in Life (#5468). */
internal fun App.doShowInLife(target: HiddenInLifeTarget, showToast: Boolean = true) {
    viewModelScope.launch {
        val api = store.api() ?: return@launch toasts.say("Life isn’t reachable right now.")
        try {
            api.changeHiddenInLife(ChatMarksChange(target.scope, hiddenInLife = false))
            store.settingsModel.refresh()
            refreshAfterVisibilityChange()
            if (showToast) toasts.say("Shown in Life")
        } catch (e: LifeError) {
            toasts.post(Toast("Couldn’t show in Life", detail = e.reason, tone = Toast.Tone.Problem))
        }
    }
}

internal fun App.hasOpenHiddenPage(currentHidden: HiddenInLife): Boolean =
    Tab.entries.any { tab ->
        pages.stack(tab).any { shown ->
            when (val page = shown.page) {
                is SettingsPathPage -> page.path == SettingsPath.Privacy(PrivacyPage.Hidden)
                is PersonPage -> page.ref in currentHidden.personRefs
                is MatterPage -> page.id in currentHidden.allHiddenMatterIDs
                is MatterHistoryPage -> page.id in currentHidden.allHiddenMatterIDs
                is MatterInstructionsPage -> page.id in currentHidden.allHiddenMatterIDs
                is ChatPage -> {
                    val resolved = chats.resolvedChatPage(page.target, page.around)
                    val target = resolved?.effectiveTarget ?: page.target
                    val chat = resolved?.chat
                    (target.chat ?: chat?.ref)?.let { it in currentHidden.chatRefs } == true ||
                        (target.person ?: chat?.person ?: chat?.personNotify?.person)?.let { it in currentHidden.personRefs } == true
                }
                else -> false
            }
        }
    }

internal fun App.purgeHiddenCaches(clearDetails: Boolean) {
    store.search.forget()
    chats.purgeHiddenCaches(includeLists = true, clearDetails = clearDetails, clearDisk = false)
    people.forget(clearDisk = false)
    store.agents.forgetWork()
    thread.clearRevealedHistory(clearDisk = false)
    lastHomeThreadRead.value = null
    if (clearDetails) {
        hiddenPageViews.clear()
        matters.forget()
    }
    viewModelScope.launch(Dispatchers.IO) {
        store.reads.clear()
        store.homeGlance.clear()
        store.watchRelay.clearContent()
        HomeWidget.refresh(getApplication<Application>())
        if (clearDetails) store.clearClipCache()
    }
}

internal fun App.refreshAfterVisibilityChange() {
    viewModelScope.launch { thread.refresh() }
    viewModelScope.launch { chats.list.refresh() }
    viewModelScope.launch { chats.archived.refresh() }
    viewModelScope.launch { people.loadDirectory() }
    viewModelScope.launch { store.agents.refreshWork() }
}
