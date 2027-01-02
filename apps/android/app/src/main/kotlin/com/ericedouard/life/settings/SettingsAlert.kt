package com.ericedouard.life.settings

import com.ericedouard.life.connector.OutOfReachReason
import com.ericedouard.life.connector.LifeError
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import com.ericedouard.life.settings.phone.SettingsReminders

internal const val FULL_DISK_ACCESS = "permission:full_disk_access"

/** Where a fix lands: never a general page (the iPhone's `SettingsFix.Landing`). */
sealed interface Landing {
    /** The computer asked again, then what to check there. */
    data object Reach : Landing
    /** The pendant's page, its recordings asked for. */
    data object SyncPendant : Landing
    /** The pendant's page, where one is found. */
    data object Pendant : Landing
    data class Page(val path: SettingsPath) : Landing
    /** A step opened on his computer. */
    data class ComputerStep(val id: String) : Landing

    /** Whether this app draws it: until it does, no button leads there. */
    val isBuilt: Boolean get() = this !is Page || path.isBuilt
}

/** What stopped and needs him now, on Settings' first screen: one shows, the rest wait behind it in this order. What was
 * never set up is a step of setup (`SetupProgress`), never one of these (the iPhone's `SettingsAlert`). */
sealed class SettingsAlert(
    /** The same thing whatever its reason is today: what a reminder holds on to. */
    val id: String,
    /** Its name in a list of several; `nameInside` after the first, where a product keeps its capital. */
    val name: String, val nameInside: String,
    val button: String, val landing: Landing,
    /** The page it stays on, whatever he puts away. */
    val home: String,
) {
    /** This phone itself has no internet: nothing is known of the computer. */
    data object Offline : SettingsAlert("offline", "Internet", "internet", "Try again", Landing.Reach, "Connection")
    data object OutOfReach : SettingsAlert("outOfReach", "Connection", "connection", "Try again", Landing.Reach, "Connection")
    /** The computer answered, and won't let this phone in: `why`, in the phone's words. */
    data class NotLetIn(val why: String) :
        SettingsAlert(NOT_LET_IN, "Connection", "connection", "Open Connection", Landing.Page(SettingsPath.Phone(PhonePage.Connection)), "Connection")
    data class MemoryAiUsedUp(val ai: String, val until: Long) :
        SettingsAlert(MEMORY_AI, "Memory AI", "Memory AI", "Use another AI", Landing.Page(SettingsPath.Ai(AiPage.Memory)), "Memory AI")
    data class MemoryAiSignedOut(val ai: String) :
        SettingsAlert(MEMORY_AI, "Memory AI", "Memory AI", "Sign in again", Landing.ComputerStep("ai"), "Memory AI")
    data class MemoryAiStopped(val why: String?) :
        SettingsAlert(MEMORY_AI, "Memory AI", "Memory AI", "Fix Memory AI", Landing.Page(SettingsPath.Ai(AiPage.Memory)), "Memory AI")
    data object AccessGone : SettingsAlert("access", "Access", "access", "Allow it again", Landing.ComputerStep(FULL_DISK_ACCESS), "Computer setup")
    data object BackupStopped : SettingsAlert("backup", "Backup", "backup", "Fix backup", Landing.ComputerStep("backup"), "Backup")
    /** A messaging app Life is signed out of; `fromPhone`: a phone can sign it in again. */
    data class SignedOut(val source: String, val app: String, val fromPhone: Boolean = true) : SettingsAlert(
        "network:$source", app, app, if (fromPhone) "Sign in" else "Open",
        // One that finishes on his computer says so on its page first.
        Landing.Page(
            if (fromPhone) SettingsPath.ReconnectNetwork(source, app) else SettingsPath.MessagingNetworks,
        ), "Data sources",
    )
    data object PendantFull : SettingsAlert("pendantFull", "Pendant", "pendant", "Sync now", Landing.SyncPendant, "Pendant")
    /** Oldest unheard conversation under "My conversations" ended over 24 hours ago. */
    data object UnheardVoices : SettingsAlert(
        "unheardVoices", "New voices", "new voices", "New voices", Landing.Page(SettingsPath.NewVoices), "Pendant",
    )
    /** Any other step that worked and broke. */
    data class StepStopped(val step: ListedSetupStep) :
        SettingsAlert("step:${step.id}", step.label, step.label, "Fix it", step.landing ?: Landing.ComputerStep(step.id), "Computer setup")

    val title: String get() = title(null)

    fun title(backup: ListedSetupStep?): String = when (this) {
        Offline -> "This phone is offline"
        OutOfReach -> "Can’t reach your computer"
        is NotLetIn -> "Not connected"
        is MemoryAiUsedUp, is MemoryAiSignedOut, is MemoryAiStopped -> "Life can’t learn right now"
        AccessGone -> "Life can’t read your messages"
        BackupStopped -> if (backup?.problem == "unchecked") "Backup couldn’t be checked" else "Backup stopped"
        is SignedOut -> "$app is signed out"
        PendantFull -> "Your pendant is full"
        UnheardVoices -> "Life couldn’t check some voices for a day."
        is StepStopped -> "${step.label} stopped working"
    }

    /** `since`: when the computer stopped answering. `window`: its window waiting there. */
    fun line(since: Long?, window: Window?, backup: ListedSetupStep? = null, clock: (Long) -> String): String {
        if (window == Window.Locked) return "Unlock your computer there. Life’s window is waiting."
        if (window == Window.Open) return "Life’s window is open on your computer."
        val said = when (this) {
            Offline -> "Life comes back as soon as you’re online."
            OutOfReach -> "It may be asleep or offline." + (since?.let { " No answer since ${clock(it)}." } ?: "")
            is NotLetIn -> why
            is MemoryAiUsedUp -> "$ai is used up until ${clock(until)}. Nothing new is added to your memory."
            is MemoryAiSignedOut -> "$ai is signed out. Nothing new is added to your memory."
            is MemoryAiStopped -> why ?: "Nothing new is added to your memory."
            AccessGone -> "Your computer took back Full Disk Access."
            BackupStopped -> backup?.reason ?: if (backup?.problem == "unchecked") {
                "The last backup was made, but checking it failed."
            } else {
                "Nothing new is copied."
            }
            is SignedOut -> "Its messages don’t reach Life."
            PendantFull -> "New audio replaces the oldest until it syncs. Keep it near your phone."
            UnheardVoices -> "Open New voices to keep or delete them."
            is StepStopped -> step.reason ?: "It worked before."
        }
        return if (landing.isBuilt) said else "$said Fixing it isn’t on Android yet. Use Life on an iPhone."
    }

    enum class Window { Open, Locked }

    /** Its window waits on the computer now, where he left it. */
    fun windowWaiting(view: SettingsView?): Window? {
        if ((landing as? Landing.ComputerStep)?.id?.let { view?.macStep(it)?.status } != MacStep.Status.Waiting) return null
        return if (view?.hostUnlock?.isLocked == true) Window.Locked else Window.Open
    }

    /** What he can say no to: a setting he already has, turned off. */
    val wayOut: WayOut?
        get() = when (this) {
            BackupStopped -> WayOut(
                "backup", null, "Go without", "Turn off backup?", "If your computer breaks, everything in Life that wasn’t copied is lost.",
                "Turn off", "Backup is off",
            )
            is SignedOut -> WayOut(
                "sources", source, "Stop using $app", "Stop using $app?",
                "Life no longer reads or sends $app messages. What it already knows stays. Turn it on again in Data sources.",
                "Stop using it", "Life stopped using $app",
            )
            else -> null
        }

    /** Which of his three things it is about (the iPhone's `SettingsAlert.thing`). */
    val thing: SettingsArea
        get() = when (this) {
            Offline, is SignedOut -> SettingsArea.Phone
            PendantFull, UnheardVoices -> SettingsArea.Pendant
            else -> SettingsArea.Computer
        }

    /** The setup step it is about, so setup doesn't ask for it too. */
    internal val setupStep: String?
        get() = when (this) {
            is MemoryAiUsedUp, is MemoryAiSignedOut, is MemoryAiStopped -> "ai"
            AccessGone -> "full_disk_access"
            BackupStopped -> "backup"
            is SignedOut -> "messaging"
            is StepStopped -> step.id
            else -> null
        }

    companion object {
        const val MEMORY_AI = "memoryAI"
        /** Shown before a step's usual lead when it broke again within a week of the last fix. */
        const val DID_NOT_HOLD = "The last fix didn’t hold. "
        /** Never `OutOfReach`'s: a computer asleep each night may be put away for good, a phone it no longer knows may not go with it. */
        const val NOT_LET_IN = "notLetIn"

        /** Everything that needs him, most serious first. What Life hasn't said is left out, never guessed broken, and what
         * he turned off is settled. */
        fun inOrder(facts: SettingsFacts, now: Long): List<SettingsAlert> {
            val pendant = listOfNotNull(PendantFull.takeIf { facts.isPendantFull == true })
            // Refusal is checked before out-of-reach so the "Not connected" card is never hidden by it.
            if (facts.isUnknownPhone) return listOf(NotLetIn(OutOfReachReason.UNKNOWN_PHONE_CONNECTION_LINE)) + pendant
            // What the computer said before it went away may no longer be so.
            if (facts.isOutOfReach) return listOf(if (facts.isOffline) Offline else OutOfReach) + pendant
            val on = facts.integrations.orEmpty().filter { it.state != Integration.State.Off && !it.isOff }
            val signedOut = on.filter { it.hasStopped && it.holds != null && it.network != null }
                .map { SignedOut(it.network!!, it.name, fromPhone = it.canReconnectFromPhone == true) }
            val view = facts.view ?: return listOfNotNull(facts.problem?.let(::NotLetIn)) + signedOut + pendant
            // Each of these has its own card.
            val said = setOf("ai", "full_disk_access", "backup") + if (signedOut.isEmpty()) emptySet() else setOf("messaging")
            val isGoogleGone = on.any { it.holds != null && it.isMissing("sign_in", "google") }
            val steps = view.setupSteps.orEmpty().filter {
                it.id !in said && (it.state == ListedSetupStep.State.Broken || it.id == "google" && it.state == ListedSetupStep.State.Waiting && isGoogleGone)
            }
            return listOfNotNull(
                aiStop(on, view, now),
                // Life already read something of it: the permission was there and went. Its own step says first that it is back.
                AccessGone.takeIf { view.macStep(FULL_DISK_ACCESS)?.status != MacStep.Status.Done && on.any { it.holds != null && it.needsFullDiskAccess } },
                BackupStopped.takeIf { isBackupStopped(view) },
            ) + signedOut + pendant + listOfNotNull(UnheardVoices.takeIf { facts.hasUnheardVoicesForADay }) + steps.map(::StepStopped)
        }

        /** Of the cards asking for a fix, those none of `alerts` already says, so Settings shows each problem once and misses
         * none (the iPhone's `SettingsAlert.unsaid`). */
        fun unsaid(fixes: List<String>, alerts: List<SettingsAlert>): List<String> {
            val said = alerts.map { it.id }
            return fixes.filter { ref ->
                val id = when {
                    ref == "fix:broken/ai" -> MEMORY_AI
                    ref == "fix:broken/access" -> AccessGone.id
                    ref == "fix:broken/backup" -> BackupStopped.id
                    ref.startsWith("fix:signed-out/") -> "network:${ref.removePrefix("fix:signed-out/")}"
                    else -> "step:${ref.removePrefix("fix:broken/")}"
                }
                id !in said
            }
        }

        /** Used up is read from its own account; the rest from what it still lacks, once it has worked before. */
        private fun aiStop(on: List<Integration>, view: SettingsView, now: Long): SettingsAlert? {
            val memory = view.aiOverview?.memory
            val until = memory?.usage?.takeIf { it.usedPercent >= 100 }?.resetsAt
                ?.toEpochMilli()
            if (until != null && until > now) return MemoryAiUsedUp(memory.provider, until)
            val ai = on.firstOrNull { it.id == "ai" }?.takeIf { it.isKnownStopped } ?: return null
            val step = view.macStep("ai")?.status
            // Opened at the computer, its step no longer says whether it had worked: what Life holds does.
            val hasWorked = ai.state == Integration.State.Broken || step == MacStep.Status.Broken || step == MacStep.Status.Waiting && on.any { it.holds != null }
            return if (!hasWorked) null else if (ai.isMissing("sign_in")) MemoryAiSignedOut(memory?.provider ?: ai.name) else MemoryAiStopped(ai.why)
        }

        /** Opening the step on the computer settles nothing: `Waiting` is still what it was. Off by his choice is `Done`. */
        private fun isBackupStopped(view: SettingsView) = when (view.setupStep("backup")?.state) {
            ListedSetupStep.State.Broken -> true
            ListedSetupStep.State.Waiting -> view.setting("backup")?.value?.isOn == true
            else -> false
        }
    }
}

/** A setting he already has, turned off after his yes: all of it, or `source` alone out of its list. */
data class WayOut(
    val key: String, val source: String?, val button: String, val question: String, val message: String, val action: String,
    /** What its toast says. */
    val said: String,
) {
    fun put(setting: Setting, held: JsonElement, isOn: Boolean): JsonElement =
        if (source == null) JsonPrimitive(isOn) else setting.withOption(held, source, isOn)
}

/** Setup as the first screen's card shows it, from Life's one list (`SettingsView.setupSteps`). */
data class SetupProgress(val done: Int, val left: List<ListedSetupStep>) {
    val total get() = done + left.size
    /** The one he already opened on the computer first. */
    val next: ListedSetupStep? get() = left.firstOrNull { it.state == ListedSetupStep.State.Waiting } ?: left.firstOrNull()

    val words get() = if (left.size == 1) "1 step left" else "${left.size} steps left"

    /** Setup checklist count, distinct from this phone's own setup row. */
    val checklistWords get() = "$words on this list"

    /** "Next: your memory survives." */
    val nextWords: String?
        get() = next?.let {
            when {
                it.state == ListedSetupStep.State.Waiting -> "Life’s window is open on your computer."
                // A first try that failed says why.
                it.reason != null -> "${it.label}: ${it.reason}"
                else -> "Next: ${if (it.gain.startsWith("Life")) it.gain else it.gain.replaceFirstChar(Char::lowercase)}."
            }
        }

    companion object {
        /** Scoped phone-only setup count, distinct from the setup checklist. */
        fun phoneWords(left: Int): String = if (left == 1) "1 step left on this phone" else "$left steps left on this phone"

        /** Null until the computer has said its list. What is unknown, skipped or Life's own work counts nowhere, nor does a
         * step this app can't open; one that stopped is in `alerts`. `phone`: whether the steps only this phone can tell of are done. */
        fun of(view: SettingsView?, phone: Map<String, Boolean>, alerts: List<SettingsAlert>): SetupProgress? {
            val red = alerts.mapNotNull { it.setupStep }
            val asked = view?.setupSteps?.filter { it.id !in red && it.landing?.isBuilt == true } ?: return null
            fun isPhones(step: ListedSetupStep, isDone: Boolean) = step.state == ListedSetupStep.State.Unknown && phone[step.id] == isDone
            return SetupProgress(
                done = asked.count { it.state == ListedSetupStep.State.Done || isPhones(it, true) },
                left = asked.filter { it.state == ListedSetupStep.State.Needed || it.state == ListedSetupStep.State.Waiting || isPhones(it, false) },
            )
        }
    }
}

/** What the phone holds now, all Settings' first screen speaks from. */
data class SettingsFacts(
    val view: SettingsView?, val integrations: List<Integration>?,
    val isOutOfReach: Boolean = false, val isOffline: Boolean = false,
    val isUnknownPhone: Boolean = false,
    /** Why the computer won't let this phone in, when it did answer: `view` is then null. */
    val problem: String? = null,
    /** The last read of either list failed: what is held of it may be old. */
    val hasFailedRead: Boolean = false,
    /** Null: no pendant connected now said it. */
    val isPendantFull: Boolean? = null,
    /** True when "My conversations" is chosen and the oldest `isUnheard` ended over 24 hours ago. */
    val hasUnheardVoicesForADay: Boolean = false,
    val phone: Map<String, Boolean> = emptyMap(),
) {
    fun needs(reminders: SettingsReminders, now: Long): SettingsNeeds {
        val all = SettingsAlert.inOrder(this, now)
        // Out of reach, its steps can't be finished nor known.
        val setup = if (isOutOfReach) null else SetupProgress.of(view, phone, all)?.takeIf { it.left.isNotEmpty() }
        return SettingsNeeds(
            all, all.filter { !reminders.isAway(it.id, now) }, setup.takeIf { !reminders.isAway(SettingsReminders.SETUP, now) },
            isSettled = all.isEmpty() && setup == null,
        )
    }

    /** Whether what `id` (`SettingsAlert.id`, or setup's) is about was read to work, or to be off by his choice: a check that
     * failed solves nothing. */
    fun isSolved(id: String): Boolean = when {
        id == SettingsAlert.PendantFull.id -> isPendantFull == false
        id == SettingsAlert.Offline.id -> !isOffline
        // What the computer said before it went away may no longer be so.
        isOutOfReach || view == null -> false
        id == SettingsAlert.OutOfReach.id || id == SettingsAlert.NOT_LET_IN -> true
        id == SettingsAlert.MEMORY_AI -> isDone("ai") && view.aiOverview?.memory?.usage?.let { it.usedPercent < 100 } == true
        id == SettingsAlert.AccessGone.id -> isDone("full_disk_access")
        id == SettingsAlert.BackupStopped.id -> isDone("backup")
        id == SettingsAlert.UnheardVoices.id -> !hasUnheardVoicesForADay
        id == SettingsReminders.SETUP -> SetupProgress.of(view, phone, emptyList())?.left?.isEmpty() == true && view.unreadSteps?.isEmpty() == true
        id.startsWith("network:") -> integrations?.any { it.id == id && (it.state == Integration.State.Working || it.state == Integration.State.Off || it.isOff) } == true
        else -> isDone(id.removePrefix("step:"))
    }

    private fun isDone(step: String) = view?.setupStep(step)?.state in listOf(ListedSetupStep.State.Done, ListedSetupStep.State.Skipped)

    /** What Life can't tell now, by name, of what this phone doesn't answer itself. Null until both lists are read. A messaging
     * app he never used is no one's loss, nor is the voice server before speech is set up. */
    val unknowns: List<String>?
        get() {
            val unread = view?.unreadSteps ?: return null
            val hears = view.setupSteps.orEmpty().any { it.id in listOf("pendant", "transcription") && it.state == ListedSetupStep.State.Done }
            val down = integrations?.filter {
                val isUsed = it.holds != null ||
                    if (it.network != null) it.bridgeLinked == true else it.isHiddenInSetup != true && (it.group != "voice" || hears)
                isUsed && (it.state == Integration.State.Broken || it.state == Integration.State.Unknown)
            } ?: return null
            return (down.map { it.name } + unread.map { it.label }).distinct()
        }

    /** The first screen's title when it has no card, and what it is unsure of: "All good" only when everything was read since
     * the page came to the front (`isReading` until then) and nothing is unknown. */
    fun calm(needs: SettingsNeeds, isReading: Boolean): Pair<String, String?> {
        if (isReading) return "One moment" to null
        if (hasFailedRead) return "Unknown right now" to null
        if (!needs.isSettled) return "Nothing to do now" to null
        val unknowns = unknowns ?: return "Unknown right now" to null
        view?.unreadLine?.let { return "Unknown right now" to "$it." }
        if (unknowns.isEmpty()) return "All good" to null
        val named = if (unknowns.size > 3) unknowns.take(2) + "${unknowns.size - 2} more" else unknowns
        val list = if (named.size == 1) named[0] else "${named.dropLast(1).joinToString(", ")} and ${named.last()}"
        return "Unknown right now" to "Life can’t check $list."
    }

    companion object {
        /** From Life's two lists as they were last read, each with why its last read failed. */
        fun of(
            view: SettingsView?, failure: LifeError?, integrations: List<Integration>?, integrationsFailure: LifeError?,
            isOutOfReach: Boolean, isOffline: Boolean, isPendantFull: Boolean?, phone: Map<String, Boolean>,
            isUnknownPhone: Boolean = false,
            hasUnheardVoicesForADay: Boolean = false,
        ): SettingsFacts {
            // The computer doesn't know this phone right now: what it said before then is no longer its word.
            val isUnknownHere = isUnknownPhone || LifeError.UnknownPhone in listOf(failure, integrationsFailure)
            return SettingsFacts(
                view.takeUnless { isUnknownHere }, integrations.takeUnless { isUnknownHere },
                isOutOfReach = isOutOfReach || view == null && failure == LifeError.Unreachable, isOffline = isOffline,
                isUnknownPhone = isUnknownHere,
                problem = if (isUnknownHere) OutOfReachReason.UNKNOWN_PHONE_CONNECTION_LINE else failure?.reason.takeIf { view == null },
                hasFailedRead = failure != null || integrationsFailure != null, isPendantFull = isPendantFull,
                hasUnheardVoicesForADay = !isUnknownHere && hasUnheardVoicesForADay, phone = phone,
            )
        }
    }
}

/** Everything Settings' first screen says needs him, without what he put away. */
data class SettingsNeeds(
    /** Put away or not. */
    val all: List<SettingsAlert>,
    val alerts: List<SettingsAlert>,
    /** Null: nothing left, not read yet, or put away. */
    val setup: SetupProgress?,
    /** Nothing is still so, put away or not: only then "All good". */
    val isSettled: Boolean,
)
