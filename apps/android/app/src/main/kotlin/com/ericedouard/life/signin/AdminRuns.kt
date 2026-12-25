package com.ericedouard.life.signin

import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.connector.AdminRunOutcome
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.connector.runAsAdmin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/**
 * Tap-only controller for admin command approvals (`AdminForm.swift` + `LifeStore+Admin.swift`, C5).
 * Only an explicit owner tap calls `open` or `run`: never a view appearing or recomposing.
 */
class AdminRuns(
    private val life: (pairingId: String) -> LifeAPI,
    /** Current pairing `(pairingId, macLinkId)` captured at tap time; null when unpaired. */
    private val pairing: () -> Pair<String, String?>?,
    private val scope: CoroutineScope,
    val passwords: MacPassword,
    private val stayAwake: () -> Unit = {},
    private val onRefused: () -> Unit = {},
) {
    /** Per-card UI state for an admin approval form. Never stores the password. */
    data class Flow(
        val pairingId: String,
        val macLinkId: String?,
        val cardVersion: String,
        val isBusy: Boolean = false,
        val said: String? = null,
        val accepted: Boolean = false,
    )

    private val held = MutableStateFlow<Map<String, Flow>>(emptyMap())
    val flows: StateFlow<Map<String, Flow>> get() = held

    /** Whether the currently paired computer has a kept password (metadata only, no biometric prompt). */
    fun isPasswordKept(): Boolean = passwords.isKept(pairing()?.second)

    /** Opens the approval form for `card` on an explicit tap, capturing the active pairing. Does NOT submit. */
    fun open(card: RequestForOwner) {
        val (pairingId, link) = pairing() ?: return
        held.update { map ->
            if (map[card.ref]?.isBusy == true) map
            else map + (card.ref to Flow(pairingId = pairingId, macLinkId = link, cardVersion = card.cardVersion))
        }
    }

    /**
     * Explicit tap on "Run once". Sends `typed` (or reads the kept password behind `BIOMETRIC_STRONG` when `typed == null`)
     * to `POST /admin/run` over the Mac link captured when opened/tapped. Never retries automatically.
     */
    fun run(
        card: RequestForOwner,
        typed: String?,
        computer: String,
        onSettled: () -> Unit = {},
    ) {
        val existing = held.value[card.ref]
        if (existing?.isBusy == true) return
        val active = pairing() ?: return
        val targetPairingId = existing?.pairingId ?: active.first
        val targetLink = existing?.macLinkId ?: active.second
        // Pairing changed since the form was opened: refuse to send to another computer.
        if (targetPairingId != active.first) {
            held.update { it - card.ref }
            return
        }
        if (targetLink.isNullOrBlank()) {
            held.update {
                it + (card.ref to Flow(targetPairingId, null, card.cardVersion, isBusy = false, said = MCPClient.NOT_ENCRYPTED))
            }
            return
        }

        held.update {
            it + (card.ref to Flow(targetPairingId, targetLink, card.cardVersion, isBusy = true, said = null))
        }
        stayAwake()
        scope.launch {
            var refresh = false
            try {
                val approval = passwords.approve(
                    typed = typed,
                    link = targetLink,
                    reason = "Run this on $computer",
                ) { password ->
                    // Re-check pairing hasn't swapped while biometric prompt was up.
                    if (pairing()?.first != targetPairingId) throw LifeError.NotPaired
                    when (life(targetPairingId).runAsAdmin(card.ref, card.cardVersion, password)) {
                        AdminRunOutcome.ACCEPTED -> MacPassword.Verdict.Accepted
                        AdminRunOutcome.REFUSED -> MacPassword.Verdict.Refused
                        AdminRunOutcome.NOT_ASKED, AdminRunOutcome.UNKNOWN -> MacPassword.Verdict.NotAsked
                    }
                }
                when (approval) {
                    is MacPassword.Approval.NotSent -> {
                        change(card.ref, targetPairingId) { it.copy(isBusy = false, said = approval.why) }
                    }
                    is MacPassword.Approval.Sent -> {
                        refresh = true
                        when (approval.verdict) {
                            MacPassword.Verdict.Accepted ->
                                change(card.ref, targetPairingId) { it.copy(isBusy = false, said = null, accepted = true) }
                            MacPassword.Verdict.Refused -> {
                                onRefused()
                                change(card.ref, targetPairingId) { it.copy(isBusy = false, said = "$computer didn’t accept that password.") }
                            }
                            MacPassword.Verdict.NotAsked ->
                                change(card.ref, targetPairingId) { it.copy(isBusy = false, said = "macOS didn’t ask for the password, so nothing ran.") }
                        }
                    }
                }
            } catch (e: LifeError) {
                refresh = true
                change(card.ref, targetPairingId) { it.copy(isBusy = false, said = e.reason) }
            } finally {
                if (refresh) onSettled()
            }
        }
    }

    /** Card left screen: drops finished state so reopening starts fresh. */
    fun left(ref: String) {
        held.update { map -> if (map[ref]?.accepted == true) map - ref else map }
    }

    /** Pairing ended or swapped. */
    fun forget() {
        held.value = emptyMap()
    }

    private fun change(ref: String, pairingId: String, update: (Flow) -> Flow) {
        held.update { map ->
            val current = map[ref]?.takeIf { it.pairingId == pairingId } ?: return@update map
            map + (ref to update(current))
        }
    }
}
