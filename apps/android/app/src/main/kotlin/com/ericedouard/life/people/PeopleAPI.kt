package com.ericedouard.life.people

import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.WireInstant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError
import com.ericedouard.life.ui.PluginAnnotation

/** Someone's page (`<ref>/now`), or null when Life answers in words: it has no page of theirs. */
suspend fun LifeAPI.readPerson(ref: String): PersonNow? = readPersonRaw(ref).first

/** Someone's page (`<ref>/now`) alongside its raw JSON text for disk caching. */
suspend fun LifeAPI.readPersonRaw(ref: String): Pair<PersonNow?, String> {
    val text = call("fetch", buildJsonObject { put("id", "$ref/now") })
    return withContext(Dispatchers.Default) { failingAsLifeError { personNow(text) to text } }
}

/** Fast-path ways to reach someone (`<ref>/reach`), or null when Life answers in words. */
suspend fun LifeAPI.readPersonReach(ref: String): ReachPage? {
    val text = call("fetch", buildJsonObject { put("id", "$ref/reach") })
    return withContext(Dispatchers.Default) { failingAsLifeError { reachPage(text) } }
}

/** The owner's directory of everyone with a page (`read_people_and_organizations`). */
suspend fun LifeAPI.readPeople(includeHidden: Boolean = false): List<Party> {
    val text = call("read_people_and_organizations", buildJsonObject {
        if (includeHidden) put("includeHidden", true)
    })
    return withContext(Dispatchers.Default) { failingAsLifeError { decodePeopleList(text) } }
}

internal fun decodePeopleList(text: String): List<Party> =
    LifeAPI.json.decodeFromString<WirePeopleList>(text).people

@Serializable private data class WirePeopleList(val people: List<Party> = emptyList())

@Serializable data class ReachPage(
    val reach: List<PersonNow.Reach> = emptyList(),
    val next: String? = null,
)

internal fun reachPage(text: String): ReachPage? {
    if (!text.trimStart().startsWith("{")) return null
    return LifeAPI.json.decodeFromString<ReachPage>(text)
}

internal fun personNow(text: String): PersonNow? {
    if (!text.trimStart().startsWith("{")) return null
    val record = LifeAPI.json.parseToJsonElement(text).jsonObject
    // The party's fields and the page's stand side by side.
    return LifeAPI.json.decodeFromJsonElement<PersonNow>(JsonObject(record + ("party" to record)))
}

/** A person or an organization read in full, as far as their page draws them (the iPhone's `PersonNow`). */
@Serializable data class PersonNow(
    val party: Party,
    val reach: List<Reach> = emptyList(),
    val details: List<Detail> = emptyList(),
    /** Their running matters, the most pressing first. */
    val open: List<OpenMatter> = emptyList(),
    /** Life's reading of who they are to him and where things stand. */
    val situation: List<Situation> = emptyList(),
    /** The cards about them on no matter: drawn live from the thread. */
    val requestsForOwner: List<Asked> = emptyList(),
    /** An organization's: whom he knows there. */
    val people: List<Member> = emptyList(),
    /** Where things stand and the last days (row A265). */
    @SerialName("personNow") val top: Top? = null,
    /** Picture, what they are like with him, and their years (row A264). */
    val portrait: Portrait? = null,
    /** Days in touch per year, counted by code. */
    val exchangeCounts: ExchangeCounts? = null,
    /** Quiet annotations attached to this person by enabled plugins. */
    val annotations: List<PluginAnnotation> = emptyList(),
) {
    /** An app they are reached on, and their accounts there, the last used first. */
    @Serializable data class Reach(val network: String, val label: String, val accounts: List<Account>)

    /** `title`: their name on that app, else his Contacts' label; none: the handle says it. */
    @Serializable data class Account(val handle: String, val title: String? = null, val lastAt: WireInstant? = null, val open: Opening)
    @Serializable data class Opening(val url: String)
    @Serializable data class Detail(
        val text: String,
        val kind: String = "",
        val city: String? = null,
        val next: Next? = null,
    ) {
        @Serializable data class Next(val age: Int? = null, val day: String = "", val left: Int = 0) {
            /** How old they are today: `age` is what they turn on `day`. */
            val ageNow: Int? get() = age?.let { if (left == 0) it else it - 1 }
        }
    }
    @Serializable data class OpenMatter(val id: String, val name: String)
    @Serializable data class Situation(val markdown: String)
    @Serializable data class Asked(val ref: String)

    /** `until`: the year or the day they left, a year being a number. */
    @Serializable data class Member(val party: Party, val role: String, val until: JsonPrimitive? = null) {
        val line get() = until?.let { "$role · until ${it.content}" } ?: role
    }

    @Serializable data class ExchangeCounts(
        val firstAt: WireInstant? = null,
        val daysByYear: List<YearCount> = emptyList(),
    ) {
        @Serializable data class YearCount(val year: Int, val days: Int)
    }

    /** What their page starts with (`PersonNow.Top`, row A265). */
    @Serializable data class Top(
        val headline: String,
        val text: String,
        val rows: List<Row> = emptyList(),
        val lately: List<RecentDay> = emptyList(),
    ) {
        /** True when `lately` crosses more than one calendar month, so each row shows its month abbreviation. */
        val spansMonths: Boolean
            get() = lately.mapNotNull { runCatching { LocalDate.parse(it.date) }.getOrNull()?.let { d -> d.year to d.monthValue } }
                .distinct().size > 1

        @Serializable data class Row(
            val kind: Kind = Kind.Unknown,
            val date: String? = null,
            val title: String,
            val text: String = "",
        ) {
            @Serializable enum class Kind {
                @SerialName("coming") Coming,
                @SerialName("todo") Todo,
                @SerialName("open") Open,
                @SerialName("unknown") Unknown,
            }

            fun label(): String = when (kind) {
                Kind.Coming -> formatShortDay(date) ?: "Coming"
                Kind.Todo -> "To do"
                Kind.Open, Kind.Unknown -> "Open"
            }

            fun spoken(): String {
                val first = if (kind == Kind.Coming) formatSpokenDay(date) else null
                return listOfNotNull(first ?: label(), title.ifBlank { null }, text.ifBlank { null }).joinToString(". ")
            }
        }

        /** A recent day with them. Fails closed: `isPrivate` defaults to true when omitted so words stay covered. */
        @Serializable data class RecentDay(
            val date: String,
            val title: String,
            val text: String = "",
            val isPrivate: Boolean = true,
        ) {
            fun number(): String = runCatching { LocalDate.parse(date).dayOfMonth.toString() }.getOrElse { date }
            fun month(): String = formatMonth(date).orEmpty()

            /** Never leaks `title` or `text` while `isCovered` is true. */
            fun spoken(isCovered: Boolean): String {
                val parts = if (isCovered) listOf(COVER) else listOfNotNull(title.ifBlank { null }, text.ifBlank { null })
                return (listOfNotNull(formatSpokenDay(date) ?: date) + parts).joinToString(". ")
            }

            companion object {
                const val COVER = "Private, tap to show"
            }
        }
    }

    /** What only this person's page shows: picture, what they are like with him, and their years (row A264). */
    @Serializable data class Portrait(
        val shownSince: String = "",
        val picture: Picture? = null,
        val about: About? = null,
        val years: List<Year> = emptyList(),
    ) {
        @Serializable data class Picture(val title: String, val caption: String, val html: String = "")
        @Serializable data class About(val title: String, val lines: List<Line> = emptyList(), val quote: Quote? = null) {
            @Serializable data class Line(val title: String, val text: String)
            @Serializable data class Quote(val text: String, val by: String, val at: String) {
                fun source(): String {
                    val short = formatShortDay(at) ?: at
                    val year = at.take(4).takeIf { it.length == 4 }
                    return if (year != null && !short.contains(year)) "$by, $short $year" else "$by, $short"
                }
            }
        }
        @Serializable data class Year(val from: Int, val to: Int, val text: String) {
            val label: String get() = if (from == to) "$from" else "$from to $to"
        }

        val isEmpty: Boolean get() = picture == null && about == null && years.isEmpty()
    }

    /** The facts line under who they are (matching iOS `PersonNow.facts()`): birthday/age, home city, in touch since. */
    fun facts(zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): String? {
        val born = details.firstOrNull { it.kind == "birthday" }?.let { detail ->
            val day = formatBirthdayDay(detail.text, locale)
            val age = detail.next?.ageNow
            if (age != null) "Age $age, birthday $day" else "Birthday $day"
        }
        val home = details.firstOrNull { it.kind == "home" && !it.city.isNullOrBlank() }?.city
        val since = exchangeCounts?.firstAt?.let { "In touch since ${it.atZone(zone).year}" }
        return listOfNotNull(born, home, since).joinToString(" · ").ifEmpty { null }
    }

    /** Details not already covered by `facts()`. */
    val detailsBelow: List<Detail> get() = details.filter { it.kind != "birthday" }

    /** Days in touch over `year`, counted by code; null when zero or absent. */
    fun daysInTouch(year: Portrait.Year): String? {
        val days = exchangeCounts?.daysByYear.orEmpty()
            .filter { it.year in year.from..year.to }
            .sumOf { it.days }
        return when (days) {
            0 -> null
            1 -> "1 day"
            else -> "$days days"
        }
    }
}

/** Keeps the portrait a page opened with stable across refreshes; drops it for good once hidden (`shownSince` changes). */
class PortraitOpening {
    private var shown: PersonNow.Portrait? = null
    private var hasOpened = false

    fun showing(served: PersonNow.Portrait?): PersonNow.Portrait? =
        if (!hasOpened) served else shown?.takeIf { served?.shownSince == it.shownSince }

    fun take(served: PersonNow.Portrait?) {
        shown = showing(served)
        hasOpened = true
    }
}

internal fun formatShortDay(raw: String?): String? = parseDay(raw)?.format(DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH))
internal fun formatMonth(raw: String?): String? = parseDay(raw)?.format(DateTimeFormatter.ofPattern("MMM", Locale.ENGLISH))
internal fun formatSpokenDay(raw: String?): String? = parseDay(raw)?.format(DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.ENGLISH))

private fun formatBirthdayDay(raw: String, locale: Locale): String {
    val parts = raw.trim().split('-').mapNotNull { it.toIntOrNull() }
    if (parts.size >= 2) {
        val month = parts[parts.size - 2]
        val day = parts[parts.size - 1]
        runCatching { LocalDate.of(2000, month, day).format(DateTimeFormatter.ofPattern("d MMMM", locale)) }
            .getOrNull()?.let { return it }
    }
    return raw
}

private fun parseDay(raw: String?): LocalDate? {
    val trimmed = raw?.trim().orEmpty()
    if (trimmed.isEmpty()) return null
    return try {
        LocalDate.parse(trimmed)
    } catch (_: DateTimeParseException) {
        null
    }
}
