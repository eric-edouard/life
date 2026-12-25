package com.ericedouard.life.push

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.DraftReadyNotification
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationWordingTest {
    @Test fun wordingIsIsolatedByPairingAndExpandsOriginal() {
        val store = NotificationWordingStore(FakePreferences())
        assertNull(store.read(PushKind.ANSWERED.wire, "https://a.test", "c1"))
        store.save(
            mapOf(
                "answer" to NotificationWording(body = "Done! {original}"),
                "draftReady" to NotificationWording(title = "Reply ready"),
            ),
            origin = "https://a.test",
            clientId = "c1",
        )
        val answer = store.read(PushKind.ANSWERED.wire, "https://a.test", "c1")
        assertNotNull(answer)
        assertEquals("Life", answer!!.titleOf("Life"))
        assertEquals("Done! Train at 14:10", answer.bodyOf("Train at 14:10"))

        // Different client or origin gets nothing.
        assertNull(store.read(PushKind.ANSWERED.wire, "https://a.test", "c2"))
        assertNull(store.read(PushKind.ANSWERED.wire, "https://b.test", "c1"))

        // Draft ready uses its own key and preserves recipient prefix.
        assertNull(store.read(PushKind.CARD.wire, "https://a.test", "c1", isDraftReady = false))
        val draftWording = store.read(PushKind.CARD.wire, "https://a.test", "c1", isDraftReady = true)!!
        assertEquals(
            "Mai · Reply ready",
            DraftReadyNotification.title(draftWording.titleOf("Draft for Mai is ready"), "Draft for Mai is ready", "Mai"),
        )

        store.clear()
        assertNull(store.read(PushKind.ANSWERED.wire, "https://a.test", "c1"))
    }

    @Test fun foregroundRouterSuppressesHiddenMismatchedAndVisibleDuplicates() {
        val router = ForegroundNotificationRouter()
        val t0 = Instant.parse("2026-12-25T09:00:00Z")

        val hidden = ForegroundNotificationRouter.Event(
            identifier = "1",
            title = "Private",
            route = ForegroundNotificationRouter.Route.Thread(pushId = ID, entryId = 4),
            isHiddenSubject = true,
        )
        assertEquals(ForegroundNotificationRouter.Decision.SILENT, router.decide(hidden, ForegroundNotificationRouter.Context(), t0))

        val mismatched = hidden.copy(isHiddenSubject = false, isPairingMismatched = true)
        assertEquals(ForegroundNotificationRouter.Decision.SILENT, router.decide(mismatched, ForegroundNotificationRouter.Context(), t0))

        val reminder = ForegroundNotificationRouter.Event(
            identifier = "r1",
            title = "Vitamins",
            reminderId = "rem_1",
        )
        val firstReminder = router.decide(reminder, ForegroundNotificationRouter.Context(isOnMainThread = true), t0)
        assertTrue(firstReminder.shouldPlaySystemSound)
        assertNull(firstReminder.toast)
        assertTrue(router.decide(reminder, ForegroundNotificationRouter.Context(), t0.plusSeconds(10)).isDuplicate)

        val card = ForegroundNotificationRouter.Event(
            identifier = "c1",
            title = "Draft for Mai is ready",
            body = "On my way",
            route = ForegroundNotificationRouter.Route.RequestForOwner(ID, "dec_1"),
            cardRef = "dec_1",
            cardVersion = "v1",
            isDraftReady = true,
        )
        val cardAway = router.decide(card, ForegroundNotificationRouter.Context(isCardDestinationVisible = false), t0)
        assertEquals(ForegroundNotificationRouter.ToastKind.DraftReady, cardAway.toast?.kind)
        assertNull(cardAway.toast?.detail)
    }
}
