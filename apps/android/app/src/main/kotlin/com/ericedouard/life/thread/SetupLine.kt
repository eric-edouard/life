package com.ericedouard.life.thread

import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.answers.RequestForOwner
import com.ericedouard.life.answers.isBrokenSetup
import com.ericedouard.life.answers.phoneSignInNetwork
import com.ericedouard.life.answers.signInNetwork
import com.ericedouard.life.settings.PhonePage
import com.ericedouard.life.settings.SettingsMap
import com.ericedouard.life.settings.SettingsPath

/** Where a broken setup's fix is (the iPhone's `SetupFix`). */
sealed interface SetupFix {
    data class Page(val path: SettingsPath) : SetupFix
    data object Backup : SetupFix
    /** Its card, which says what no page here does: the PIN to confirm, or to open Life on his computer. */
    data object Card : SetupFix

    /** Its card is not where it is fixed: one opened before it was read goes on to the fix. */
    val leavesCard: Boolean get() = this != Card

    companion object {
        /** Null for a request that is not broken setup. */
        fun of(request: RequestForOwner): SetupFix? {
            if (!request.isBrokenSetup) return null
            val source = request.signInNetwork
            if (source != null) {
                return if (request.phoneSignInNetwork == null) Card
                else Page(SettingsPath.ReconnectNetwork(source, NetworkName.of(source)))
            }
            return when {
                request.ref == "fix:broken/ai" -> Page(SettingsPath.Ai(com.ericedouard.life.settings.AiPage.Memory))
                request.ref == "fix:broken/backup" -> Backup
                request.ref == "fix:broken/report" -> Page(SettingsPath.Value(SettingsMap.NIGHTLY_REPORT))
                request.ref == "fix:broken/computer_screen" -> Page(SettingsPath.RememberedScreen)
                request.ref == "fix:broken/voice" || request.ref == "fix:broken/watcher" -> Card
                request.ref.startsWith("fix:broken/card/") -> Card
                request.ref.startsWith("fix:phone-push/") -> Page(SettingsPath.Phone(PhonePage.Permissions))
                else -> Page(SettingsPath.ComputerSetup)
            }
        }
    }
}

/** The one line at the top of the chat while something Life needs is broken (the iPhone's `SetupLine`). */
sealed interface SetupLine {
    data class Problem(val request: RequestForOwner) : SetupLine
    /** Several are one line, and open Settings. */
    data class Several(val count: Int) : SetupLine
    /** The last one works again: said for a moment. */
    data class Fixed(val words: String) : SetupLine

    val title: String
        get() = when (this) {
            is Problem -> request.title
            is Several -> "$count things need you"
            is Fixed -> words
        }

    /** What it says once nothing is broken any more; null for a line already saying it. */
    val afterFix: SetupLine?
        get() = when (this) {
            is Problem -> Fixed(request.signInNetwork?.let { "${NetworkName.of(it)} is back" } ?: "Working again")
            is Several -> Fixed("Everything works again")
            is Fixed -> null
        }

    /** `afterFix`, but null when one of `refs` ended because he switched it off (`turnedOff`): the line just leaves. */
    fun afterFix(of: Set<String>, turnedOff: Set<String>): SetupLine? =
        if (of.intersect(turnedOff).isEmpty()) afterFix else null

    companion object {
        /** Every broken setup of the read, put off or not: only its fix takes it away. */
        fun of(page: ThreadPage?): SetupLine? {
            val broken = page?.brokenSetup.orEmpty()
            val first = broken.firstOrNull() ?: return null
            return if (broken.size == 1) Problem(first) else Several(broken.size)
        }

        /** The refs of everything the line speaks of. */
        fun refs(page: ThreadPage?): Set<String> = page?.brokenSetup.orEmpty().map { it.ref }.toSet()
    }
}
