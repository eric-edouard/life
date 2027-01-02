package com.ericedouard.life.onboarding

import com.ericedouard.life.connector.AskedFrom
import com.ericedouard.life.thread.ThreadKit
import com.ericedouard.life.thread.ThreadKit.Companion.asked
import com.ericedouard.life.thread.ThreadKit.Companion.pageOf
import com.ericedouard.life.thread.ThreadKit.Companion.until
import org.junit.After
import com.ericedouard.life.thread.isInterviewing
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Life's first question, over the app's own thread and a made-up Life. */
class InterviewTest {
    private val kit = ThreadKit()
    private var kept = SetupRecord(isBegun = true)

    @After fun stop() = kit.close()

    /** On what the phone keeps: made again, it is the app restarted. */
    private fun setup() = Setup(emptyList(), { kept }, { kept = it }, { false })

    @Test fun itShowsOnlyOnceLifeSaidTheThreadIsEmpty() = kit.run { thread ->
        val setup = setup()
        assertFalse("nothing read yet", setup.isInterviewing(thread))
        kit.isAway = true
        thread.refresh()
        assertFalse("Life did not answer", setup.isInterviewing(thread))
        kit.isAway = false
        thread.refresh()
        assertTrue("Life says it is empty", setup.isInterviewing(thread))
        // The app started again out of reach: the empty page is the phone's own copy.
        kit.isAway = true
        val again = kit.model(this)
        again.refresh()
        assertNotNull(again.page)
        assertFalse("only the phone says so", setup().isInterviewing(again))
        kit.isAway = false
        kit.page = { pageOf(asked(1, "Hi", "Hello.")) }
        again.refresh()
        assertFalse("there is something in it", setup().isInterviewing(again))
    }

    @Test fun hisFirstAskEndsItForGood() {
        kit.script.add { reply(1, "Noted.") }
        kit.run { thread ->
            val setup = setup()
            thread.refresh()
            assertNull("no words, no ask", thread.ask(" ", AskedFrom(tab = INTERVIEW_TAB)))
            assertTrue(setup.isInterviewing(thread))
            assertNotNull(thread.ask("Ana, and the move", AskedFrom(tab = INTERVIEW_TAB)))
            assertFalse("at once, before Life answers", setup.isInterviewing(thread))
            setup.finishInterview()
            until("its answer") { !thread.isWorking }
        }
        staysAway()
    }

    @Test fun laterEndsItForGood() {
        kit.run { thread ->
            val setup = setup()
            thread.refresh()
            assertTrue(setup.isInterviewing(thread))
            setup.finishInterview()
            assertFalse(setup.isInterviewing(thread))
        }
        staysAway()
    }

    /** The app started again, on a thread Life says is empty. */
    private fun staysAway() = ThreadKit().use { fresh ->
        fresh.run { thread ->
            thread.refresh()
            assertTrue("it would show, had he not", Setup(emptyList(), { SetupRecord(isBegun = true) }, {}, { false }).isInterviewing(thread))
            assertFalse(setup().isInterviewing(thread))
        }
    }
}
