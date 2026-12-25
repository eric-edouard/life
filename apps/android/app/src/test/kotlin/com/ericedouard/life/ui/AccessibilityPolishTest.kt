package com.ericedouard.life.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure JVM tests for Order Q1 accessibility and font-scale helpers (`B211`, `B212`). */
class AccessibilityPolishTest {
    @Test fun touchTargetMinimumIs48Dp() {
        assertEquals(48, MIN_TOUCH_TARGET_DP)
    }

    @Test fun trailingRowsStackAtLargeFontScales() {
        assertFalse(shouldStackRow(fontScale = 1.0f, hasTrailing = true))
        assertFalse(shouldStackRow(fontScale = 1.29f, hasTrailing = true))
        assertTrue(shouldStackRow(fontScale = 1.3f, hasTrailing = true))
        assertTrue(shouldStackRow(fontScale = 2.0f, hasTrailing = true))
        assertFalse(shouldStackRow(fontScale = 2.0f, hasTrailing = false))
    }

    @Test fun tabFontScaleCapsAt150Percent() {
        assertEquals(1.0f, clampedTabFontScale(1.0f), 0.001f)
        assertEquals(1.3f, clampedTabFontScale(1.3f), 0.001f)
        assertEquals(1.5f, clampedTabFontScale(1.5f), 0.001f)
        assertEquals(1.5f, clampedTabFontScale(2.0f), 0.001f)
    }
}
