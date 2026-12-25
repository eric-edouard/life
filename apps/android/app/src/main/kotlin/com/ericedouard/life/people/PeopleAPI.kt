package com.ericedouard.life.people

import com.ericedouard.life.answers.Party
import com.ericedouard.life.answers.WireInstant
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.failingAsLifeError

/** Someone's page (`<ref>/now`), or null when Life answers in words: it has no page of theirs. */
suspend fun LifeAPI.readPerson(ref: String): PersonNow? {
    val text = call("fetch", buildJsonObject { put("id", "$ref/now") })
    return withContext(Dispatchers.Default) { failingAsLifeError { personNow(text) } }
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
) {
    /** An app they are reached on, and their accounts there, the last used first. */
    @Serializable data class Reach(val network: String, val label: String, val accounts: List<Account>)

    /** `title`: their name on that app, else his Contacts' label; none: the handle says it. */
    @Serializable data class Account(val handle: String, val title: String? = null, val lastAt: WireInstant? = null, val open: Opening)
    @Serializable data class Opening(val url: String)
    @Serializable data class Detail(val text: String)
    @Serializable data class OpenMatter(val id: String, val name: String)
    @Serializable data class Situation(val markdown: String)
    @Serializable data class Asked(val ref: String)

    /** `until`: the year or the day they left, a year being a number. */
    @Serializable data class Member(val party: Party, val role: String, val until: JsonPrimitive? = null) {
        val line get() = until?.let { "$role · until ${it.content}" } ?: role
    }
}
