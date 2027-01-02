package com.ericedouard.life.settings

import com.ericedouard.life.connector.AskedFrom

/** "Ask for any change" on a page: his words go to Life as an ordinary ask, with `screen` as what was on his screen. */
data class SettingsAsk(
    val screen: String, val examples: List<String>, val title: String = PROMPT, val prompt: String = PROMPT,
    /** What to say, and what comes of it; null when the prompt says enough. */
    val lead: String? = null,
    /** Typing also finds settings, by any of their names. */
    val findsSettings: Boolean = true,
    /** Whose sound his words are about. */
    val soundPlace: SoundPlace? = null,
) {
    val askedFrom: AskedFrom
        get() = AskedFrom(
            open = screen, tab = "settings", title = soundPlace?.let { "The sound of notifications: ${it.name}" },
            visible = soundPlace?.outsideRef?.let(::listOf),
        )

    companion object {
        const val PROMPT = "Ask for any change"

        val home = SettingsAsk(
            "settings", listOf("Leave me alone at dinner", "Never spend more than $10", "Only use my computer for transcription"),
        )

        /** An exception to when Life notifies him, in his words. */
        val exception = SettingsAsk(
            "settings/interruptions",
            listOf("Quiet at dinner", "Quiet until I’m back from my run, unless it’s about the wedding", "When I say goblin, no notifications about Robin until I say castle"),
            title = "Add exception", prompt = "When should Life act differently?", lead = "Say it in your own words.", findsSettings = false,
        )

        /** A sound to find or make; `place`: whose, when he asks from its own page. */
        fun sound(place: SoundPlace? = null) = SettingsAsk(
            "settings/sounds",
            if (place == null) listOf("Make my family’s messages sound like a marimba", "A cat meow for WhatsApp", "A soft bell for reminders")
            else listOf("A cat meow", "Two soft knocks on wood", "Like a drop of water, but lower"),
            title = "New sound", prompt = "What should it sound like?", lead = "Life can find a sound or make one.", findsSettings = false,
            soundPlace = place,
        )

        /** Life drafts the report as a card he sends himself: nothing goes from here. */
        val problemReport = SettingsAsk(
            "settings/privacy", listOf("Report to Life’s developer that sync keeps failing"), title = "Report a problem", prompt = "Report a problem",
            lead = "Say what went wrong. Your words go to Ask Life’s AI, which writes the mail to Life’s developer. You read it before you send it.", findsSettings = false,
        )

        fun of(area: SettingsArea) = SettingsAsk(
            "settings/${area.id}",
            when (area) {
                SettingsArea.Pendant -> listOf("Only use my computer for transcription", "Don’t suggest speaker names")
                SettingsArea.Phone -> listOf("Use dark mode", "Make your answers a little bigger")
                SettingsArea.Computer -> listOf("Let it sleep at night", "Turn off my backups")
                SettingsArea.Interruptions ->
                    listOf("Everything together at 09:00", "Always notify me about my family", "Only notify me if it’s urgent")
                SettingsArea.Automation -> listOf("Add to-dos without asking", "Only start what I ask for")
                SettingsArea.Privacy -> listOf("Stop sharing diagnostics", "Hide my photos")
                SettingsArea.Security -> listOf("Only accept my voice for Hey Life", "Show connected apps")
                SettingsArea.AiUsage -> listOf("Never spend more than $10", "Build my memory with Claude")
            },
        )
    }
}
