package com.ericedouard.life.settings

import com.ericedouard.life.answers.HisClock
import com.ericedouard.life.answers.WireInstant
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** What Life asked or told him yesterday, and what each interruption level would have made of it (`read_settings`' `yesterday`). */
@Serializable data class Yesterday(val notifications: List<Notification> = emptyList()) {
    @Serializable enum class Result {
        @SerialName("pushed") Pushed,
        /** It reached his Inbox, and no notification comes. */
        @SerialName("silent") Silent,
        @SerialName("held") Held,
        /** At another level alone: its notification would have come before that day. */
        @SerialName("earlier") Earlier,
        @SerialName("unknown") Unknown,
    }

    @Serializable data class AtLevel(val result: Result = Result.Unknown)

    @Serializable data class Notification(
        val at: WireInstant,
        val title: String,
        val result: Result = Result.Unknown,
        /** By the level's value; none when what is stored doesn't explain what happened. */
        val atLevels: Map<String, AtLevel> = emptyMap(),
        /** The instructions that held it. */
        val heldBy: List<String> = emptyList(),
    )
}

/** What a choice does, as the notifications of one day. */
data class DayPicture(
    val caption: String,
    val figure: String? = null,
    val side: String? = null,
    val notices: List<Notice>,
    /** How many came before the first one drawn. */
    val earlier: Int = 0,
) {
    /** `isShown` false: it waited quietly, `reason` naming the exception that held it. */
    data class Notice(val title: String, val time: String, val isShown: Boolean = true, val reason: String? = null)

    companion object {
        /** More than this and it stops being a picture: the newest show, the rest are counted. */
        private const val DRAWN = 6

        /** How open a level is; null for one this app doesn't know. */
        private fun opennessOf(level: String?): Int? = mapOf("asked" to 0, "high" to 1, "medium" to 2)[level]

        /**
         * Yesterday as `level` would have treated it, by Life's own answer for each; as it really was when that is the same,
         * or when Life can't say. `isPicked`: he chose the level on this visit, so the caption says which of the two it is.
         * Null with nothing to show. `words` gives an instruction's own.
         */
        fun of(yesterday: Yesterday, level: String?, isPicked: Boolean, clock: HisClock, words: (String) -> String?): DayPicture? {
            val real = yesterday.notifications.sortedBy { it.at }
            if (real.isEmpty()) return null
            val there = real.mapNotNull { item -> item.atLevels[level]?.result?.takeIf { it != Yesterday.Result.Unknown }?.let { item to (it == Yesterday.Result.Pushed) } }
            val isOther = there.any { (item, isShown) -> isShown != (item.result == Yesterday.Result.Pushed) }
            val cards = if (isOther) there else real.map { it to (it.result == Yesterday.Result.Pushed) }
            val pushed = cards.count { it.second }
            val waiting = cards.size - pushed
            val drawn = cards.mapNotNull { (item, isShown) ->
                val reason = if (isOther || isShown) null else item.heldBy.firstNotNullOfOrNull(words)?.let { "Held: $it" }
                // One that neither came through nor was held by an exception only counts.
                if (isShown || reason != null || item.result == Yesterday.Result.Pushed) Notice(item.title, clock.time(item.at), isShown, reason) else null
            }
            return DayPicture(
                caption = if (isOther) "Yesterday, with this choice" else if (isPicked && there.isEmpty()) "Yesterday, as it really was" else "Yesterday",
                figure = (if (isOther && pushed > 0) "About " else "") + count(pushed),
                side = if (waiting > 0) "$waiting waiting quietly" else null,
                notices = drawn.takeLast(DRAWN), earlier = (drawn.size - DRAWN).coerceAtLeast(0),
            )
        }

        private fun count(pushed: Int) = when (pushed) { 0 -> "No notifications"; 1 -> "1 notification"; else -> "$pushed notifications" }

        /** A made-up day, always said to be one, until Life has a real one to show. */
        fun example(level: String?): DayPicture? = opennessOf(level)?.let { openness ->
            val day = listOf(
                1 to Notice("Dentist needs a yes by noon", "08:40"), 2 to Notice("Rent is due tomorrow", "14:30"),
                1 to Notice("Your train leaves 2 hours early", "18:20"), 0 to Notice("Robin can’t come on Sunday", "19:50"),
            )
            DayPicture("Example", notices = day.filter { it.first <= openness }.map { it.second })
        }

        /** What a level leaves out. */
        fun rest(level: String?): String {
            val only = "This is only about Life’s notifications. Other apps keep their own."
            return when {
                // Nothing is promised for a choice this app doesn't know.
                opennessOf(level) == null -> only
                level == "asked" -> "Everything else waits quietly in Life, even urgent things and deadlines. $only"
                else -> "Deadlines still reach you unless an exception says otherwise. $only"
            }
        }
    }
}
