package com.ericedouard.life.pendant

import com.ericedouard.life.pendant.PendantPairing.Reason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The iPhone's cases (`PendantFreeingTests`). */
class PendantFreeingTest {
    @Test fun aLimitlessIsFreedByItsButtonOnlyAfterTheCostIsSaid() {
        assertEquals(PendantFreeing.Warn, PendantFreeing.Save.next(PendantKind.Limitless))
        assertTrue("erases" in PendantFreeing.Warn.lead("your iPhone"))
        assertEquals(PendantFreeing.Press, PendantFreeing.Warn.next(PendantKind.Limitless))
        assertNull(PendantFreeing.Press.next(PendantKind.Limitless))
        assertEquals(PendantFreeing.Press, PendantFreeing.StaysRed.next(PendantKind.Limitless))
    }

    /** An Omi keeps no tie to a phone: no button, no reset, nothing erased. */
    @Test fun anOmiIsNeverReset() {
        assertNull(PendantFreeing.Save.next(PendantKind.Omi))
        assertFalse(PendantFreeing.mayHelp(Reason.DidNotPair, PendantKind.Omi))
    }

    @Test fun freeingIsOfferedWhereAnotherPhoneMayHoldIt() {
        for (reason in listOf(Reason.NoneHeard, Reason.NothingAnswered, Reason.DidNotPair, Reason.NotBonded)) {
            assertTrue(PendantFreeing.mayHelp(reason, PendantKind.Limitless))
            assertTrue(PendantFreeing.mayHelp(reason, null))
        }
        for (reason in listOf(Reason.NotAllowed, Reason.BluetoothOff, Reason.TooOld("3.0.19"), null)) {
            assertFalse(PendantFreeing.mayHelp(reason, PendantKind.Limitless))
        }
    }
}
