package com.ericedouard.life

import com.ericedouard.life.maclink.LifePairing
import com.ericedouard.life.maclink.MacLinkAddress
import com.ericedouard.life.maclink.PairLink
import com.ericedouard.life.maclink.Pairing

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

class PairingTest {
    /** The cases the server, the iPhone and this app share (`fixtures/wire/pairing-links.json`): both halves and the
     * Mac link, as the iPhone's `PairLink` reads them. */
    @Test fun readsTheSharedLinks() {
        val cases = Json.parseToJsonElement(File("../../../fixtures/wire/pairing-links.json").readText()).jsonArray
        for (case in cases.map { it.jsonObject }) {
            val name = case["case"]!!.jsonPrimitive.content
            val link = PairLink.parse(case["link"]!!.jsonPrimitive.content)
            fun half(key: String) = case[key].takeUnless { it == null || it == JsonNull }?.jsonObject
            fun JsonObject.text(key: String) = this[key]!!.jsonPrimitive.content
            val macLink = half("macLink")?.let { MacLinkAddress(it.text("mac"), it.text("relay")) }
            assertEquals(name, half("pairing")?.let { Pairing(it.text("server"), "phone", macLink) }, link?.server)
            assertEquals(name, half("life")?.let { LifePairing(it.text("origin"), it.text("code"), it["phoneProof"]?.jsonPrimitive?.content, macLink) }, link?.life)
        }
    }
}
