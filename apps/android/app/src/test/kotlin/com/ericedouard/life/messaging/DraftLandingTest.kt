package com.ericedouard.life.messaging

import com.ericedouard.life.answers.card
import com.ericedouard.life.connector.LifeError
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Exact port of Swift `DraftLandingTests.swift` (8 cases), using pure stdlib coroutines (no coroutines-test dep). */
class DraftLandingTest {
    private class FakeRead<T> {
        var calls = 0
        private var pending = CompletableDeferred<T>()

        suspend fun wait(): T {
            calls += 1
            return pending.await()
        }

        fun give(value: T) {
            pending.complete(value)
            pending = CompletableDeferred()
        }

        fun fail(error: Throwable) {
            pending.completeExceptionally(error)
            pending = CompletableDeferred()
        }
    }

    private class FakeClock {
        val slept = mutableListOf<Long>()
        private var waiter: CompletableDeferred<Unit>? = null

        suspend fun sleep(millis: Long) {
            slept += millis
            val deferred = CompletableDeferred<Unit>()
            waiter = deferred
            deferred.await()
        }

        fun advance() {
            waiter?.complete(Unit)
            waiter = null
        }
    }

    private fun withScope(block: (CoroutineScope) -> Unit) {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            block(scope)
        } finally {
            scope.cancel()
        }
    }

    private fun <T> landing(
        scope: CoroutineScope,
        read: FakeRead<T?>,
        clock: FakeClock,
        whyOutOfReach: () -> String?,
    ) = DraftLanding(scope, { read.wait() }, whyOutOfReach, clock::sleep)

    @Test fun anAnswerLandsAndNilIsGone() = withScope { scope ->
        val read = FakeRead<String?>()
        val clock = FakeClock()
        val found = landing(scope, read, clock) { null }
        assertTrue(found.state.value is DraftLanding.State.Resolving)
        read.give("chat:whatsapp|mai")
        assertEquals(DraftLanding.State.Landed("chat:whatsapp|mai"), found.state.value)
        assertEquals(listOf(15_000L), clock.slept)

        val gone = landing(scope, read, FakeClock()) { null }
        read.give(null)
        assertEquals(DraftLanding.State.Gone, gone.state.value)
    }

    @Test fun outOfReachShowsTheNoticeAndReadsAgainOnceOnReach() = withScope { scope ->
        val read = FakeRead<String?>()
        val clock = FakeClock()
        var why: String? = "Your Mac isn't answering"
        val resolver = landing(scope, read, clock) { why }
        assertEquals(DraftLanding.State.OutOfReach("Your Mac isn't answering"), resolver.state.value)
        assertEquals(0, read.calls)
        resolver.noteReach()
        assertEquals(0, read.calls)
        why = null
        resolver.noteReach()
        assertEquals(1, read.calls)
        read.give("chat:whatsapp|mai")
        assertEquals(DraftLanding.State.Landed("chat:whatsapp|mai"), resolver.state.value)
    }

    @Test fun aReadThatFindsLifeOutOfReachWaitsThenEndsIfReachGoesAgain() = withScope { scope ->
        val read = FakeRead<String?>()
        val clock = FakeClock()
        var why: String? = null
        val resolver = landing(scope, read, clock) { why }
        why = "You're offline"
        read.fail(LifeError.Unreachable)
        assertEquals(DraftLanding.State.OutOfReach("You're offline"), resolver.state.value)
        why = null
        resolver.noteReach()
        why = "You're offline"
        read.fail(LifeError.Unreachable)
        assertEquals(DraftLanding.State.Ended("Couldn’t open that draft: You're offline"), resolver.state.value)
        resolver.noteReach()
        assertEquals(2, read.calls)
    }

    @Test fun anUnreachableReadIsOutOfReachEvenBeforeTheSeamKnows() = withScope { scope ->
        val read = FakeRead<String?>()
        val clock = FakeClock()
        val resolver = landing(scope, read, clock) { null }
        read.fail(LifeError.Unreachable)
        assertEquals(DraftLanding.State.OutOfReach(LifeError.Unreachable.reason), resolver.state.value)
        assertEquals(1, read.calls)
        clock.advance()
        assertEquals(2, read.calls)
        read.give("chat:whatsapp|mai")
        assertEquals(DraftLanding.State.Landed("chat:whatsapp|mai"), resolver.state.value)
    }

    @Test fun noAnswerIn15SecondsWhileOutOfReachShowsTheNotice() = withScope { scope ->
        val read = FakeRead<String?>()
        val clock = FakeClock()
        var why: String? = null
        val resolver = landing(scope, read, clock) { why }
        why = "Your Mac isn't answering"
        clock.advance()
        assertEquals(DraftLanding.State.OutOfReach("Your Mac isn't answering"), resolver.state.value)
    }

    @Test fun aFailedReadInReachEndsWithItsReason() = withScope { scope ->
        val read = FakeRead<String?>()
        val clock = FakeClock()
        val resolver = landing(scope, read, clock) { null }
        read.fail(LifeError.Refused("No such card"))
        assertEquals(DraftLanding.State.Ended("Couldn’t open that draft: No such card"), resolver.state.value)
    }

    @Test fun fifteenSecondsWithNoAnswerEnds() = withScope { scope ->
        val read = FakeRead<String?>()
        val clock = FakeClock()
        val resolver = landing(scope, read, clock) { null }
        clock.advance()
        assertEquals(DraftLanding.State.Ended("Couldn’t open that draft: Life did not answer in time."), resolver.state.value)
    }

    @Test fun aCardOutOfReachWaitsForReachThenOpensItsChat() = withScope { scope ->
        runBlocking {
            val read = FakeRead<NotifiedDraft?>()
            val clock = FakeClock()
            var why: String? = null
            val mai = NotifiedDraft.Chat("chat:whatsapp|mai", "Mai")
            val resolver = landing(scope, read, clock) { why }
            why = "Your Mac isn't answering"
            read.fail(LifeError.Unreachable)
            assertNull(resolver.end)
            why = null
            resolver.noteReach()
            read.give(mai)
            assertEquals(mai, resolver.end)

            val gone = landing(scope, read, FakeClock()) { null }
            read.give(null)
            assertEquals(NotifiedDraft.Card, gone.end)
        }
    }

    @Test fun notifiedDraftMapsPlainChatDraftWithChatRefToChatAndOthersToCard() {
        val opts = """[{"id":"send","label":"Send","outgoing":true}]"""
        val chatDraft = card(
            opts,
            more = """"draft":{"to":"Mai","channel":"whatsapp","text":"On my way"},"networkIdentity":{"chat":"mai@s.whatsapp.net"}""",
        )
        assertEquals(NotifiedDraft.Chat("chat:whatsapp|mai@s.whatsapp.net", "Mai"), NotifiedDraft.of(chatDraft))

        val mailDraft = card(
            opts,
            more = """"draft":{"to":"mai@example.test","from":"me@example.test","channel":"gmail","subject":"Hi","text":"Hello"},"networkIdentity":{"chat":"mai@example.test"}""",
        )
        assertEquals(NotifiedDraft.Card, NotifiedDraft.of(mailDraft))

        val noChat = card(opts, more = """"draft":{"to":"Mai","channel":"whatsapp","text":"Hi"}""")
        assertEquals(NotifiedDraft.Card, NotifiedDraft.of(noChat))
    }
}
