package com.ericedouard.life.settings

import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.settings.phone.NewPhoneCode
import com.ericedouard.life.settings.phone.NewPhoneCodeHeld
import com.ericedouard.life.settings.phone.NewPhoneStage
import java.time.Instant
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/** The iPhone's `NewPhoneStageTests`. */
class NewPhoneTest {
    private val made = Instant.parse("2027-01-15T08:00:00Z")
    private val ends = made.plusSeconds(300)

    private fun stage(
        open: Instant? = null, locked: Instant? = null, used: Instant? = null, isRead: Boolean = true, hasAsked: Boolean = true,
        isShowing: Boolean = true, after: Long = 60,
    ) = NewPhoneStage.of(
        SettingsView(
            sections = emptyList(), settings = emptyList(), openPairingExpiresAt = open, lockedPairingExpiresAt = locked, usedPairingExpiresAt = used,
        ).takeIf { isRead },
        ends.takeIf { hasAsked }, isShowing, made.plusSeconds(after),
    )

    @Test fun theCodeShowsUntilItIsUsedOrEnds() {
        assertEquals(NewPhoneStage.Start, stage(hasAsked = false, isShowing = false))
        assertEquals(NewPhoneStage.Code, stage(open = ends))
        assertEquals(NewPhoneStage.Code, stage(isRead = false))
        assertEquals(NewPhoneStage.RanOut, stage(isRead = false, after = 300))
        assertEquals(NewPhoneStage.RanOut, stage(after = 300))
        assertEquals(NewPhoneStage.Paired, stage(used = ends))
        assertEquals(NewPhoneStage.Replaced, stage(open = ends.plusSeconds(30)))
        assertEquals(NewPhoneStage.WrongTries, stage(locked = ends))
    }

    @Test fun aCodeHiddenByLeavingTheAppIsAskedForAgainButItsUseIsStillSeen() {
        assertEquals(NewPhoneStage.Start, stage(open = ends, isShowing = false))
        assertEquals(NewPhoneStage.Paired, stage(used = ends, isShowing = false))
        // Another code's use says nothing of this one.
        assertEquals(NewPhoneStage.Code, stage(used = ends.minusSeconds(60)))
    }

    @Test fun aCodeMadeWhileHeLeftTheAppNeverShows() {
        // He is back before it came.
        val back = NewPhoneCodeHeld().asked().left().received("first")
        assertEquals(null, back.link)
        val again = back.asked().received("second")
        assertEquals("second", again.link)
        assertEquals(null, again.left().link)
    }

    @Test fun theCodeIsReadAndNeverPrinted() {
        val code = LifeAPI.json.decodeFromString<NewPhoneCode>("""{"expiresAt":"2027-01-15T08:05:00.000Z","link":"life://pair?code=made-up"}""")
        assertEquals(ends, code.expiresAt)
        assertEquals("life://pair?code=made-up", code.link)
        assertFalse("made-up" in code.toString())
    }

    @Test fun whatBecameOfTheCodesIsRead() {
        val view = SettingsView.of(
            LifeAPI.json.decodeFromString<JsonObject>(
                """{"sections":[],"settings":[],"usedPairingExpiresAt":"2027-01-15T08:05:00.000Z","openPairingExpiresAt":"not a date"}""",
            ),
        )
        assertEquals(ends, view.usedPairingExpiresAt)
        assertEquals(null, view.openPairingExpiresAt)
    }
}
