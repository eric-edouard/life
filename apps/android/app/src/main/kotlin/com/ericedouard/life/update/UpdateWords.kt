package com.ericedouard.life.update

import com.ericedouard.life.connector.HostUpdate
import com.ericedouard.life.connector.HostUpdate.Phase
import com.ericedouard.life.connector.HostUpdate.Platform
import com.ericedouard.life.connector.HostUpdate.Progress
import com.ericedouard.life.update.HostUpdates.Next
import com.ericedouard.life.update.HostUpdates.Silence
import kotlin.math.ceil
import kotlin.math.roundToInt

/** What the Updates page says first: where the update is, then what it means for him (the iPhone's `UpdatesPage`). */
data class UpdateWords(val headline: String, val detail: String, val isProblem: Boolean = false)

/** `areChecksOn`: his switch, null when it isn't known. `offered`: this app's own later version. */
fun HostUpdates.words(hasNetwork: Boolean, areChecksOn: Boolean?, offered: String?): UpdateWords {
    val status = status
    return when {
        isLooking -> UpdateWords("Checking for updates…", "Asking your $device.")
        sending != null ->
            UpdateWords(if (sending!!.starts) "Starting the update…" else "Saving your choice…", "Waiting for your $device to confirm.")
        !hasNetwork -> UpdateWords("Your phone is offline", "Life looks again once it’s back online.")
        isUnderWay -> underWay()
        silentFor != null && (status == null || silence != Silence.Restarting) ->
            UpdateWords("Your $device isn’t answering", "Check that it’s on and online. Life keeps trying.")
        hasFailed && status != null -> failed(status)
        isRefused -> UpdateWords("Updates don’t show on this phone", "To follow them here, pair it again by scanning the code on your $device.")
        !hasAnswered -> UpdateWords("Checking which update you need…", notice ?: "Asking your $device.")
        status?.phase == Phase.Updated && next == Next.Phone -> UpdateWords("Your $device is updated", phoneWords(offered))
        next == Next.Phone || next == Next.PhoneFirst ->
            UpdateWords(if (isPhoneTooOld) "Update this phone to reconnect Life" else "Update Life on this phone", phoneWords(offered))
        next == Next.ComputerFirst -> UpdateWords(
            "First, update your $device", if (isAcceptedThere) THERE.format(device) else "Life restarts on your $device. Then you update this phone.",
        )
        next == Next.Computer || isAcceptedThere -> UpdateWords(
            when {
                isComputerTooOld -> "Update your $device to reconnect Life"
                isAcceptedThere || status?.offer != null -> "Life ${status?.target} is ready"
                else -> "Update Life on your $device"
            },
            when {
                isAcceptedThere -> THERE.format(device)
                canAccept -> "Life restarts for a moment. You can leave this page."
                else -> "Open Life on your $device to update it."
            },
        )
        isPuttingOff -> UpdateWords("Your choice is saved", "Life keeps the version it has.")
        isUnconfirmed -> UpdateWords("Couldn’t check for updates", "Your $device didn’t finish checking yet. Try again in a moment.")
        status?.phase == Phase.Updated -> UpdateWords("Life is updated", "Your $device runs Life $version.")
        areChecksOn == false -> UpdateWords("Checks for updates are off", "Turn them on below, or update Life on your $device.")
        isUpToDate -> UpdateWords("Life is up to date", "Your $device runs Life $version.")
        else -> UpdateWords("Updates on your $device", "Check for updates in Life on your $device.")
    }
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
    turnOfTwo ?: if (isPhonesTurn && !hasFailed) "On this phone" else "On your $device".takeIf { device !in headline }

/** The clicks at the computer, for an update only it can accept. */
fun clicksOn(platform: Platform): List<String> = when (platform) {
    Platform.Windows ->
        listOf("Click Life in the Windows system tray.", "Choose the update and approve it.", "Leave your PC on while Life restarts.")
    Platform.Mac -> listOf(
        "Click Life’s L in the menu bar.", "Choose Update available… or Check for Updates…", "Install the update, then choose Install and Relaunch.",
    )
}

/** The measure of the step under way, only when it is that step's and out of a known total. */
val HostUpdate.measure: Pair<Float, String>?
    get() {
        val progress = progress ?: return null
        val fraction = progress.fraction ?: return null
        return when (progress.unit) {
            Progress.Measure.Bytes -> if (phase == Phase.Downloading) fraction to "${(fraction * 100).roundToInt()}% downloaded" else null
            Progress.Measure.Steps -> if (phase == Phase.Checking) fraction to "${progress.completed} of ${progress.total} data updates done" else null
        }
    }

private const val THERE = "Install this one on your %s. You can follow it here."
private const val LEAVE = "You can leave this page. Life keeps updating on your %s."
private const val AWAY = "This phone loses contact with your %s for a moment."

/** An app with a new file is told so by its panel, right below. */
private fun HostUpdates.phoneWords(offered: String?) =
    if (offered != null) "Get Life $offered below, then open Life again."
    else "This version of Life is too old for your $device, and your $device doesn’t know of a newer one for this phone yet."

private fun HostUpdates.underWay(): UpdateWords {
    val phase = status?.phase
    val stage = status?.stage
    // A read missed while it downloads is only that: nothing restarts yet.
    val silence = silence.takeUnless { it == Silence.Restarting && phase == Phase.Downloading }
    if (silence != null) return when (silence) {
        Silence.Restarting -> UpdateWords("Restarting Life…", AWAY.format(device))
        Silence.Reconnecting -> UpdateWords("Waiting for Life to reconnect…", "Your $device is restarting Life.")
        Silence.Long -> UpdateWords("This is taking longer than usual", "The update may still be running on your $device.")
        Silence.Endless -> UpdateWords("Your $device isn’t answering", "The update may still be running. Check that your $device is on and online.")
    }
    return when (phase) {
        Phase.Downloading -> UpdateWords("Downloading Life…", LEAVE.format(device))
        Phase.Waiting -> when {
            waitsForClick -> UpdateWords("Finish on your $device", "Life is downloaded. Choose Install and Relaunch to continue.")
            stage == "preparing" -> UpdateWords("Preparing the update…", LEAVE.format(device))
            else -> UpdateWords("Waiting to restart…", "Life finishes its current work before it restarts.")
        }
        Phase.Installing -> UpdateWords("Installing Life…", "Your $device reconnects when Life restarts.")
        Phase.Checking -> when (stage) {
            "preparing" -> UpdateWords("Preparing the update…", "Checking that your $device has everything it needs.")
            "backingUp" -> UpdateWords("Backing up your data…", "Your data is copied first, in case the update fails.")
            "restarting" -> UpdateWords("Restarting Life…", AWAY.format(device))
            "migrating" -> UpdateWords("Updating your data…", "Your data is backed up. This step can take longer.")
            else -> UpdateWords("Checking the update…", "Life has restarted and checks that it works.")
        }
        else -> UpdateWords("Updating Life…", notice ?: LEAVE.format(device))
    }
}

private fun HostUpdates.failed(status: HostUpdate): UpdateWords {
    val headline = when {
        status.phase == Phase.RolledBack -> "Life is back on the previous version"
        status.phase == Phase.Manual -> "The update stopped"
        status.reason == "diskSpace" -> "Not enough space on your $device"
        status.reason == "download" -> "The download stopped"
        else -> "The update couldn’t finish"
    }
    val canRetry = status.answer(HostUpdate.Action.Retry) != null
    val space = status.requiredBytes?.takeIf { status.reason == "diskSpace" }?.let { ceil(it / 1e9).toLong().coerceAtLeast(1) }
    // Good news about his data is no alarm: the headline already says what went wrong.
    val isSafe = status.reason == null && status.dataState in setOf("restored", "untouched", "verified", "backupVerified")
    return UpdateWords(
        headline,
        when {
            space != null -> "Your $device needs $space GB more space. Free up some space, then try again."
            status.reason == "permission" && status.platform == Platform.Windows -> "Open Life from the Windows system tray and approve the update."
            status.reason == "permission" -> "Open Life from the menu bar on your computer and approve the update."
            status.dataState in setOf("restored", "untouched", "verified") ->
                "Your data is safe. Your $device runs Life ${status.current}. " + if (canRetry) "You can try again." else "You can try again on your $device."
            status.dataState == "backupVerified" -> "Your data is backed up."
            else -> "Open Life on your $device to check what happened and continue."
        },
        isProblem = !isSafe,
    )
}
