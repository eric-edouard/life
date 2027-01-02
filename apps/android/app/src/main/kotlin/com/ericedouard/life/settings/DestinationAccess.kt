package com.ericedouard.life.settings

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** Whether Life reaches where it puts his to-dos or appointments, as the computer just checked it: on a read of that one
 * setting alone (the iPhone's `DestinationAccess`). */
@Serializable data class DestinationAccess(
    val state: State = State.Unknown,
    /** The computer's step that repairs it (`MacStep.id`). */
    val openStep: String? = null,
) {
    @Serializable enum class State {
        @SerialName("off") Off,
        @SerialName("unsupported") Unsupported,
        @SerialName("unknown") Unknown,
        @SerialName("no_list") NoList,
        @SerialName("readable") Readable,
        @SerialName("google_sign_in") GoogleSignIn,
        @SerialName("google_scope") GoogleScope,
        @SerialName("full_disk_access") FullDiskAccess,
        @SerialName("reminders_missing") RemindersMissing,
        @SerialName("reminders_denied") RemindersDenied,
        @SerialName("reminders_restricted") RemindersRestricted,
        @SerialName("calendar_read_only") CalendarReadOnly,
        @SerialName("calendar_editor") CalendarEditor,
    }
}

/** What a `DestinationAccess` says on its setting's page, and the one thing that repairs it. Each detail is short enough
 * for one line, so an answer landing moves nothing under it (the iPhone's `DestinationAccessLine`). */
internal data class DestinationAccessLine(
    val title: String,
    val detail: String,
    val isFlagged: Boolean = false,
    /** The computer saw that Life may add there; reading it never proves that. */
    val isWritable: Boolean = false,
    val fix: Fix? = null,
) {
    sealed interface Fix {
        /** Google's sign-in, for this address alone. */
        data class SignIn(val address: String) : Fix
        /** A step at the computer, by `MacStep.id`. */
        data class AtComputer(val step: String) : Fix
    }

    companion object {
        private const val APPOINTMENTS = "appointmentsCalendar"
        val keys = setOf("todoList", APPOINTMENTS)

        /** What stands above the control. Life's caption for a chosen destination also carries the access of the read of
         * every setting, which checks none: what the choice does stands instead, unless the page says it below (`hasAbout`),
         * with the zone its alarms ring in once the computer holds the choice. */
        fun lead(setting: Setting, shown: JsonElement?, hasAbout: Boolean): String? = when {
            setting.key !in keys || setting.value !is JsonObject && shown !is JsonObject -> setting.caption
            else -> listOfNotNull(
                setting.about?.effect.takeUnless { hasAbout },
                setting.reminderZone?.takeIf { shown == setting.value }?.let { "Timed alarms ring in ${it.replace('_', ' ')} time." },
            ).joinToString(" ").ifEmpty { null }
        }

        /** Null when nothing is chosen. `access` is null while the computer is still asked. */
        fun of(key: String, value: JsonElement, access: DestinationAccess?): DestinationAccessLine? {
            if (value !is JsonObject) return null
            if (access == null) return DestinationAccessLine("Access", "Checking")
            val isCalendar = key == APPOINTMENTS
            return when (access.state) {
                DestinationAccess.State.Off -> null
                DestinationAccess.State.Unknown -> DestinationAccessLine("Access unknown", "Life couldn’t check it")
                DestinationAccess.State.Readable -> DestinationAccessLine("Life can read it", "Adding isn’t checked")
                DestinationAccess.State.CalendarEditor -> DestinationAccessLine("Life can add to it", "Your calendar allows it", isWritable = true)
                DestinationAccess.State.Unsupported -> DestinationAccessLine("Not available", "This computer can’t use it", isFlagged = true)
                DestinationAccess.State.NoList ->
                    if (isCalendar) DestinationAccessLine("Calendar not found", "Life can’t see it there", isFlagged = true)
                    else DestinationAccessLine("No list found", "Life has nowhere to add", isFlagged = true)
                DestinationAccess.State.CalendarReadOnly -> DestinationAccessLine("Life can’t add to it", "It can only read it", isFlagged = true)
                DestinationAccess.State.GoogleSignIn, DestinationAccess.State.GoogleScope -> {
                    val fix = value["account"]?.text?.ifEmpty { null }?.let(Fix::SignIn)
                    DestinationAccessLine(
                        when {
                            access.state == DestinationAccess.State.GoogleSignIn -> "Signed out of Google"
                            isCalendar -> "Calendar isn’t allowed"
                            else -> "Google Tasks isn’t allowed"
                        },
                        if (fix == null) "Life can’t use this account" else "Sign in to allow it", isFlagged = true, fix = fix,
                    )
                }
                DestinationAccess.State.FullDiskAccess, DestinationAccess.State.RemindersMissing, DestinationAccess.State.RemindersDenied -> {
                    val fix = access.openStep?.let(Fix::AtComputer)
                    DestinationAccessLine(
                        if (access.state == DestinationAccess.State.FullDiskAccess) "Full Disk Access is off" else "Reminders isn’t allowed",
                        if (fix == null) "Life can’t use it yet" else "Allow it on your computer", isFlagged = true, fix = fix,
                    )
                }
                DestinationAccess.State.RemindersRestricted -> DestinationAccessLine("Reminders is restricted", "Your computer blocks it", isFlagged = true)
            }
        }
    }
}
