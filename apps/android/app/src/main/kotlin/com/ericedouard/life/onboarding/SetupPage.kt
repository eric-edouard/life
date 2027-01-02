package com.ericedouard.life.onboarding

/** One page of the phone's setup, in the order of the day it draws (`SetupPage.swift`). */
enum class SetupPage(
    val id: String,
    val time: String,
    val isAtNight: Boolean,
    val label: String,
    val whenOn: String,
    val whenOff: String,
) {
    Awake("awake", "01:30", true, "Night work", "Life can work while your computer stays awake.", "Life pauses when your computer sleeps."),
    Backup("backup", "03:10", true, "Backup", "A locked copy of your memory is kept.", "There is no spare copy of your memory."),
    Past("past", "04:00", true, "Your past", "Life reads your past, night by night.", "Life only knows you from today on."),
    Answers("answers", "06:30", false, "Answers", "Life is ready to answer you.", "Life remembers, but can’t answer you."),
    Health("health", "07:15", false, "Sleep", "Life looks at how you slept.", "Life doesn’t see how you slept."),
    Notifications("notifications", "08:40", false, "Notifications", "Life tells you when it’s time to go.", "Nothing reaches you until you open Life."),
    Google("google", "09:45", false, "Mail and calendar", "Mail turns into plans.", "Life doesn’t see Gmail or Google Calendar."),
    Place("place", "10:20", false, "Places", "Life remembers where you’ve been.", "Life doesn’t know where you’ve been."),
    Pendant("pendant", "11:00", false, "Pendant", "Your pendant hears it, so you don’t take notes.", "Life doesn’t hear your day."),
    Voice("voice", "11:30", false, "Your voice", "Life knows your voice from the others.", "Life doesn’t know which voice is yours."),
    RecordingPrivacy("recording_privacy", "11:45", false, "Recording privacy", "Your recording privacy choice is saved.", "Everything your pendant hears is kept."),
    Logins("logins", "12:10", false, "Saved logins", "Your logins are kept on this phone.", "No logins saved on this phone yet."),
    Unlock("unlock", "12:30", false, "Unlock", "This phone unlocks your computer.", "This phone can’t unlock your computer yet."),
    Chats("chats", "13:00", false, "Chats", "Replies are drafted, waiting for your OK.", "Life doesn’t see your messages."),
    Plate("plate", "18:30", false, "Off your plate", "One thing less to think about.", "Tell Life what’s going on, whenever you like.");

    /** Whether the phone's own setup drives it; the computer's moments are read-only status at the end. */
    val isPhonePage: Boolean get() = this in phonePages

    companion object {
        val phonePages: List<SetupPage> get() = listOf(Health, Notifications, Place, Pendant, Voice, RecordingPrivacy, Logins, Unlock)

        fun of(id: String?): SetupPage? = id?.let { key -> entries.firstOrNull { it.id == key } }
    }
}
