package com.ericedouard.life.push

import com.ericedouard.life.cards.Shade
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/** The shade's stand-ins, by kind and push id. */
private class FakeStandIns : StandIns {
    val shown = mutableListOf<StandIns.Shown>()
    override fun post(push: Push) { shown += StandIns.Shown(push.kind, push.pushId, postedAt = 0) }
    override fun take(isOne: (StandIns.Shown) -> Boolean) = shown.removeAll { isOne(it) }
    val kinds get() = shown.map { it.kind }
}

class PushWakeTest {
    private val standIns = FakeStandIns()
    private val cards = Shade()
    private var isPaired = true
    private var isInFront = false
    private var reads = 0
    private var later = 0
    private val card = Push(PushKind.CARD, ID)

    private fun came(push: Push, read: suspend () -> Boolean = { true }) = runBlocking {
        PushWake(standIns, cards, { isPaired }, { isInFront }, { reads++; read() }, { later++ }, CoroutineScope(Dispatchers.Default), budgetMillis = 50).came(push)
    }

    @Test fun `the phone reads the real words, and the fixed ones never show`() {
        came(card)
        assertEquals(listOf(1, 0, 0), listOf(reads, later, standIns.shown.size))
    }

    @Test fun `with his thread in front nothing is notified`() {
        isInFront = true
        for (kind in listOf(PushKind.CARD, PushKind.ANSWERED, PushKind.HEARD)) came(Push(kind, ID))
        assertEquals(0, reads + standIns.shown.size)
    }

    @Test fun `a computer that fails or does not answer in time leaves the fixed words, and is read again`() {
        came(card) { false }
        var isDone = false
        // As a token refresh: nothing cuts it.
        came(Push(PushKind.ANSWERED, ID)) { Thread.sleep(2_000); isDone = true; true }
        assertFalse("the fixed words waited for the read to end", isDone)
        assertEquals(listOf(PushKind.CARD, PushKind.ANSWERED), standIns.kinds)
        assertEquals(2, later)
    }

    @Test fun `a read that finds the pairing ended leaves no fixed words`() {
        came(card) { isPaired = false; false }
        assertEquals(0, later + standIns.shown.size)
    }

    @Test fun `Life heard you goes as its answer comes`() {
        came(Push(PushKind.HEARD, ID))
        came(Push(PushKind.HEARD, OTHER))
        assertEquals(0, reads)
        came(Push(PushKind.ANSWERED, ID))
        assertEquals(listOf(OTHER), standIns.shown.map { it.pushId })
    }

    @Test fun `what the thread does not hold is said in its fixed words, in front too`() {
        isInFront = true
        came(Push(PushKind.PENDANT_WAITS))
        assertEquals(listOf(PushKind.PENDANT_WAITS), standIns.kinds)
        assertEquals(0, reads + later)
    }

    @Test fun `cards answered elsewhere leave the shade, whichever words stand for them`() {
        came(card) { false }
        came(Push(PushKind.REMOVED, removed = setOf(ID, OTHER)))
        assertEquals(0, standIns.shown.size)
        assertEquals(setOf(ID, OTHER), cards.removed)
    }

    @Test fun `a push that comes after the pairing ended does nothing`() {
        isPaired = false
        came(card) { false }
        assertEquals(0, reads + later + standIns.shown.size)
    }

    @Test fun `told_now thread answered push resolves via readPush without stand-in`() {
        var readPushCalled = 0
        runBlocking {
            PushWake(
                standIns, cards, { isPaired }, { false }, { reads++; true }, { later++ },
                CoroutineScope(Dispatchers.Default), budgetMillis = 50,
                readPush = { readPushCalled++; it.kind == PushKind.ANSWERED },
            ).came(Push(PushKind.ANSWERED, ID))
        }
        assertEquals(1, readPushCalled)
        assertEquals(0, reads)
        assertEquals(0, standIns.shown.size)
    }

    @Test fun `appointment push reads appointment and falls back on failure`() {
        var appointments = 0
        runBlocking {
            PushWake(
                standIns, cards, { isPaired }, { false }, { true }, { later++ },
                CoroutineScope(Dispatchers.Default), budgetMillis = 50,
                readAppointment = { appointments++; true },
            ).came(Push(PushKind.APPOINTMENT, ID))
        }
        assertEquals(1, appointments)
        assertEquals(0, standIns.shown.size)

        runBlocking {
            PushWake(
                standIns, cards, { isPaired }, { false }, { true }, { later++ },
                CoroutineScope(Dispatchers.Default), budgetMillis = 50,
                readAppointment = { false },
            ).came(Push(PushKind.APPOINTMENT, ID))
        }
        assertEquals(listOf(PushKind.APPOINTMENT), standIns.kinds)
    }

    @Test fun `readPush is never called for card pushes`() {
        var readPushCalled = 0
        runBlocking {
            PushWake(
                standIns, cards, { isPaired }, { false }, { reads++; true }, { later++ },
                CoroutineScope(Dispatchers.Default), budgetMillis = 50,
                readPush = { readPushCalled++; true },
            ).came(Push(PushKind.CARD, ID))
        }
        assertEquals(0, readPushCalled)
        assertEquals(1, reads)
    }

    @Test fun `foreground host update push is routed in-app instead of posting a stand-in`() {
        var routed: Push? = null
        runBlocking {
            PushWake(
                standIns, cards, { isPaired }, { false }, { true }, { later++ },
                CoroutineScope(Dispatchers.Default), budgetMillis = 50,
                onForegroundPush = { routed = it; true },
            ).came(Push(PushKind.COMPUTER_UPDATE))
        }
        assertEquals(PushKind.COMPUTER_UPDATE, routed?.kind)
        assertEquals(0, standIns.shown.size)
    }

    @Test fun `foreground router suppresses host update toast while updates page is visible`() {
        val router = ForegroundNotificationRouter()
        val now = java.time.Instant.parse("2026-12-26T02:00:00Z")
        val event = ForegroundNotificationRouter.Event(
            identifier = "hostUpdate.available",
            title = PushKind.COMPUTER_UPDATE.title,
            body = PushKind.COMPUTER_UPDATE.body,
            route = ForegroundNotificationRouter.Route.HostUpdate,
            kind = PushKind.COMPUTER_UPDATE.wire,
        )
        val suppressed = router.decide(event, ForegroundNotificationRouter.Context(isHostUpdatesVisible = true), now)
        assertEquals(null, suppressed.toast)
        val shown = ForegroundNotificationRouter().decide(
            event,
            ForegroundNotificationRouter.Context(isHostUpdatesVisible = false),
            now,
        )
        assertEquals(ForegroundNotificationRouter.ToastKind.HostUpdate, shown.toast?.kind)
    }

    @Test fun `chat message push resolves via readChatNotification and falls back to stand-in on timeout`() {
        val postedStandIns = mutableListOf<Push>()
        var timedOut = 0
        runBlocking {
            PushWake(
                standIns, cards, { isPaired }, { false }, { true }, { later++ },
                CoroutineScope(Dispatchers.Default), budgetMillis = 50,
                readChatNotification = { true },
                postChatStandIn = { postedStandIns += it },
            ).came(Push(PushKind.CHAT_MESSAGE, ID))
        }
        assertEquals(0, postedStandIns.size)

        runBlocking {
            PushWake(
                standIns, cards, { isPaired }, { false }, { true }, { later++ },
                CoroutineScope(Dispatchers.Default), budgetMillis = 50,
                readChatNotification = { Thread.sleep(200); true },
                postChatStandIn = { postedStandIns += it },
                onTimeout = { timedOut++ },
            ).came(Push(PushKind.CHAT_MESSAGE, ID))
        }
        assertEquals(1, timedOut)
        assertEquals(listOf(ID), postedStandIns.map { it.pushId })
    }

    @Test fun `chat messages removed clears matching chat notifications and stand-ins`() {
        val removed = mutableSetOf<String>()
        standIns.post(Push(PushKind.CHAT_MESSAGE, ID))
        standIns.post(Push(PushKind.CHAT_MESSAGE, OTHER))
        runBlocking {
            PushWake(
                standIns, cards, { isPaired }, { false }, { true }, { later++ },
                CoroutineScope(Dispatchers.Default), budgetMillis = 50,
                removeChatNotifications = { removed += it },
            ).came(Push(PushKind.CHAT_MESSAGES_REMOVED, removed = setOf(ID)))
        }
        assertEquals(setOf(ID), removed)
        assertEquals(listOf(OTHER), standIns.shown.map { it.pushId })
    }

    @Test fun `foreground router suppresses chat toast on visible chat, messaging list, or quiet level`() {
        val now = java.time.Instant.parse("2026-12-28T10:00:00Z")
        val route = ForegroundNotificationRouter.Route.ChatMessage(ID, "chat:whatsapp|alice", "msg:whatsapp|1")
        val event = ForegroundNotificationRouter.Event(
            identifier = ID,
            title = "Alice",
            subtitle = "See you at 8",
            route = route,
            kind = PushKind.CHAT_MESSAGE.wire,
        )
        assertEquals(
            null,
            ForegroundNotificationRouter().decide(event, ForegroundNotificationRouter.Context(isMessagingListVisible = true), now).toast,
        )
        assertEquals(
            null,
            ForegroundNotificationRouter().decide(event, ForegroundNotificationRouter.Context(visibleChatRef = "chat:whatsapp|alice"), now).toast,
        )
        assertEquals(
            null,
            ForegroundNotificationRouter().decide(event.copy(isQuiet = true), ForegroundNotificationRouter.Context(), now).toast,
        )
        val shown = ForegroundNotificationRouter().decide(event, ForegroundNotificationRouter.Context(isOnMainThread = true), now)
        assertEquals(ForegroundNotificationRouter.ToastKind.ChatMessage, shown.toast?.kind)
        assertEquals("Alice", shown.toast?.title)
        assertEquals("See you at 8", shown.toast?.detail)
    }
}
