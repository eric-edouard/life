package com.ericedouard.life.update

import com.ericedouard.life.update.HostUpdate.Phase
import com.ericedouard.life.update.HostUpdate.Platform
import com.ericedouard.life.update.HostUpdate.Progress
import com.ericedouard.life.update.HostUpdates.Next
import java.text.DateFormat
import java.util.Calendar
import java.util.Date
import kotlin.math.ceil
import kotlin.math.roundToInt

/** What the Updates page says first: where the update is, then what it means for him (mirrors iPhone's `UpdatesPage`). */
data class UpdateWords(val headline: String, val detail: String, val isProblem: Boolean = false)

/** The failure actually rendered on `UpdatesPage` right now; null while checking, sending, offline, or updating. */
fun HostUpdates.renderedFailure(hasNetwork: Boolean): HostUpdates.ActiveFailure? {
    if (isLooking || (!hasAnswered && hasNetwork && !isUnderWay && silentFor == null)) return null
    if (sending != null || !hasNetwork || isUnderWay) return null
    val failure = activeFailure ?: return null
    return if (failure.isLive) failure.takeIf { hasFailed && status != null } else failure
}

/** Visibility-gated failure key for `UpdatesPage` acknowledgement: non-null ONLY when resumed, in front, and rendering failure copy. */
fun HostUpdates.displayedFailureKey(
    hasNetwork: Boolean,
    isResumed: Boolean,
    isInFront: Boolean,
): String? = if (isResumed && isInFront) renderedFailure(hasNetwork)?.key else null

/** `areChecksOn`: his switch, null when it isn't known. `offered`: this app's own later version. */
fun HostUpdates.words(
    hasNetwork: Boolean,
    areChecksOn: Boolean?,
    offered: String?,
    nowMillis: Long = System.currentTimeMillis(),
): UpdateWords {
    val status = status
    return when {
        isLooking || (!hasAnswered && hasNetwork && !isUnderWay && silentFor == null) ->
            UpdateWords("Checking for updates", "This takes a few seconds.")
        sending != null ->
            UpdateWords("Updating your computer", "Waiting for your computer to confirm.")
        !hasNetwork -> UpdateWords("Your phone is offline", "Life checks again once it’s back online.")
        isUnderWay -> underWay(nowMillis)
        silentFor != null && status == null ->
            UpdateWords("Your computer isn’t answering", "Check that it’s on and online. Life keeps trying.")
        hasFailed && status != null -> failed(status)
        isRefused -> UpdateWords("Updates don’t show on this phone", "To follow them here, pair it again by scanning the code on your computer.")
        status?.phase == Phase.Updated && next == Next.Phone -> UpdateWords("Your computer is done", phoneWords(offered))
        next == Next.Phone || next == Next.PhoneFirst ->
            UpdateWords(if (next == Next.PhoneFirst) "Updates for both devices" else "Update Life on this phone", phoneWords(offered))
        next == Next.ComputerFirst -> UpdateWords(
            status?.target?.let { "Life $it is ready" } ?: "Update your computer first",
            if (isAcceptedThere) "This one has to be installed there." else "First your computer, then this phone.",
        )
        next == Next.Computer || isAcceptedThere -> UpdateWords(
            when {
                isComputerTooOld -> "Update your computer to reconnect Life"
                isAcceptedThere && status?.target != null -> "Life ${status.target} is ready at your computer"
                status?.target != null -> "Life ${status.target} is ready"
                else -> "Update Life on your computer"
            },
            when {
                isAcceptedThere -> "This one has to be installed there."
                canAccept && status?.isDownloaded == true -> "Already downloaded. Life restarts on your computer to install it."
                canAccept -> "Your computer downloads it, then Life restarts there."
                else -> "Open Life on your computer to update it."
            },
        )
        isPuttingOff -> UpdateWords("Your choice is saved", "Life keeps the version it has.")
        isUnconfirmed -> UpdateWords("Couldn’t check for updates", "Your computer didn’t finish checking yet. Try again in a moment.")
        status?.phase == Phase.Updated -> UpdateWords(
            "Life is updated",
            if (status.dataState == "verified") "Your computer has Life $version, and your data was checked."
            else "Your computer has Life $version.",
        )
        areChecksOn == false -> UpdateWords("Checks for updates are off", "Turn them on below, or update Life on your computer.")
        isUpToDate -> {
            val base = version?.let { "Your computer has Life $it." } ?: "Your computer is up to date."
            val checked = lastCheckedCopy(status?.lastCheckedAt, nowMillis)
            UpdateWords("Life is up to date", if (checked != null) "$base $checked" else base)
        }
        else -> UpdateWords("Checking for updates", "This takes a few seconds.")
    }
}

internal fun lastCheckedCopy(checkedAtMillis: Long?, nowMillis: Long = System.currentTimeMillis()): String? {
    if (checkedAtMillis == null || checkedAtMillis <= 0L) return null
    val checked = Calendar.getInstance().apply { timeInMillis = checkedAtMillis }
    val today = Calendar.getInstance().apply { timeInMillis = nowMillis }
    val time = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(checkedAtMillis))
    val isToday = checked.get(Calendar.YEAR) == today.get(Calendar.YEAR) &&
        checked.get(Calendar.DAY_OF_YEAR) == today.get(Calendar.DAY_OF_YEAR)
    if (isToday) return "Checked today at $time."
    val day = DateFormat.getDateInstance(DateFormat.SHORT).format(Date(checkedAtMillis))
    return "Checked $day at $time."
}

/** The state in two or three words, for the row that opens the page; null when it isn't known. */
val HostUpdates.summary: String?
    get() = when {
        isUnderWay -> "Updating…"
        hasFailed -> "Needs attention"
        next != Next.Nothing -> "Update available"
        isUpToDate -> "Up to date"
        else -> null
    }

/** The two are updated one after the other: which of them he is at. */
val HostUpdates.turnOfTwo: String?
    get() = when {
        isUnderWay || hasFailed -> null
        status?.phase == Phase.Updated && next == Next.Phone -> "Step 2 of 2"
        next == Next.ComputerFirst || next == Next.PhoneFirst -> "Step 1 of 2"
        else -> null
    }

/** Under the headline of its row in Settings: whose update it is. */
fun HostUpdates.rowDetail(headline: String): String? =
    turnOfTwo ?: if (isPhonesTurn && !hasFailed) "On this phone" else "On your computer".takeIf { "computer" !in headline.lowercase() }

/** The clicks at the computer, for an update only it can accept. */
fun clicksOn(platform: Platform): List<String> = when (platform) {
    Platform.Windows ->
        listOf("Click Life’s L by the clock.", "Choose the update.", "Leave your computer on while Life restarts.")
    Platform.Mac -> listOf(
        "Click Life’s L in the menu bar.", "Choose Update available…", "Choose Install and Relaunch.",
    )
}

/** Honest byte progress ONLY while downloading bytes (never raw step counters). */
val HostUpdate.measure: Pair<Float, String>?
    get() {
        val progress = progress ?: return null
        val fraction = progress.fraction ?: return null
        return if (phase == Phase.Downloading && progress.unit == Progress.Measure.Bytes) {
            fraction to "${(fraction * 100).roundToInt()}% downloaded"
        } else {
            null
        }
    }

/** Strips raw Markdown headings, list bullets, bold markers, and backticks into calm plain lines. */
internal fun cleanNoteLines(raw: String): List<String> =
    raw.take(2000).lineSequence().map { line ->
        var s = line.trim().trimStart('#').trim()
        if (s.startsWith("- ") || s.startsWith("* ") || s.startsWith("• ")) {
            s = s.drop(2).trim()
        }
        s.replace("**", "").replace("__", "").replace("`", "")
    }.filter { it.isNotEmpty() }.toList()

private fun HostUpdates.phoneWords(offered: String?) =
    if (offered != null) "Get Life $offered below, then open Life again."
    else "This version of Life is too old for your computer, and your computer doesn’t know of a newer one for this phone yet."

private fun HostUpdates.underWay(nowMillis: Long): UpdateWords {
    val phase = status?.phase
    val stage = status?.stage
    val reason = status?.reason
    if (isSilentTenMinutes) {
        return UpdateWords("Your computer hasn’t come back", "The update may still be running.", isProblem = true)
    }
    if (isSilentThreeMinutes) {
        return UpdateWords("Still updating", "This is taking longer than usual. Leave your computer on.")
    }
    if (silentFor != null) {
        return UpdateWords("Updating your computer", "Life is restarting there. This phone reconnects by itself.")
    }
    if (phase == Phase.Waiting && (reason == "ownerStep" || reason == "recoveryKey")) {
        val line = if (reason == "ownerStep") "Your computer has a step waiting for you."
        else "Save your recovery key on your computer first."
        return UpdateWords("Your computer needs you", line, isProblem = true)
    }
    if (phase == Phase.Waiting && waitsForClick) {
        return UpdateWords("One click left on your computer", "Choose Install and Relaunch there.")
    }
    if (phase == Phase.Waiting) {
        val waitedMs = waitingSinceMillis?.let { nowMillis - it } ?: 0L
        val activity = when (reason) {
            "nightly" -> "updating your memory"
            "import" -> "bringing in your older messages"
            "voice" -> "finishing with a recording"
            else -> "finishing its current work"
        }
        if (waitedMs >= 300_000L) {
            return UpdateWords(
                "Still waiting for Life",
                "It is $activity. The update has waited ${waitedMs / 60_000L} minutes and goes in right after.",
            )
        }
        // It waits twice: before the download (`preparing`) and before the restart.
        val line = when {
            stage != "preparing" -> "Downloaded. Life is $activity first, then it restarts by itself."
            reason == null -> "Getting ready."
            else -> "Life is $activity first, then the update starts."
        }
        return UpdateWords("Updating your computer", line)
    }
    return when (phase) {
        Phase.Downloading -> UpdateWords("Updating your computer", "You can leave this page. Life keeps going.")
        Phase.Installing -> UpdateWords("Updating your computer", "Life is restarting there. This phone reconnects by itself.")
        Phase.Checking -> when (stage) {
            "preparing" -> UpdateWords("Updating your computer", "Getting ready.")
            "backingUp" -> UpdateWords("Updating your computer", "Copying your data first, to be safe.")
            "restarting" -> UpdateWords("Updating your computer", "Life is restarting there. This phone reconnects by itself.")
            "migrating" -> UpdateWords("Updating your computer", "Updating your data. Keep your computer on.")
            else -> UpdateWords("Updating your computer", "Making sure everything works.")
        }
        else -> UpdateWords("Updating your computer", notice ?: "You can leave this page. Life keeps going.")
    }
}

private fun hasSafeDataProof(dataState: String?): Boolean =
    dataState in setOf("restored", "untouched", "verified")

/** Shared calm failure headline and subtitle used across `UpdatesPage`, `HostUpdateThreadRow`, and failure toasts. */
fun failureWords(failure: HostUpdates.ActiveFailure): UpdateWords = failureWords(
    phase = failure.phase,
    platform = failure.platform,
    current = failure.current,
    reason = failure.reason,
    requiredBytes = failure.requiredBytes,
    dataState = failure.dataState,
)

private fun HostUpdates.failed(status: HostUpdate): UpdateWords = failureWords(
    phase = status.phase,
    platform = status.platform,
    current = status.current,
    reason = status.reason,
    requiredBytes = status.requiredBytes,
    dataState = status.dataState,
)

/** What went wrong and what to do, when nothing was changed yet. */
private fun untouchedCause(reason: String?): String? = when (reason) {
    "still_running", "job_stuck" -> "Part of Life wouldn’t stop on your computer. Try again, or restart your computer first."
    "watcher" -> "Your computer couldn’t set up a way back first. Try again."
    "check_failed" -> "Your computer couldn’t confirm its copy of Life. Try again, or update there."
    "signature" -> "It didn’t match what Life published. Try again to download it afresh."
    "unpack" -> "Try again to download it afresh."
    else -> null
}

private fun failureWords(
    phase: Phase,
    platform: Platform,
    current: String,
    reason: String?,
    requiredBytes: Long?,
    dataState: String?,
): UpdateWords {
    val untouched = dataState == "untouched"
    val safe = hasSafeDataProof(dataState)
    val isDiskSpace = reason == "disk_space" || reason == "diskSpace"
    val space = requiredBytes?.takeIf { isDiskSpace }?.let { ceil(it / 1e9).toLong().coerceAtLeast(1) }

    if (!safe && !isDiskSpace && reason != "download" && reason != "permission") {
        return UpdateWords(
            "Open Life on your computer",
            "The update stopped partway. Life needs you there to finish it.",
            isProblem = !(safe || dataState == "backupVerified"),
        )
    }
    val headline = when {
        phase == Phase.RolledBack -> "The update didn’t work"
        phase == Phase.Manual || reason == "permission" -> "Open Life on your computer"
        isDiskSpace -> if (space != null) "Your computer needs $space GB more space" else "Not enough space on your computer"
        reason == "download" -> "The download stopped"
        reason == "restartTimeout" -> "The update didn’t restart in time"
        reason == "signature" -> "The download wasn’t safe to install"
        reason == "unpack" -> "The download was damaged"
        reason in setOf("still_running", "job_stuck", "watcher", "check_failed") -> "The update couldn’t start"
        else -> "The update stopped"
    }
    val detail = when {
        isDiskSpace -> if (untouched) "Free some there, then try again. Nothing changed." else "Free some there, then open Life on your computer."
        reason == "download" -> if (untouched) "Your computer lost its connection. Nothing changed, and it still has Life $current." else "Your computer lost its connection. Open Life on your computer to check what happened."
        reason == "permission" && platform == Platform.Windows -> "Open Life from the Windows system tray and approve the update."
        reason == "permission" -> "Open Life from the menu bar on your computer and approve the update."
        phase == Phase.RolledBack && safe -> "Life put version $current back. Your data is safe."
        reason == "restartTimeout" -> if (untouched) "Nothing changed, and your computer still has Life $current." else "Open Life on your computer to finish updating."
        reason == "busy_timeout" -> if (untouched) "Your computer stayed busy too long. Nothing changed, and it still has Life $current." else "Your computer stayed busy too long. Open Life on your computer."
        untouched && untouchedCause(reason) != null -> "${untouchedCause(reason)} Nothing changed, and it still has Life $current."
        safe -> "It stopped before changing anything. Your computer still has Life $current."
        else -> "The update stopped partway. Life needs you there to finish it."
    }
    return UpdateWords(headline, detail, isProblem = !(safe || dataState == "backupVerified"))
}
