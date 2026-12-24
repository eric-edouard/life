package com.ericedouard.life.messaging

import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.connector.ChatMessage

/**
 * A chat page's "Draft a reply" ask (`DraftReplyAsk.swift`): shown when no open draft exists, whoever wrote last
 * (a follow-up to a quiet contact is a reply too). Sends an ordinary `ask_life` turn naming the chat on Messaging.
 */
object DraftReplyAsk {
    /** The `ask_life` words for drafting a reply in the open chat. */
    const val WORDS: String = "Draft a reply"

    /** The Messaging tab id carried with the ask's screen context. */
    const val TAB: String = "messaging"

    /**
     * The chat ref to draft a reply for, when the page holds the newest message, no agent draft is open, and nothing
     * of the owner's is on its way; null otherwise.
     */
    fun chatRef(
        target: ChatPageTarget,
        newest: ChatMessage?,
        hasLater: Boolean,
        hasDraft: Boolean,
        hasOutgoing: Boolean,
    ): ChatRef? {
        if (hasDraft || hasLater || hasOutgoing || newest == null) return null
        return target.chatRef ?: ChatRef.parse(newest.chat)
    }

    /** The screen context carried by `ask_life` for `chat`. */
    fun screen(chat: ChatRef): AskedFrom = AskedFrom(open = chat.description, tab = TAB)
}
