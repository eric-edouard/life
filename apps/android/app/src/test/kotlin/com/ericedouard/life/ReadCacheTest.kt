package com.ericedouard.life

import com.ericedouard.life.connector.ReadCache

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ReadCacheTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun onlyThePairingHeldNowIsReadWrittenOrKept() {
        var held: String? = "one"
        val cache = ReadCache(folder.root) { held }
        cache.write("one", "thread", "first")
        cache.write("one", "thread", "second")
        assertEquals("second", cache.read("one", "thread"))
        held = "two"
        // An answer of the last pairing that lands late.
        cache.write("one", "thread", "late")
        assertNull(cache.read("one", "thread"))
        cache.dropOthers()
        cache.write("two", "thread", "new")
        assertEquals(listOf("two"), folder.root.list()!!.toList())
        held = null
        cache.dropOthers()
        assertEquals(emptyList<String>(), folder.root.list()!!.toList())
    }

    /** A Keystore that fails for a moment is not "no pairing": what was kept is there when it answers. */
    @Test fun aPairingThatCannotBeReadNowLosesNothing() {
        var held: String? = "one"
        var isUnread = false
        val cache = ReadCache(folder.root, isUnread = { isUnread }) { held }
        cache.write("one", "thread", "first")
        held = null
        isUnread = true
        cache.dropOthers()
        assertNull(cache.read("one", "thread"))
        held = "one"
        isUnread = false
        cache.dropOthers()
        assertEquals("first", cache.read("one", "thread"))
    }
}
