package com.ericedouard.life.ui

import androidx.compose.ui.graphics.toArgb
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The app's copies of the shared look, held to where they are copied from. */
class LookTest {
    @Test fun theColoursAreTheBrands() {
        val tokens = File("../../../assets/brand/tokens.css").readText()
        fun token(name: String) = Regex("--$name: light-dark\\(#([0-9a-f]{6}), #([0-9a-f]{6})\\)").find(tokens)!!.groupValues.drop(1)
        val (light, dark) = Brand(dark = false) to Brand(dark = true)
        val copies = mapOf(
            "bg" to Brand::page, "fg" to Brand::ink, "muted" to Brand::muted,
            "flag" to Brand::flag, "ai" to Brand::ai, "ok" to Brand::ok,
        )
        copies.forEach { (name, colour) ->
            assertEquals(name, token(name), listOf(light, dark).map { "%06x".format(colour(it).toArgb() and 0xFFFFFF) })
        }
        assertEquals(listOf(token("card")[0], token("raised")[1]), listOf(light, dark).map { "%06x".format(it.card.toArgb() and 0xFFFFFF) })
        val hues = listOf("rose", "amber", "sand", "sage", "teal", "sky", "orchid", "silver").map { token("face-$it") }
        assertEquals(hues, light.faces.zip(dark.faces) { l, d -> listOf(l, d).map { "%06x".format(it.toArgb() and 0xFFFFFF) } })
    }

    @Test fun aFaceWithNoPictureShowsAnInitialNeverADigit() {
        assertEquals(listOf("M", "I", "É", null, null), listOf("Marc Delmas", "~ idris B.", "élodie", "+66 81 234 5678", "").map(::initialOf))
        assertTrue(listOf("Ben", "Cleo", "東京").all { hueOf(it, 8) in 0..7 })
    }

    @Test fun everyBasicThisAppDrawsIsOneOfTheSharedOnes() {
        assertEquals(17f, Design.builtIn[DesignBasic.AnswerSize])
        for (basic in DesignBasic.entries) {
            val shared = Design.definitions.getValue(basic.key)
            assertTrue(basic.key, Design.builtIn[basic] in shared.min!!..shared.max!!)
        }
    }

    @Test fun aServedLookIsTakenWholeOrNotAtAll() {
        val served = File("../../../fixtures/wire/life/read_design_catalog.json").readText()
        assertNotNull(Design.of(served))
        assertEquals(40f, Design.of(served.replace(Regex("\"answer.body.size\": ?\"17\""), "\"answer.body.size\":\"40\""))!![DesignBasic.AnswerSize])
        assertNull(Design.of(served.replace(Regex("\"answer.body.size\": ?\"17\""), "\"answer.body.size\":\"400\"")))
        assertNull(Design.of("""{"basics":{}}"""))
        assertNull(Design.of("not json"))
    }
}
