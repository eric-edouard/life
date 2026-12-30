package com.ericedouard.life.messaging

import java.nio.file.Files
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.time.Instant
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class MessageVaultTest {
    internal class SyntheticKey : VaultKey {
        private var pair: KeyPair? = null
        override fun enroll() {
            if (pair != null) return
            pair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        }
        override fun recipient() = checkNotNull(pair).public
        override fun decryptor() = vaultDecryptor(checkNotNull(pair).private)
        override fun forget() { pair = null }
    }

    @Test fun assignments() {
        for (text in listOf("OTP: 123456", "Password: 123456", "forgot my password", "API key: a b", "Door code: 1234\nOTP: 5678",
            "Password: test;OTP:123456", "Card: 4111111111111111", "pin this message")) {
            assertNull(VaultMessage.assignment(text))
        }
        for (text in listOf("Password: violet42", "API_KEY=synthetic42", "Wi-Fi password: lilac!24", "Gate code: 4512")) {
            assertNotNull(VaultMessage.assignment(text)?.second)
        }
    }

    @Test fun interruptedPairingCleanup() = runBlocking {
        val root = Files.createTempDirectory("vault-cleanup").toFile()
        try {
            val old = SyntheticKey()
            val active = SyntheticKey()
            MessageVault(root, "first", old) { true }.enable()
            MessageVault(root, "second", active) { true }.enable()
            val unrelated = root.resolve("other").apply { mkdir() }
            MessageVault.sweep(root, "second") { old }
            MessageVault.sweep(root, "second") { error("must be idempotent") }
            assertTrue(runCatching { old.recipient() }.isFailure)
            assertNotNull(active.recipient())
            assertTrue(unrelated.isDirectory)
            MessageVault.sweep(root, null) { active }
            assertTrue(runCatching { active.recipient() }.isFailure)
        } finally {
            root.deleteRecursively()
        }
    }

    @Test fun lifecycle() = runBlocking {
        val root = Files.createTempDirectory("vault-test").toFile()
        val key = SyntheticKey()
        var allowed = true
        fun make(id: String) = MessageVault(root, id, key) { allowed }
        val message = ChatMessage("msg:whatsapp|whatsapp:test/1", "chat:whatsapp|test", Instant.EPOCH, text = "Password: syntheticviolet", cut = false)
        val chat = PageChat(ref = message.chat, name = "Test")
        fun page(item: ChatMessage = message, header: PageChat = chat) =
            ChatPageRead(header, listOf(item), null, null, true, ReadThrough())
        try {
            val vault = make("one")
            assertNull(vault.ticket())
            vault.enable()
            val ticket = checkNotNull(vault.ticket())
            vault.capture(page(), ticket)
            val row = vault.rows().single()
            val file = root.walk().single { it.extension == "sealed" }
            assertFalse(file.readText().contains("syntheticviolet"))
            assertFalse(file.readText().contains(message.id))
            val restarted = make("one")
            restarted.resume()
            val current = checkNotNull(restarted.ticket())
            val other = make("two")
            other.resume()
            assertNull(other.ticket())
            assertTrue(restarted.open(row) { page() }.value == "syntheticviolet")
            allowed = false
            var fetched = false
            assertTrue(runCatching { restarted.open(row) { fetched = true; page() } }.isFailure)
            assertFalse(fetched)
            allowed = true
            val change = page(message.copy(text = "Password: changed42"))
            for (refused in listOf(change, page(message.copy(hidden = true)), page(message.copy(deleted = ChatMessage.Deleted(Instant.EPOCH))),
                page(message.copy(unavailable = ChatMessage.Unavailable())), page(header = chat.copy(marks = ChatRow.Marks(hiddenInLife = true))),
                page(header = chat.copy(personNotify = PageChat.PersonNotify("person:test", hiddenInLife = true))))) {
                assertTrue(runCatching { restarted.open(row) { refused } }.isFailure)
                assertNull(VaultMessage.read(refused.messages.single(), refused)?.takeIf { refused !== change })
            }
            val bytes = file.readBytes()
            for (cut in listOf(true, null)) {
                val partial = page(message.copy(text = "Password: syntheticviolet  ", cut = cut))
                restarted.capture(partial, current)
                assertTrue(file.readBytes().contentEquals(bytes))
                assertTrue(runCatching { restarted.open(row) { partial } }.isFailure)
            }
            restarted.capture(change, current)
            assertEquals(1, restarted.rows().size)
            val phrase = page(message.copy(text = "Recovery phrase: alpha beta gamma delta one two three four five six seven eight"))
            restarted.capture(phrase, current)
            val ref = restarted.rows().single()
            assertEquals(VaultMessage.Kind.PhraseCopy, restarted.open(ref, preserve = true) { phrase }.kind)
            restarted.capture(phrase, current)
            assertEquals(VaultMessage.Kind.PhraseCopy, restarted.rows().single().kind)
            val copy = restarted.rows().single()
            val replacement = page(message.copy(text = "Recovery phrase: oak beta gamma delta one two three four five six seven eight",
                edited = ChatMessage.Edited(Instant.EPOCH.plusSeconds(1))))
            restarted.capture(replacement, current)
            assertTrue(runCatching { restarted.open(copy) { replacement } }.isFailure)
            val different = page(message.copy(text = "Private key: syntheticprivatekeysyntheticprivatekey"))
            assertTrue(runCatching { restarted.open(copy, preserve = true) { different } }.isFailure)
            val updated = restarted.open(copy, preserve = true) { replacement }
            assertTrue(updated.value?.startsWith("oak ") == true)
            assertTrue(restarted.open(copy) { replacement }.matches(updated))
            restarted.disable()
            restarted.enable()
            assertTrue(runCatching { restarted.capture(page(), current) }.isFailure)
            val before = restarted.rows().single()
            assertTrue(runCatching { restarted.open(before) { restarted.disable(); phrase } }.isFailure)
            key.forget()
            assertTrue(runCatching { restarted.enable() }.isFailure)
            assertTrue(file.exists())
            restarted.forget()
            assertFalse(file.exists())
        } finally {
            root.deleteRecursively()
        }
    }
}
