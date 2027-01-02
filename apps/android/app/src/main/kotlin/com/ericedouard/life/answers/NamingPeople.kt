package com.ericedouard.life.answers

/** Cap matching Swift `PersonPickList.swift:15`. */
internal const val MAX_EVERYONE_SHOWN = 60

/** Result of filtering people candidates for a who-is-it card (`ThreadRequests.swift:namingPeople`). */
data class NamingChoices(
    val suggested: List<Party>,
    val others: List<Party>,
    val newName: String?,
)

/**
 * Splits candidates into Suggested, Everyone (deduplicated, excluding owner & organizations on voice), and an
 * optional new-name creation entry when `query` matches no listed person's exact name.
 */
fun namingPeople(card: RequestForOwner, everyone: List<Party>, query: String): NamingChoices {
    val words = query.trim()
    val suggested = card.namingSuggestions
        .distinctBy { it.ref }
        .filter { !it.isOwner && (words.isEmpty() || it.name.contains(words, ignoreCase = true)) }
    val suggestedRefs = suggested.mapTo(mutableSetOf()) { it.ref }
    val uniqueEveryone = everyone.distinctBy { it.ref }
    val allEligible = card.peopleToPick(uniqueEveryone)
    val others = allEligible
        .filter { it.ref !in suggestedRefs && !it.isOwner && card.namingSuggestions.none { s -> s.ref == it.ref } }
        .filter { words.isEmpty() || it.name.contains(words, ignoreCase = true) || it.line?.contains(words, ignoreCase = true) == true }
    val isExactMatch = (suggested + others).any { it.name.equals(words, ignoreCase = true) }
    return NamingChoices(
        suggested = suggested,
        others = others,
        newName = if (words.isNotEmpty() && !isExactMatch) words else null,
    )
}

/** What typing a name on a who-is-it card resolves to: an exact eligible match (never the owner), or a new name. */
sealed interface TypedName {
    val label: String
    data class Person(val party: Party) : TypedName { override val label get() = party.name }
    data class New(val name: String) : TypedName { override val label get() = name }
}

/** Resolves typed words through `namingPeople`, matching iOS `ThreadRequests.typedName`. */
fun typedName(card: RequestForOwner, everyone: List<Party>, rawWords: String): TypedName? {
    val words = rawWords.trim()
    if (words.isEmpty()) return null
    val choices = namingPeople(card, everyone, words)
    val match = (choices.suggested + choices.others).firstOrNull { it.name.equals(words, ignoreCase = true) }
    return when {
        match != null -> TypedName.Person(match)
        choices.newName != null -> TypedName.New(choices.newName)
        else -> null
    }
}

/**
 * Disambiguation label shown beside/under a candidate's name so two people sharing one name are always told apart.
 * Uses `party.line`; when two visible candidates share the same name and the same/blank line, appends the ref suffix.
 */
fun partyDisambiguationLine(party: Party, visible: List<Party>): String? {
    val duplicates = visible.filter { it.name.equals(party.name, ignoreCase = true) }
    val line = party.line?.takeIf { it.isNotBlank() }
    if (duplicates.size <= 1) return line
    val sameLine = duplicates.count { it.line?.takeIf(String::isNotBlank) == line } > 1
    if (!sameLine && line != null) return line
    val refSuffix = party.ref.substringAfter(':', party.ref)
    return if (line != null) "$line · $refSuffix" else refSuffix
}
