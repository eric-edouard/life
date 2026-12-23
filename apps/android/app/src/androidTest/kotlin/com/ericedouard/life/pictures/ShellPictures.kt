package com.ericedouard.life.pictures

import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import org.junit.Test

class ShellPictures : Pictures() {
    @Test fun notPaired() = picture("not-paired", "Life", "A phone paired with nothing yet: the way to pair.", life = { null }) { see("Pair with Life") }

    @Test fun pairing() = picture(
        "pairing", "Settings, pairing", "A valid pairing link was opened: which computer, and his yes before anything happens.",
        life = { null }, link = PAIRING_LINK,
    ) { see("Pair this phone") }

    @Test fun thread() = picture(
        "thread", "Life", "His thread: two asks answered, two cards, and his newest ask still being worked on.", Light, Dark, LargeText, Wide,
    ) { see(MadeUpDay.WORKING) }

    @Test fun inbox() = picture("inbox", "Inbox", "Two cards waiting on him and one question.", Light, Dark, LargeText) {
        tap("Inbox")
        see("Waiting on you")
    }

    @Test fun card() = picture("card", "A card, from Inbox", "A message Life drafted, whole, with its answers.", Light, Dark, LargeText) {
        tap("Inbox")
        tap(MadeUpDay.DRAFT_TITLE)
        see("Hi Inês")
    }

    @Test fun messaging() = picture("messaging", "Messaging", "Not built on Android yet, and it says so.") {
        tap("Messaging")
        see("Your chats")
    }

    @Test fun outOfReachInInbox() = picture("out-of-reach-inbox", "Inbox", "The computer cannot be reached: the toast hides nothing of the page.") {
        see(MadeUpDay.WORKING)
        loseTheComputer()
        tap("Inbox")
        tap("Life")
        see("Your computer isn’t answering")
        tap("Inbox")
        see("Waiting on you")
    }

    @Test fun outOfReach() = picture("out-of-reach", "Life", "The computer cannot be reached: the toast over the thread read last.", Light, Dark) {
        see(MadeUpDay.WORKING)
        loseTheComputer()
        // The thread uncovered reads at once: no wait for its next half minute.
        tap("Inbox")
        tap("Life")
        see("Your computer isn’t answering")
    }

    private companion object {
        /** Made up, and never followed past its question: nobody taps yes. */
        val PAIRING_LINK = "life://pair?life=http://127.0.0.1:4747&code=ABC234&phoneProof=${"p".repeat(43)}" +
            "&url=http://127.0.0.1:4747/voice&token=made-up-token-0001&mac=${"a".repeat(64)}&relay=https://relay.example"
    }
}
