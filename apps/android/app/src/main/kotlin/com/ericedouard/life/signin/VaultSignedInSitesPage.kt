package com.ericedouard.life.signin

import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.settings.AreYouSure
import com.ericedouard.life.settings.PlainRow
import com.ericedouard.life.settings.Said
import com.ericedouard.life.settings.SettingsColumn
import com.ericedouard.life.settings.WhileInFront
import com.ericedouard.life.settings.hisClock
import com.ericedouard.life.settings.inset
import com.ericedouard.life.ui.Motion
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.holdsHeight
import com.ericedouard.life.ui.isReducedMotion
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

internal fun retainedSessionDetail(session: RetainedSession, zone: ZoneId = ZoneId.systemDefault()): String {
    val instant = session.lastUsedInstant ?: return session.account
    val formatted = DateTimeFormatter.ofPattern("d MMMM", Locale.ENGLISH).withZone(zone).format(instant)
    return "${session.account}, last used $formatted"
}

/** Signed-in sites subpage (§5.5): always listed, disclaimer at top, sorted last-used-first, Sign out holds height. */
@Composable
internal fun VaultSignedInSitesBody(
    summary: VaultSummary,
    api: () -> LifeAPI?,
    padding: PaddingValues,
) {
    OutOfRecents()
    val state by summary.state.collectAsStateWithLifecycle()
    val clock = hisClock()
    val scope = rememberCoroutineScope()
    val reducedMotion = isReducedMotion

    var displayed by remember { mutableStateOf(state.retainedSessions.lastValue) }
    var toRevoke by remember { mutableStateOf<RetainedSession?>(null) }
    var revokingIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var signedOutIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var pendingRevokeIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var failedIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    var lostIds by remember { mutableStateOf<Set<String>>(emptySet()) }

    WhileInFront {
        summary.refreshComputer()
        val latest = summary.state.value.retainedSessions.lastValue
        if (latest != null && signedOutIds.isEmpty()) displayed = latest
    }

    val read = state.retainedSessions
    val isOffline = read is VaultSummary.Read.Failed
    val sessions = displayed ?: read.lastValue

    SettingsColumn(padding) {
            Said("Websites kept signed in on your computer.", isLarge = true)
            Said("Agents with full access can open pages and save files on these sites without asking you again. They can’t click or type there.")

            when {
                read is VaultSummary.Read.Unread -> {
                    // Reserved quiet wait.
                }

                isOffline && sessions == null -> {
                    Said("Life couldn’t check which sites are signed in.", isProblem = true)
                    Pill("Try again", primary = false, Modifier.inset.padding(vertical = 4.dp)) {
                        scope.launch { summary.refreshComputer() }
                    }
                }

                sessions.isNullOrEmpty() -> {
                    Said("None. When you sign in for an agent, you can turn on Stay signed in on your computer.")
                }

                else -> {
                    sessions.forEach { session ->
                        val isSignedOut = session.id in signedOutIds
                        val isPending = session.state == "revoking" || session.id in pendingRevokeIds
                        val isBusy = session.id in revokingIds
                        val isFailed = session.id in failedIds
                        val isLost = session.id in lostIds
                        val detail = when {
                            isSignedOut -> "Signed out"
                            isPending -> "Signing out when its browser closes"
                            isLost -> "Life couldn’t tell if it signed out."
                            isFailed -> "Couldn’t sign out. Try again."
                            else -> retainedSessionDetail(session)
                        }
                        val flagged = (isFailed || isLost) && !isSignedOut && !isPending
                        val showButton = !isSignedOut && !isPending && !isLost

                        AnimatedContent(
                            targetState = Triple(detail, flagged, showButton),
                            transitionSpec = { Motion.replaces(reducedMotion) },
                            label = "siteRow:${session.id}",
                            modifier = Modifier.holdsHeight(isSignedOut || isPending),
                        ) { (shownDetail, isFlag, hasButton) ->
                            PlainRow(
                                title = session.siteLabel,
                                detail = shownDetail,
                                modifier = Modifier.alpha(if (isSignedOut) 0.55f else 1f),
                                isFlagged = isFlag,
                                leading = { VaultLetterTile(session.siteLabel) },
                                trailing = if (hasButton) {
                                    {
                                        VaultRowPill(
                                            label = if (isBusy) "Signing out" else "Sign out",
                                            contentDescription = "Sign out of ${session.siteLabel}",
                                            enabled = !isOffline && !isBusy,
                                            isBusy = isBusy,
                                        ) { toRevoke = session }
                                    }
                                } else null,
                            )
                        }
                    }

                    if (isOffline) {
                        read.lastAt?.let { at ->
                            Said("Your computer isn’t answering. This is from ${clock.time(at)}.")
                        }
                    }
                    Said("Signing out deletes the session from your computer. The website may still list it under your account there.")
                }
            }
        }

    toRevoke?.let { session ->
        AreYouSure(
            title = "Sign out on your computer?",
            message = "${session.account} on ${session.siteLabel}",
            action = "Sign out",
            isDestructive = true,
        ) { isYes ->
            toRevoke = null
            if (isYes) scope.launch {
                val client = api() ?: return@launch
                revokingIds = revokingIds + session.id
                failedIds = failedIds - session.id
                lostIds = lostIds - session.id
                try {
                    when (client.revokeRetainedSession(session.id)) {
                        RevokeSessionOutcome.Pending -> pendingRevokeIds = pendingRevokeIds + session.id
                        RevokeSessionOutcome.Revoked -> signedOutIds = signedOutIds + session.id
                        RevokeSessionOutcome.Unknown -> lostIds = lostIds + session.id
                    }
                    if (session.id in lostIds) {
                        summary.refreshComputer()
                        displayed = summary.state.value.retainedSessions.lastValue
                        lostIds = lostIds - session.id
                    } else {
                        // Update summary immediately for the Hub while keeping signed-out rows held in place here.
                        val latest = runCatching { client.readRetainedSessions() }.getOrNull()
                        if (latest != null) {
                            summary.updateRetainedSessions(latest)
                            if (session.id !in signedOutIds) displayed = latest.sortedLastUsedFirst()
                        }
                    }
                } catch (e: LifeError) {
                    currentCoroutineContext().ensureActive()
                    if (e.isLost) {
                        lostIds = lostIds + session.id
                        summary.refreshComputer()
                        lostIds = lostIds - session.id
                    } else {
                        failedIds = failedIds + session.id
                    }
                } finally {
                    revokingIds = revokingIds - session.id
                }
            }
        }
    }
}
