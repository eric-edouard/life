package com.ericedouard.life.unlock

import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.ericedouard.life.answers.HostUnlock
import com.ericedouard.life.answers.PhoneProtection
import com.ericedouard.life.answers.SaysItIsHim
import com.ericedouard.life.connector.MCPClient
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.isOn
import com.ericedouard.life.signin.MacPassword
import com.ericedouard.life.signin.PhoneBiometry
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json

/**
 * Unlock state machine on this phone (`UnlockStore.swift`, `#5311`–`#5438` + `#5508` + `#5535`).
 * Shares `MacPassword` (one hardware-backed `BIOMETRIC_STRONG` Keystore item keyed by Mac link ID) with C5 Admin.
 * Guards against stale pre-save settings reads via `ReadToken` and wipes cleanly on unpair/re-pair/refusal.
 */
class UnlockStore(
    private val passwords: MacPassword,
    private val prefs: SharedPreferences,
    private val scope: CoroutineScope,
    private val biometry: () -> PhoneBiometry,
    private val feel: (Boolean) -> Unit = {},
    private val stayAwake: () -> Unit = {},
    private val unlockedForMillis: Long = 2_000L,
    private val busyForMillis: Long = 3_000L,
    private val slowAfterMillis: Long = 4_000L,
) {
    /** Identifies which pairing and save generation a settings read started under, so stale reads never undo a save. */
    data class ReadToken internal constructor(val pairingRevision: Int, val saveRevision: Int)

    sealed interface Phase {
        data object Idle : Phase
        data object Looking : Phase
        data object Confirming : Phase
        data class Sending(val isSlow: Boolean = false) : Phase
        data object Unlocked : Phase

        val isBusy: Boolean get() = this is Looking || this is Confirming || this is Sending
        val isSending: Boolean get() = this is Sending

        val caption: String?
            get() = when (this) {
                Idle -> null
                Looking -> "Waking your computer…"
                Confirming -> "Checking it’s you…"
                is Sending -> if (isSlow) "Still unlocking…" else "Unlocking…"
                Unlocked -> "Unlocked"
            }
    }

    sealed interface Save {
        data object Kept : Save
        data object Cancelled : Save
        data object BiometryLocked : Save
        data class Refused(val why: String) : Save
        data object NotKept : Save
    }

    /** Something only the computer can allow first (shown in `UnlockPage`). */
    enum class Gate { AllowTyping }

    private val _busy = MutableStateFlow(false)
    /** Observed by `SignInWorker` so Android keeps the process awake while an unlock is in flight. */
    val isBusyFlow: StateFlow<Boolean> = _busy.asStateFlow()

    var memory by mutableStateOf(UnlockMemory())
        private set
    var phase by mutableStateOf<Phase>(Phase.Idle)
        private set
    var trouble by mutableStateOf<UnlockTrouble?>(null)
        private set
    var gate by mutableStateOf<Gate?>(null)
        private set

    private var link: String? = null
    private var pairingRevision = 0
    private var saveRevision = 0
    private var isSaving = false
    private var isSwitchConfirmed = false
    private var settleJob: Job? = null

    /** This phone keeps the paired computer's password. Known without asking the computer. */
    val hasPassword: Boolean get() = memory.hasPassword && passwords.isKept(link)

    /** Unlock has to be set up on this phone first, and can be: what a card says before the tap. */
    val needsSetUp: Boolean get() = !hasPassword && biometry().available

    private fun updatePhase(next: Phase) {
        phase = next
        _busy.value = next.isBusy
    }

    /** Called on startup, pairing change, and unpair (`null`). Sweeps passwords not matching `link`. */
    fun paired(macLink: String?) {
        val next = macLink?.takeIf { it.isNotBlank() }
        if (next == link && pairingRevision > 0) return
        link = next
        pairingRevision++
        saveRevision++
        isSaving = false
        isSwitchConfirmed = false
        settleJob?.cancel()
        settleJob = null
        updatePhase(Phase.Idle)
        trouble = null
        gate = null
        passwords.sweep(keeping = next)
        memory = if (next == null) {
            clearMemory()
            UnlockMemory()
        } else {
            loadMemory(next).let { loaded ->
                // Reconcile metadata with Keystore entry existence without prompting biometrics.
                if (loaded.hasPassword && !passwords.isKept(next)) {
                    loaded.forgot(null).also { persistMemory(next, it) }
                } else {
                    loaded
                }
            }
        }
    }

    /** Captures the current pairing & save generation BEFORE a `read_settings` request starts. */
    fun beginRead(): ReadToken = ReadToken(pairingRevision = pairingRevision, saveRevision = saveRevision)

    /** Applies a settings read that started with `token` (null when called directly in tests for current generation). */
    fun read(view: SettingsView, token: ReadToken? = null) {
        if (token != null && (token.pairingRevision != pairingRevision || token.saveRevision != saveRevision)) return
        if (isSaving) return
        val activeLink = link ?: return
        val setting = view.setting(SettingsMap.UNLOCK_FROM_PHONE)
        if (view.hostUnlock != null && setting != null && !setting.isUnavailable) {
            isSwitchConfirmed = false
            if (!setting.value.isOn && memory.hasPassword) {
                // Switch is genuinely off on the Mac: forget Unlock's password only (never a C5 Admin-only password).
                passwords.forget(activeLink)
                updateMemory(memory.forgot(null))
            }
        }
        // The red card clears only when the computer reads open (`isLocked == false`).
        if (view.hostUnlock?.isLocked == false && memory.isLeftTyped) {
            updateMemory(memory.copy(isLeftTyped = false))
            if (trouble == UnlockTrouble.LeftTyped) trouble = null
        }
    }

    /** Current Unlock state for UI rendering. Pure (no state writes during composition) and never prompts biometrics. */
    fun state(view: SettingsView?): UnlockState {
        val effectiveMemory = if (link != null && memory.hasPassword && !hasPassword) {
            memory.copy(hasPassword = false, isUntried = false)
        } else {
            memory
        }
        return UnlockState.of(
            view = view,
            memory = effectiveMemory,
            hasBiometry = biometry().available,
            isSwitchConfirmed = isSwitchConfirmed,
        )
    }

    fun show(problem: UnlockTrouble) {
        trouble = problem
    }

    fun dismiss() {
        trouble = null
    }

    fun clearGate() {
        gate = null
    }

    /**
     * Explicit tap to save/change the computer password for Unlock:
     * 1. Requires strong biometrics (`BIOMETRIC_STRONG`).
     * 2. Prompts biometrics ONCE with the Keystore encrypt cipher.
     * 3. Turns on `host.unlockFromPhone` via `turnOn` (returns null on success or refusal text).
     * 4. Seals and stores ONLY after `turnOn` succeeds and neither pairing swap nor `forget()` intervened.
     */
    suspend fun save(password: String, turnOn: suspend () -> String?): Save {
        val activeLink = link ?: return Save.Refused(MCPClient.NOT_ENCRYPTED)
        if (!UnlockSeal.fits(password)) return Save.Refused("Passwords can be up to 255 bytes.")
        if (!biometry().available) return Save.NotKept

        val myPairing = pairingRevision
        val mySave = ++saveRevision
        isSaving = true
        try {
            val result = passwords.keepAfter(
                password = password,
                link = activeLink,
                reason = biometry().prompt,
                isCancelled = { pairingRevision != myPairing || saveRevision != mySave },
                beforeSave = turnOn,
            )
            if (pairingRevision != myPairing || saveRevision != mySave) return Save.Cancelled
            return when (result) {
                MacPassword.KeepAfter.Kept -> {
                    saveRevision++
                    isSwitchConfirmed = true
                    trouble = null
                    gate = null
                    updateMemory(memory.saved())
                    Save.Kept
                }
                MacPassword.KeepAfter.Cancelled -> Save.Cancelled
                MacPassword.KeepAfter.BiometryLocked -> Save.BiometryLocked
                is MacPassword.KeepAfter.Refused -> Save.Refused(result.why)
                MacPassword.KeepAfter.NotKept -> Save.NotKept
            }
        } finally {
            isSaving = false
        }
    }

    /** Forgets the kept password (Turn off in Unlock sheet, or Delete in Saved logins). */
    fun forget(expected: String? = link): Boolean {
        if (expected == null || expected != link || !passwords.forget(expected)) return false
        saveRevision++
        isSwitchConfirmed = false
        updateMemory(memory.forgot(null))
        if (trouble == UnlockTrouble.Wrong || trouble == UnlockTrouble.BiometryChanged) trouble = null
        return true
    }

    /** Called by `AdminRuns` when macOS refused the shared password on `POST /admin/run`. */
    fun adminRefused() {
        if (!memory.hasPassword) return
        saveRevision++
        isSwitchConfirmed = false
        updateMemory(memory.forgot(UnlockMemory.Again.Wrong))
    }

    /**
     * One explicit owner tap to unlock the computer (from Settings > Computer or a card's `unlocksHost` option).
     * Returns `HostUnlock.Outcome.Unlocked` ONLY when the Mac explicitly answered `"unlocked"`.
     */
    suspend fun run(
        api: UnlockTransport?,
        isOutOfReach: Boolean,
        state: UnlockState,
        onUnlocked: suspend () -> Unit = {},
    ): HostUnlock.Outcome {
        if (phase.isBusy) return HostUnlock.Outcome.Cancelled
        val currentBiometry = biometry()
        if (isOutOfReach || api == null) {
            trouble = UnlockTrouble.OutOfReach
            feel(false)
            return HostUnlock.Outcome.Failed(UnlockTrouble.OutOfReach.title(currentBiometry))
        }
        if (state == UnlockState.NoBiometry || !currentBiometry.available) {
            trouble = UnlockTrouble.NoBiometry
            feel(false)
            return HostUnlock.Outcome.Failed(
                currentBiometry.help,
                missing = PhoneProtection.Biometrics.takeIf { currentBiometry.status == PhoneBiometry.Status.NotEnrolled },
            )
        }
        val activeLink = link ?: run {
            return HostUnlock.Outcome.Failed(MCPClient.NOT_ENCRYPTED)
        }
        if (state !is UnlockState.Ready) {
            return HostUnlock.Outcome.Failed(
                when (state) {
                    UnlockState.AtComputerOnly -> "A Windows computer can’t be unlocked from a phone."
                    UnlockState.Unknown -> "Your computer didn’t answer. Try again."
                    else -> "This phone doesn’t have your computer’s password yet. Tap Unlock to type it."
                },
            )
        }

        val runPairing = pairingRevision
        settleJob?.cancel()
        settleJob = null
        trouble = null
        gate = null
        updatePhase(Phase.Looking)
        stayAwake()

        var slowJob: Job? = null
        val end = try {
            UnlockTry.run(
                api = api,
                password = {
                    if (pairingRevision == runPairing) updatePhase(Phase.Confirming)
                    passwords.kept(activeLink, "Unlock your computer")
                },
                sending = {
                    if (pairingRevision == runPairing) {
                        updatePhase(Phase.Sending(isSlow = false))
                        slowJob = scope.launch {
                            delay(slowAfterMillis)
                            if (pairingRevision == runPairing && phase is Phase.Sending) {
                                updatePhase(Phase.Sending(isSlow = true))
                            }
                        }
                    }
                },
            )
        } catch (e: CancellationException) {
            slowJob?.cancel()
            if (pairingRevision == runPairing) updatePhase(Phase.Idle)
            throw e
        } finally {
            slowJob?.cancel()
        }

        if (pairingRevision != runPairing) return HostUnlock.Outcome.Cancelled

        return when (end) {
            UnlockTry.End.Cancelled -> {
                updatePhase(Phase.Idle)
                HostUnlock.Outcome.Cancelled
            }
            UnlockTry.End.BiometryChanged -> {
                saveRevision++
                isSwitchConfirmed = false
                updateMemory(memory.forgot(UnlockMemory.Again.BiometryChanged))
                trouble = UnlockTrouble.BiometryChanged
                updatePhase(Phase.Idle)
                feel(false)
                HostUnlock.Outcome.Failed(UnlockTrouble.BiometryChanged.title(currentBiometry))
            }
            UnlockTry.End.OutOfReach -> apply(UnlockResult.outOfReach, activeLink, runPairing, currentBiometry, onUnlocked)
            is UnlockTry.End.Refused -> apply(UnlockResult.ofRefusal(end.why), activeLink, runPairing, currentBiometry, onUnlocked)
            is UnlockTry.End.Answered -> apply(UnlockResult.ofFinish(end.answer), activeLink, runPairing, currentBiometry, onUnlocked)
        }
    }

    @OptIn(SaysItIsHim::class)
    private suspend fun apply(
        result: UnlockResult,
        activeLink: String,
        runPairing: Int,
        currentBiometry: PhoneBiometry,
        onUnlocked: suspend () -> Unit,
    ): HostUnlock.Outcome {
        updateMemory(memory.took(result))
        if (result.forgets) {
            saveRevision++
            isSwitchConfirmed = false
            passwords.forget(activeLink)
        }
        return when (val shows = result.shows) {
            UnlockResult.Shows.Unlocked -> {
                trouble = null
                gate = null
                updatePhase(Phase.Unlocked)
                feel(true)
                scheduleIdle(runPairing, unlockedForMillis)
                onUnlocked()
                HostUnlock.Outcome.Unlocked()
            }
            UnlockResult.Shows.StillUnlocking -> {
                updatePhase(Phase.Sending(isSlow = true))
                scheduleIdle(runPairing, busyForMillis)
                HostUnlock.Outcome.Failed("Still unlocking your computer. Try again in a moment.")
            }
            UnlockResult.Shows.AllowTyping -> {
                updatePhase(Phase.Idle)
                gate = Gate.AllowTyping
                feel(false)
                HostUnlock.Outcome.Failed("Let Life type on your computer, then tap Unlock again.")
            }
            UnlockResult.Shows.Off -> {
                updatePhase(Phase.Idle)
                trouble = null
                HostUnlock.Outcome.Failed("Unlock is off on your computer. Tap Unlock to turn it on.")
            }
            is UnlockResult.Shows.Trouble -> {
                updatePhase(Phase.Idle)
                trouble = shows.trouble
                feel(shows.trouble == UnlockTrouble.AlreadyOpen)
                val why = shows.trouble.title(currentBiometry)
                if (shows.trouble == UnlockTrouble.AlreadyOpen) {
                    onUnlocked()
                    HostUnlock.Outcome.AlreadyOpen(why)
                } else {
                    HostUnlock.Outcome.Failed(why)
                }
            }
        }
    }

    private fun scheduleIdle(runPairing: Int, afterMillis: Long) {
        settleJob?.cancel()
        settleJob = scope.launch {
            delay(afterMillis)
            if (pairingRevision == runPairing && (phase == Phase.Unlocked || phase == Phase.Sending(isSlow = true))) {
                updatePhase(Phase.Idle)
            }
        }
    }

    private fun updateMemory(next: UnlockMemory) {
        memory = next
        link?.let { persistMemory(it, next) }
    }

    private fun loadMemory(activeLink: String): UnlockMemory {
        val savedLink = prefs.getString(PREF_LINK, null)
        if (savedLink != activeLink) return UnlockMemory()
        val raw = prefs.getString(PREF_MEMORY, null) ?: return UnlockMemory()
        return runCatching { json.decodeFromString<UnlockMemory>(raw) }.getOrElse { UnlockMemory() }
    }

    private fun persistMemory(activeLink: String, value: UnlockMemory) {
        prefs.edit()
            .putString(PREF_LINK, activeLink)
            .putString(PREF_MEMORY, json.encodeToString(value))
            .apply()
    }

    private fun clearMemory() {
        prefs.edit().remove(PREF_LINK).remove(PREF_MEMORY).apply()
    }

    companion object {
        const val PREFIX = "unlock."
        private const val PREF_LINK = "${PREFIX}link"
        private const val PREF_MEMORY = "${PREFIX}memory"
        private val json = Json { ignoreUnknownKeys = true }
    }
}
