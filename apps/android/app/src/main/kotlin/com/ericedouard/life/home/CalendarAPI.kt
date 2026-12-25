package com.ericedouard.life.home

import com.ericedouard.life.answers.WireInstant
import kotlinx.serialization.Serializable
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError

/** The next event of the calendar Life is given (`read_next_calendar_event`): the first to start in the next 24 hours,
 * never one under way, all-day or declined. */
@Serializable data class NextCalendarEvent(val event: Event? = null) {
    @Serializable data class Event(
        val title: String,
        val startsAt: WireInstant,
        /** What the event says: a place, or a link. */
        val location: String? = null,
    )
}

/** The next event of his calendar, for the Home Screen widget. Read live, kept nowhere on the computer. */
suspend fun LifeAPI.readNextCalendarEvent(): NextCalendarEvent {
    val text = call("read_next_calendar_event")
    return failingAsLifeError { LifeAPI.json.decodeFromString<NextCalendarEvent>(text) }
}
