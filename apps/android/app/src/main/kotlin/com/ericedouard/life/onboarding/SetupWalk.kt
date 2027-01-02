package com.ericedouard.life.onboarding

import com.ericedouard.life.settings.Integration
import com.ericedouard.life.settings.ListedSetupStep
import com.ericedouard.life.settings.phone.MyConversationsNeeds

/**
 * Which pages the phone's setup shows, from what is true on the computer and on this phone now (`SetupWalk.swift`).
 * Pure: remembers nothing and guesses nothing. A fact that couldn't be read never asks a person to do a thing again.
 */
data class SetupWalk(
    val list: StepList,
    val integrations: List<Integration>? = null,
    val phone: Map<String, Boolean> = emptyMap(),
    val hasPendantHere: Boolean = false,
    val hasPendantElsewhere: Boolean = false,
    val hasNoPendant: Boolean = false,
    val myConversationsNeeds: MyConversationsNeeds? = null,
    val hasCustomRecordingPrivacy: Boolean = false,
    val hasAnsweredRecordingPrivacy: Boolean = false,
) {
    /** The computer's list as this phone last read it. Not read yet is never taken for an older computer. */
    sealed interface StepList {
        data object Unread : StepList
        data object Older : StepList
        data class Steps(val items: List<ListedSetupStep>) : StepList
    }

    enum class Standing {
        /** To do. */
        Open,
        /** It works: the finale lights it. */
        Lit,
        /** Turned off, or said not to be needed. */
        Skipped,
        /** Doesn't exist here, or can't be told. */
        Absent,
    }

    fun standing(page: SetupPage): Standing = when (page) {
        SetupPage.Awake -> of("power")
        SetupPage.Backup -> of("backup")
        SetupPage.Past -> pastStanding()
        SetupPage.Answers -> of("agents")
        SetupPage.Google -> of("google")
        SetupPage.Voice -> voiceStanding()
        SetupPage.RecordingPrivacy -> recordingPrivacyStanding()
        SetupPage.Logins -> onPhone("logins")
        SetupPage.Unlock -> onPhone("unlock")
        SetupPage.Chats -> chatsStanding()
        SetupPage.Health -> onPhone("health")
        SetupPage.Notifications -> onPhone("notifications")
        SetupPage.Place -> onPhone("location")
        SetupPage.Plate -> onPhone("interview")
        SetupPage.Pendant -> when {
            hasPendantHere || hasPendantElsewhere -> Standing.Lit
            hasNoPendant -> Standing.Absent
            step("pendant")?.state == ListedSetupStep.State.Skipped -> Standing.Skipped
            else -> Standing.Open
        }
    }

    /** `page` came on since `was`: worth a small celebration. */
    fun lights(page: SetupPage, since: SetupWalk): Boolean =
        since.standing(page) == Standing.Open && standing(page) == Standing.Lit

    /** The next page still to do after `page` (wrapping around), skipping `later`. Null: only the day finale is left. */
    fun next(after: SetupPage?, later: Set<SetupPage>): SetupPage? {
        val all = SetupPage.phonePages
        val from = after?.let { all.indexOf(it) + 1 } ?: 0
        val ordered = all.subList(from, all.size) + all.subList(0, from)
        return ordered.firstOrNull { it != after && it !in later && standing(it) == Standing.Open }
    }

    /** Where an interrupted walk comes back: its saved phone page if still to do, else the next one. */
    fun resume(saved: SetupPage, later: Set<SetupPage>): SetupPage? =
        if (saved.isPhonePage && saved !in later && standing(saved) == Standing.Open) saved else next(saved, later)

    /** The sources the computer may read now and doesn't: what the past page offers, ticked. */
    val offeredSources: List<Integration>
        get() = sources.filter { it.state == Integration.State.Off && !it.needsFullDiskAccess && !it.isFullDiskAccessUnread }

    /** The first pass at the computer turns no source on. */
    val isReadingNothing: Boolean
        get() = sources.all { it.state == Integration.State.Off }

    /** Whether the computer's own step `id` is still to do. */
    fun isToDo(id: String): Boolean = step(id)?.state?.isToDo == true

    /** The messaging apps the chats page shows, those begun at the computer first. */
    val chatApps: List<Integration>
        get() {
            val shown = messaging.filter { it.setup != null }
            return shown.filter { it.isSetupBegun } + shown.filter { !it.isSetupBegun }
        }

    /** The pages the top progress track shows: phone pages that exist here. */
    val phoneDayPages: List<SetupPage>
        get() = SetupPage.phonePages.filter { standing(it) != Standing.Absent }

    /** The pages the day at the end shows: phone pages plus the computer's moments, read-only, when known. */
    val dayPages: List<SetupPage>
        get() = SetupPage.entries.filter { standing(it) != Standing.Absent }

    private val steps: List<ListedSetupStep>
        get() = (list as? StepList.Steps)?.items.orEmpty()

    private fun step(id: String): ListedSetupStep? = steps.firstOrNull { it.id == id }

    private fun of(vararg ids: String): Standing {
        val states = ids.mapNotNull { step(it)?.state }
        if (states.any { it.isToDo }) return Standing.Open
        if (ListedSetupStep.State.Done in states || ListedSetupStep.State.Working in states) return Standing.Lit
        return if (ListedSetupStep.State.Skipped in states) Standing.Skipped else Standing.Absent
    }

    private fun onPhone(id: String): Standing = when (phone[id]) {
        true -> Standing.Lit
        false -> if (step(id)?.state == ListedSetupStep.State.Skipped) Standing.Skipped else Standing.Open
        null -> Standing.Absent
    }

    private val sources: List<Integration>
        get() = integrations.orEmpty().filter { it.id.startsWith("source:") && it.isHiddenInSetup != true }

    /** A day picked is not enough: something must be read. */
    private fun pastStanding(): Standing {
        val picked = of("how_far_back")
        if (picked != Standing.Lit || offeredSources.isEmpty() || !isReadingNothing) return picked
        return Standing.Open
    }

    /** Speech that becomes words is not yet a voice Life knows. Only offered once a pendant is paired. */
    private fun voiceStanding(): Standing {
        if (!hasPendantHere || hasNoPendant) return Standing.Absent
        val both = of("transcription", "owner_voice")
        return if (both == Standing.Lit) of("owner_voice") else both
    }

    /** Right after the owner's voice is taught, only when it was, `myConversationsNeeds` is `nothing`, and no choice differs from the defaults. */
    private fun recordingPrivacyStanding(): Standing {
        if (!hasPendantHere || hasNoPendant) return Standing.Absent
        if (voiceStanding() != Standing.Lit) return Standing.Absent
        if (hasCustomRecordingPrivacy || hasAnsweredRecordingPrivacy) return Standing.Lit
        return if (myConversationsNeeds == MyConversationsNeeds.Nothing) Standing.Open else Standing.Absent
    }

    private val messaging: List<Integration>
        get() = integrations.orEmpty().filter { it.group == "messaging" }

    private fun chatsStanding(): Standing {
        val apps = messaging.mapNotNull { it.setup }
        if (messaging.any { it.isSetupBegun }) return Standing.Open
        if (Integration.Setup.Connected in apps) return Standing.Lit
        if (step("messaging")?.state == ListedSetupStep.State.Skipped) return Standing.Skipped
        if (Integration.Setup.Offered in apps) return Standing.Open
        return if (Integration.Setup.Off in apps) Standing.Skipped else Standing.Absent
    }
}

val ListedSetupStep.State.isToDo: Boolean
    get() = this == ListedSetupStep.State.Needed ||
        this == ListedSetupStep.State.Waiting ||
        this == ListedSetupStep.State.Broken

/** Begun at the computer, or lost since: its setup is finished before another is offered. */
val Integration.isSetupBegun: Boolean
    get() = setup == Integration.Setup.Finish ||
        setup == Integration.Setup.SignInAgain ||
        setup == Integration.Setup.NeedsKeys
