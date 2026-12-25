package com.ericedouard.life.ui

import androidx.compose.animation.core.SnapSpec
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI

class MotionTest {
    @Test fun motionTokensMatchDesignParameters() {
        assertEquals(300, Motion.Standard.durationMillis)
        assertTrue(Motion.Rise.dampingRatio in 0.8f..0.95f)
        assertTrue(Motion.React.dampingRatio < Motion.Rise.dampingRatio)
        assertTrue(Motion.Toast.dampingRatio in 0.75f..0.9f)
        assertTrue(Motion.PillPress.stiffness > Motion.Toast.stiffness)
    }

    @Test fun finiteSpecReturnsSnapUnderReducedMotion() {
        assertSame(Motion.Toast, Motion.finiteSpec(Motion.Toast, reducedMotion = false))
        assertTrue(Motion.finiteSpec(Motion.Toast, reducedMotion = true) is SnapSpec<*>)
    }

    @Test fun springPressHelpersRespectReducedMotion() {
        assertEquals(0.94f, Motion.pressScale(pressed = true, reducedMotion = false), 0.0001f)
        assertEquals(1f, Motion.pressScale(pressed = false, reducedMotion = false), 0.0001f)
        assertEquals(1f, Motion.pressScale(pressed = true, reducedMotion = true), 0.0001f)
        assertEquals(0.86f, Motion.pressAlpha(pressed = true), 0.0001f)
        assertEquals(1f, Motion.pressAlpha(pressed = false), 0.0001f)
    }

    @Test fun typingDotWavePeaksInOrderAndStaysBounded() {
        assertEquals(1f, Motion.typingDotWave(phase = 0.25f, index = 0), 0.001f)
        assertEquals(1f, Motion.typingDotWave(phase = 0.45f, index = 1), 0.001f)
        assertEquals(1f, Motion.typingDotWave(phase = 0.65f, index = 2), 0.001f)
        assertEquals(0f, Motion.typingDotWave(phase = 0.75f, index = 0), 0.001f)
        for (i in 0..2) {
            for (step in 0..20) {
                val v = Motion.typingDotWave(step / 20f, i)
                assertTrue("typingDotWave($step, $i) out of range: $v", v in 0f..1f)
            }
        }
    }

    @Test fun heyLifeBarFractionIsSymmetricAndStaticUnderReducedMotion() {
        val staticBars = (0..4).map { Motion.heyLifeBarFraction(it, phaseRadians = 1.2f, reducedMotion = true) }
        val staticBarsOtherPhase = (0..4).map { Motion.heyLifeBarFraction(it, phaseRadians = 4.7f, reducedMotion = true) }
        assertEquals(staticBars, staticBarsOtherPhase)
        assertEquals(staticBars[0], staticBars[4], 0.0001f)
        assertEquals(staticBars[1], staticBars[3], 0.0001f)
        assertTrue(staticBars[2] > staticBars[1] && staticBars[1] > staticBars[0])

        for (i in 0..4) {
            val v = Motion.heyLifeBarFraction(i, phaseRadians = (PI / 2).toFloat(), reducedMotion = false)
            assertTrue("heyLifeBarFraction($i) out of range: $v", v in 0.15f..1f)
        }
    }
}
