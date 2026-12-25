package com.ericedouard.life.settings.lives

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.answers.Party
import com.ericedouard.life.connector.LifeError
import java.time.Instant
import kotlinx.coroutines.delay

/** Connecting someone's Life with his, from either end: an invite they scan or paste, or theirs on this phone. The invite
 * lives in here alone, and goes with the page. `person`: whose page he came from, null when he says who. */
class ConnectFlow(
    private val lives: ConnectedLivesModel, person: Party?, hasCode: Boolean, private val now: () -> Instant = Instant::now,
) {
    enum class Step { Promise, Who, Invite, Enter, Confirm, Choice, Connected }

    var step by mutableStateOf(if (hasCode) Step.Enter else Step.Promise)
        private set
    /** Whom he picked, and their name when Life has no page for them. */
    var picked by mutableStateOf(person)
        private set
    var name by mutableStateOf(person?.name)
        private set
    var invite by mutableStateOf<LifeInvite?>(null)
        private set
    var hasRunOut by mutableStateOf(false)
        private set
    var trust by mutableStateOf(LifeTrust.AskFirst)
    var isBusy by mutableStateOf(false)
        private set
    var failure by mutableStateOf<String?>(null)
    private var token by mutableStateOf("")
    /** When each Life was connected as the invite was made: a new or changed one is who used it. */
    private var before = emptyMap<String, Instant>()

    val inviter: String? get() = LifeInvite.inviterOf(token)
    /** Whom the pages name: his pick, else the name in the invite. */
    val who: String get() = name ?: inviter ?: "someone"

    fun go(next: Step) {
        failure = null
        step = next
    }

    /** He said who it is: `ownName` signs the invite. */
    suspend fun pick(party: Party?, typed: String, ownName: String) {
        picked = party
        name = party?.name ?: typed
        if (token.isEmpty()) makeInvite(ownName) else go(Step.Choice)
    }

    /** What he scanned or pasted. */
    fun accept(text: String, people: List<Party>) {
        val read = LifeInvite.tokenIn(text)
        val inviter = read?.let(LifeInvite::inviterOf)
        if (read == null || inviter == null) {
            failure = "That isn’t an invite from Life."
            return
        }
        token = read
        // His pick, else who the invite's name most likely is.
        picked = picked ?: people.named(inviter)
        name = picked?.name
        go(if (name == null) Step.Who else Step.Confirm)
    }

    suspend fun makeInvite(ownName: String) {
        if (isBusy) return
        isBusy = true
        failure = null
        try {
            lives.refresh()
            val held = lives.lives ?: return refuse("Your computer didn’t answer. Try again.")
            before = held.peers.associate { it.endpointId to it.pairedAt }
            invite = lives.invite(ownName, picked?.ref)
            hasRunOut = false
            go(Step.Invite)
        } catch (e: LifeError) {
            refuse(e.reason)
        } finally {
            isBusy = false
        }
    }

    /** Picking who leads to an invite too: back where the button and the reason both show. */
    private fun refuse(why: String) {
        if (step == Step.Who) step = Step.Promise
        failure = why
    }

    /** Reads again while the invite waits. He may be in another app meanwhile, so coming back reads at once. */
    suspend fun watch() {
        while (step == Step.Invite && !hasRunOut) {
            val ends = invite?.expiresAt ?: return
            lives.refresh()
            val joined = lives.lives?.peers?.firstOrNull { before[it.endpointId] != it.pairedAt }
            if (joined != null) {
                name = joined.name
                return go(Step.Connected)
            }
            val left = ends.toEpochMilli() - now().toEpochMilli()
            if (left <= 0) hasRunOut = true else delay(left.coerceIn(1_000, 3_000))
        }
    }

    suspend fun join(ownName: String, rule: String) {
        if (isBusy) return
        isBusy = true
        failure = null
        try {
            val said = if (trust == LifeTrust.Direct) rule.trim() else ""
            val why = lives.change(LifeChange.join(token, ownName, picked?.ref, trust, said))
            if (why == null) go(Step.Connected) else failure = why
        } finally {
            isBusy = false
        }
    }
}
