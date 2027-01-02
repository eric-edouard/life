package com.ericedouard.life.messaging

import com.ericedouard.life.settings.ChatRowHiddenAction
import com.ericedouard.life.settings.HiddenInLife
import com.ericedouard.life.settings.HiddenInLifeTarget
import com.ericedouard.life.settings.resolveChatHiddenAction

/**
 * Resolves a chat row's Hide/Show action (#5468), preferring live `hidden` over cached `marks.hiddenInLife`.
 * Single-chat rows hidden only via their person target `.Person` so unhiding actually works.
 */
fun ChatRow.hiddenInLifeAction(hidden: HiddenInLife?): ChatRowHiddenAction? =
    resolveChatHiddenAction(ref, person, name, marks.hiddenInLife, marks.hiddenInLife, hidden)

/** Resolves a chat page's Hide/Show action for `ChatInfo` (#5468). */
fun PageChat.hiddenInLifeAction(hidden: HiddenInLife?): ChatRowHiddenAction? =
    resolveChatHiddenAction(
        ref,
        person ?: personNotify?.person,
        name,
        marks.hiddenInLife,
        personNotify?.hiddenInLife ?: marks.hiddenInLife,
        hidden,
    )

/**
 * Resolves independent Hide/Show toggles for `ChatInfo` (matching iOS `ChatInfoContent.swift`):
 * a 1:1 chat with both `ref` and `person` exposes both the chat toggle and the person toggle.
 */
fun PageChat.hiddenInLifeActions(hidden: HiddenInLife?): List<ChatRowHiddenAction> = buildList {
    val cleanPerson = (person ?: personNotify?.person)?.takeIf { it.isNotEmpty() && it != "person:me" }
    val chatRef = ref
    if (chatRef != null) {
        add(
            ChatRowHiddenAction(
                target = HiddenInLifeTarget.Chat(chatRef, name),
                isHidden = HiddenInLife.isChatHidden(hidden, chatRef, marks.hiddenInLife),
            ),
        )
    }
    if (cleanPerson != null) {
        val isPersonHidden = hidden?.personRefs?.contains(cleanPerson) ?: (personNotify?.hiddenInLife ?: marks.hiddenInLife)
        add(
            ChatRowHiddenAction(
                target = HiddenInLifeTarget.Person(cleanPerson, name),
                isHidden = isPersonHidden,
            ),
        )
    }
}
