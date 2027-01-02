package com.ericedouard.life.answers

/** Read-only view of cards in a thread page so `cards/` can inspect cards without importing `thread/`. */
interface CardsSnapshot {
    val cards: List<RequestThreadItem>
    fun card(ref: String): RequestThreadItem?
}
