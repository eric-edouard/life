package com.ericedouard.life.ui

import androidx.compose.ui.graphics.toArgb
import com.ericedouard.life.connector.LifeAPI
import kotlinx.serialization.json.float
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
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
    }

    @Test fun theDesignBasicsAreTheSharedOnes() {
        val shared = LifeAPI.json.parseToJsonElement(
            File("../../ios/LifeWire/Sources/LifeWire/Resources/design-basics.json").readText(),
        ).jsonObject
        for (basic in DesignBasic.entries) {
            val (default, min, max) = listOf("default", "min", "max").map { shared.getValue(basic.key).jsonObject.getValue(it).jsonPrimitive.float }
            assertEquals(basic.key, listOf(default, min, max), listOf(basic.default, basic.min, basic.max))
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
