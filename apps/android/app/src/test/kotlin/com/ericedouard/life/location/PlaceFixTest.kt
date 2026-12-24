package com.ericedouard.life.location

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PlaceFixTest {
    @get:Rule val folder = TemporaryFolder()

    private fun fix(at: Long) = checkNotNull(PlaceFix.of(20f, 52.5, 13.4, at))

    @Test fun aVagueFixIsNone() {
        assertNull(PlaceFix.of(null, 52.5, 13.4, 0))
        assertNull(PlaceFix.of(100.5f, 52.5, 13.4, 0))
        assertEquals(PlaceFix(100.0, 52.5, 13.4, "1970-01-01T00:00:01Z"), PlaceFix.of(100f, 52.5, 13.4, 1_000))
    }

    @Test fun aFixWaitsUntilItIsSentAndOnlyThatOneGoes() {
        val file = File(folder.root, "fixes")
        val fixes = FixStore(file)
        assertEquals(emptyList<PlaceFix>(), fixes.waiting())
        fixes.add(fix(1))
        fixes.add(fix(2))
        val sent = fixes.waiting()
        // Taken while the others were on their way.
        fixes.add(fix(3))
        fixes.sent(sent)
        // The app made again reads the same.
        assertEquals(listOf(fix(3)), FixStore(file).waiting())
        fixes.sent(fixes.waiting())
        assertEquals(emptyList<PlaceFix>(), fixes.waiting())
    }

    /** Location ended for this phone: nothing waits, and a fix still on its way is not kept. */
    @Test fun nothingIsKeptOnceLocationEnded() {
        val file = File(folder.root, "fixes")
        val fixes = FixStore(file)
        fixes.add(fix(1))
        // A rewrite the app was killed in.
        File("${file.path}.next").writeText("left")
        fixes.clear()
        assertEquals(emptyList<PlaceFix>(), FixStore(file).waiting())
        assertEquals(emptyList<String>(), folder.root.list()?.toList())
        fixes.add(fix(2)) { false }
        assertEquals(emptyList<PlaceFix>(), fixes.waiting())
    }

    @Test fun aWriteCutShortCostsOnlyItsOwnFix() {
        val file = File(folder.root, "fixes")
        val fixes = FixStore(file)
        fixes.add(fix(1))
        file.appendText("\n{\"accuracyM\":20.0,\"lat")
        fixes.add(fix(2))
        assertEquals(listOf(fix(1), fix(2)), fixes.waiting())
    }
}
