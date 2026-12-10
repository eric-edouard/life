package com.ericedouard.life

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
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
            assertEquals(name, half("pairing")?.let { Pairing(it.text("server"), it.text("token")) }, link?.server)
            assertEquals(name, half("life")?.let { LifePairing(it.text("origin"), it.text("code"), it["phoneProof"]?.jsonPrimitive?.content) }, link?.life)
            if ("macLink" in case) {
                assertEquals(name, half("macLink")?.let { MacLinkAddress(it.text("mac"), it.text("relay")) }, link?.macLink)
            }
        }
    }

    @Test fun reachesOnlyWhatItCanDirectly() {
        val mac = MacLinkAddress("ab".repeat(32), "https://relay.example./")
        assertNull(LifeTransport.refusal("https://life.example", null))
        assertNull(LifeTransport.refusal("https://life.example", mac))
        assertNull(LifeTransport.refusal("http://127.0.0.1:46300", null))
        // The Mac's own loopback, reached over iroh on the iPhone: said, never tried.
        assertNotNull(LifeTransport.refusal("http://127.0.0.1:46200", mac))
        assertNotNull(LifeTransport.refusal("http://life.example", mac))
    }
}
