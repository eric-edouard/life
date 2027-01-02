package com.ericedouard.life.messaging

import com.ericedouard.life.connector.parseCodeSaves

import com.ericedouard.life.connector.CodeSaves

import com.ericedouard.life.connector.LifeError
import java.nio.file.Files
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.time.Instant
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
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

    @Test fun visitExpiresAndCloses() = runBlocking {
        var time = 0L
        var approvals = 0
        val visit = VaultSession.Visit({ time }) { approvals++; true }
        assertTrue(visit.approve(false))
        time = 29_999
        assertTrue(visit.approve(false))
        assertEquals(1, approvals)
        time++
        assertFalse(visit.active())
        assertTrue(visit.approve(false))
        assertTrue(visit.approve(true))
        assertEquals(3, approvals)
        visit.close()
        assertFalse(visit.active())
    }

    @Test fun recovery() {
        // Same authenticated record as the Apple test, including its exact combining sequence.
        val recovery = VaultRecovery.from("BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc")
        check(recovery.identity == "8692bdb85f550590305eaba93c76e24a761f98d62924d98e16b5dd354d654fdd")
        val bytes = java.util.Base64.getDecoder().decode("CQkJCQkJCQkJCQkJXKft8JzK4wzTBfFLj43NvrjMEJpTgJasVdoj1aFbMFj/x4SrgyYIKl3QzXcwDpC9Gzr/+G7gyz0RTS21N2JYtF1NuyKrTYXNvMLzVs+I94ZqhrlyiSvmyxzTI+N9vS8Dz/C2X0h/pytUpOVhDo4pc4k0OU2r6InRWu7UmzyFLbSJcpyfNa0=")
        // Produced by VaultRecovery.seal on Apple using the synthetic recovery code above.
        val apple = VaultRecovery.Record("a096d76a3874428b89cedd6d5e01b653", java.util.Base64.getDecoder().decode("K6uIyKOQwoHZLyPNIPWvrGSbw932Ct9fQFhC07/WIV8WwlTy+TnBNBRhQduSj00TYPozrq3NoE0rxoKjzkmd4WZbUpUFOc0c/X6gNk2TpZmt+aJTE8r1nj0Lu7nCxjSGUKasx55EE0NdtgbyHyISFhZHFki43fIM2ltJooarNLPb5jQtdYUGImcFQiLdOCuG0MXeQJxq4Qj9xEr+EbFBuXtbI8veYtR3Kz4XoHIS02KbmmpTQ3jTfF4KKeZk19JK8IQ0Wu6rsgXbj+3D4+/oCjST/6A="))
        val wifi = recovery.restore(apple)
        assertTrue(wifi.message.value == "synthetic802" && wifi.message.kind == VaultMessage.Kind.Wifi)
        assertEquals(123000L, wifi.verified.toEpochMilli())
        val id = "a".repeat(32)
        val record = VaultRecovery.Record(id, bytes)
        val opened = recovery.restore(record)
        assertTrue(opened.message.value == "a\u0301b\u0301")
        assertEquals(456L, opened.verified.toEpochMilli())
        assertEquals(123L, opened.message.at.toEpochMilli())
        assertTrue(runCatching { VaultRecovery().restore(record) }.isFailure)
        assertTrue(runCatching { VaultRecovery.from("") }.isFailure)
        assertTrue(runCatching { VaultRecovery.from("B".repeat(43)) }.isFailure)
        assertTrue(runCatching { recovery.restore(VaultRecovery.Record("b".repeat(32), bytes)) }.isFailure)
        // Authenticated, but a reference, an empty value, or a different chat network.
        for (encoded in listOf(
            "P1Vcp2tjG01XwSIfIx4ELEKUjbfMCuuNtad6yBYEm0fsny8lV/1DWzrEo/naSL2QDEk3/9bp44bD33uvSZ82JBTh1C8/2EyCoxymQygbGOyR+tqrpjNltGo5GmYVAHzifDLtpoWCYPjxG7ANKJP7xmU9qrsS/EqBM7CWI34GAz0yERaOjM5AlnkZ+eNpjZEYCZIUCIuAZEVbvoPA9w==",
            "3VnbNMZR5u2IaBjad2QimAna0YitxJhOHn8YN2QOCjokB/YF0nXcgfZsEicCUriwrevNUYQe0Nmb5f/AiJgGqvWxZLezGPbfYGbOJHHV8QWRybmt8QZtg1QgrNHmRcEK62kZ+yMv1c5S5rbDrGx0n2zK8rzGp+9wry411tylARC0ltcakGqgax6CzU4=",
            "bNyx6TD7mso9ia6wD9HxKA2x2M23DhLPy1XuRg11cHiAIrx2cwE+YnNIZqnBxKQVLiVmAo+ZceCyNUM7Z4YwZ+Lc9rOBzGhCAe8u0mW2SsTMmUgkxO8/c6TfUEi38nsRdKQHr8QybnuA82Emq/2sj4ql8WZL7JJLaoQQILVgnYM6ZAO+gaAVtUzoO77I5pDaLo659g==",
        )) {
            val invalid = VaultRecovery.Record(id, java.util.Base64.getDecoder().decode(encoded))
            assertTrue(runCatching { recovery.restore(invalid) }.isFailure)
        }
        val tampered = bytes.clone().apply { this[13] = (this[13].toInt() xor 1).toByte() }
        for (bad in listOf(tampered, bytes.copyOf(bytes.size - 1), ByteArray(65537))) {
            assertTrue(runCatching { recovery.restore(VaultRecovery.Record(id, bad)) }.isFailure)
        }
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
        val chat = PageChat(merged = listOf(PageChat.Member(message.chat, ChatRow.Newest(message.id, message.at))), name = "Test", personNotify = PageChat.PersonNotify("person:test"))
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
            var current = checkNotNull(restarted.ticket())
            val other = make("two")
            other.resume()
            assertNull(other.ticket())
            val offline = restarted.open(row) { throw LifeError.Unreachable }
            assertNotNull(offline.offlineVerified)
            assertEquals("syntheticviolet", offline.message.value)
            val shown = restarted.open(row) { page() }
            assertTrue(shown.message.value == "syntheticviolet")
            assertNull(shown.prepared)
            val recovery = VaultRecovery()
            val recipient = VaultRecovery.from(recovery.code)
            val record = checkNotNull(restarted.open(row, recovery) { page() }.prepared)
            val restored = recipient.restore(record)
            assertTrue(restored.message.value == "syntheticviolet")
            assertTrue(restored.verified > restored.message.at)
            assertFalse(record.sealed.decodeToString().contains("syntheticviolet"))
            allowed = false
            var fetched = false
            assertTrue(runCatching { restarted.open(row) { fetched = true; page() } }.isFailure)
            assertTrue(runCatching { restarted.open(row, recovery) { fetched = true; page() } }.isFailure)
            assertFalse(fetched)
            allowed = true
            val keyPage = page(message.copy(text = "Private key: syntheticprivatekeysyntheticprivatekey"))
            other.enable()
            other.capture(keyPage, checkNotNull(other.ticket()))
            val keySave = other.open(other.rows().single(), recovery) { keyPage }
            assertEquals(VaultMessage.Kind.KeyCopy, recipient.restore(checkNotNull(keySave.prepared)).message.kind)
            val token = page(message.copy(text = "API key: synthetictoken"))
            assertTrue(runCatching { restarted.open(row, recovery) { token } }.isFailure)
            val change = page(message.copy(text = "Password: changed42"))
            assertTrue(restarted.rows().isEmpty())
            restarted.capture(page(), current)
            restarted.open(row, recovery) { change }
            val edited = restarted.rows().single()
            assertEquals("changed42", restarted.open(edited) { throw LifeError.Failed("Gateway", 502) }.message.value)
            assertTrue(runCatching { restarted.open(edited) { throw LifeError.Failed("Denied", 403) } }.isFailure)
            assertTrue(runCatching { restarted.open(edited) { throw LifeError.Refused("no chat Messaging lists holds this message.") } }.isFailure)
            assertTrue(restarted.rows().isEmpty())
            for (refused in listOf(change, page(message.copy(hidden = true)), page(message.copy(deleted = ChatMessage.Deleted(Instant.EPOCH))),
                page(message.copy(unavailable = ChatMessage.Unavailable())), page(header = chat.copy(marks = ChatRow.Marks(hiddenInLife = true))),
                page(header = chat.copy(personNotify = PageChat.PersonNotify("person:test", hiddenInLife = true))))) {
                restarted.capture(page(), current)
                assertTrue(runCatching { restarted.open(row) { refused } }.isFailure)
                restarted.capture(page(), current)
                if (refused !== change) assertTrue(runCatching { restarted.open(row, recovery) { refused } }.isFailure)
                assertNull(VaultMessage.read(refused.messages.single(), refused)?.takeIf { refused !== change })
            }
            restarted.capture(page(), current)
            restarted.invalidate(setOf("person:test"))
            assertTrue(runCatching { restarted.capture(page(), current) }.isFailure)
            current = checkNotNull(restarted.ticket())
            assertTrue(restarted.rows().isEmpty())
            assertTrue(runCatching { restarted.open(row) { throw LifeError.Unreachable } }.isFailure)
            assertEquals("syntheticviolet", recipient.restore(record).message.value)
            for (cut in listOf(true, null)) {
                val partial = page(message.copy(text = "Password: syntheticviolet  ", cut = cut))
                restarted.capture(page(), current)
                restarted.capture(partial, current)
                assertFalse(file.exists())
                restarted.capture(page(), current)
                assertTrue(runCatching { restarted.open(row, recovery) { partial } }.isFailure)
                assertFalse(file.exists())
                restarted.capture(page(), current)
                assertTrue(runCatching { restarted.open(row) { partial } }.isFailure)
            }
            restarted.capture(change, current)
            assertEquals(1, restarted.rows().size)
            val phrase = page(message.copy(text = "Recovery phrase: alpha beta gamma delta one two three four five six seven eight"))
            restarted.capture(phrase, current)
            val ref = restarted.rows().single()
            val reference = restarted.open(ref) { phrase }
            assertTrue(runCatching { recovery.seal(reference.message, Instant.now()) }.isFailure)
            val saved = restarted.open(ref, recovery) { phrase }
            assertEquals(VaultMessage.Kind.PhraseCopy, saved.message.kind)
            assertTrue(recipient.restore(checkNotNull(saved.prepared)).message.matches(saved.message))
            restarted.capture(phrase, current)
            assertEquals(VaultMessage.Kind.PhraseReference, restarted.rows().single().kind)
            val copy = restarted.rows().single()
            val replacement = page(message.copy(text = "Recovery phrase: oak beta gamma delta one two three four five six seven eight",
                edited = ChatMessage.Edited(Instant.EPOCH.plusSeconds(1))))
            restarted.capture(replacement, current)
            assertNull(restarted.open(copy) { replacement }.message.value)
            val different = page(message.copy(text = "Private key: syntheticprivatekeysyntheticprivatekey"))
            assertTrue(runCatching { restarted.open(copy, preserve = recovery) { different } }.isFailure)
            val updated = restarted.open(copy, preserve = recovery) { replacement }
            assertTrue(updated.message.value?.startsWith("oak ") == true)
            assertNull(restarted.open(copy) { replacement }.message.value)
            assertTrue(recipient.restore(checkNotNull(updated.prepared)).message.matches(updated.message))
            restarted.disable()
            restarted.enable()
            assertTrue(runCatching { restarted.capture(page(), current) }.isFailure)
            val before = restarted.rows().single()
            assertTrue(runCatching { restarted.open(before, recovery) { restarted.disable(); phrase } }.isFailure)
            key.forget()
            assertTrue(runCatching { restarted.enable() }.isFailure)
            assertTrue(file.exists())
            restarted.forget()
            assertFalse(file.exists())
        } finally {
            root.deleteRecursively()
        }
    }

    @Test fun copiesAfterLostReply() = runBlocking {
        val root = Files.createTempDirectory("vault-copies").toFile()
        try {
            val device = SyntheticKey()
            val file = root.resolve("copies")
            val recovery = VaultRecovery()
            VaultCopies.enroll(VaultRecovery(), device, file)
            val copies = VaultCopies.enroll(recovery, device, file)
            val message = VaultMessage("msg:whatsapp|whatsapp:test/1", "chat:whatsapp|test", Instant.EPOCH,
                null, null, VaultMessage.Kind.Password, "syntheticviolet")
            val record = recovery.seal(message, Instant.now())
            copies.prepare(record, null, recovery)
            val lost = runCatching {
                copies.sync(file, recovery, { null }) { change ->
                    assertEquals(record.toCodeSaveRecord(), change.save)
                    throw LifeError.Unreachable
                }
            }
            assertSame(LifeError.Unreachable, lost.exceptionOrNull())
            assertFalse(file.readText().contains("syntheticviolet"))
            assertFalse(file.readText().contains(recovery.code))
            val restarted = VaultCopies.read(file)
            assertTrue(runCatching { restarted.unlock(SyntheticKey().apply { enroll() }) }.isFailure)
            val unlocked = restarted.unlock(device)
            val sent = record.toCodeSaveRecord()
            assertEquals(sent, restarted.reconcile(null, unlocked).single().save)
            assertNotNull(restarted.pending)
            assertTrue(restarted.saves.records.isEmpty())
            val host = CodeSaves(recovery.identity, listOf(sent), emptyList())
            val firstSave = VaultCopies.read(file)
            firstSave.remove(record.id)
            assertTrue(firstSave.reconcile(host, unlocked).isEmpty())
            assertEquals(host.records, firstSave.saves.records)
            assertFalse(firstSave.canAdopt(sameComputer = true))
            restarted.sync(file, unlocked, { host }) { fail("Unexpected retry") }
            assertNull(restarted.pending)
            assertEquals(sent, restarted.reconcile(null, unlocked).single().save)
            val replacementSave = recovery.seal(message, Instant.now())
            val committed = CodeSaves(recovery.identity, listOf(replacementSave.toCodeSaveRecord()), listOf(record.id))
            val racing = VaultCopies.read(file)
            racing.prepare(replacementSave, record.id, recovery)
            val dropped = runCatching {
                racing.sync(file, recovery, { host }) { change ->
                    assertEquals(replacementSave.toCodeSaveRecord(), change.save)
                    assertNull(change.unlessCommitted)
                    assertFalse(Json.encodeToString(change).contains("unlessCommitted"))
                    throw LifeError.Unreachable
                }
            }
            assertSame(LifeError.Unreachable, dropped.exceptionOrNull())
            racing.remove(replacementSave.id)
            racing.write(file)
            val cancelled = VaultCopies.read(file)
            assertFalse(cancelled.canAdopt(sameComputer = true))
            assertTrue(cancelled.reconcile(committed, recovery).isEmpty())
            assertEquals(committed.records, cancelled.saves.records)
            assertNull(cancelled.cancelling)
            var reply = host
            racing.sync(file, recovery, { reply }) { change ->
                assertNull(change.save)
                assertEquals(replacementSave.id, change.remove)
                assertEquals(true, change.unlessCommitted)
                assertTrue(Json.encodeToString(change).contains("\"unlessCommitted\":true"))
                reply = committed
                throw LifeError.Failed("Encrypted save not confirmed", 409)
            }
            assertEquals(committed.records, racing.saves.records)
            assertNull(racing.cancelling)
            reply = host
            val cancelledFirst = VaultCopies.enroll(recovery, device, root.resolve("cancel"))
            cancelledFirst.reconcile(host, recovery)
            cancelledFirst.prepare(replacementSave, record.id, recovery)
            cancelledFirst.remove(replacementSave.id)
            cancelledFirst.sync(root.resolve("cancel"), recovery, { reply }) { change ->
                assertEquals(true, change.unlessCommitted)
                assertEquals(replacementSave.id, change.remove)
                reply = CodeSaves(recovery.identity, host.records, listOf(replacementSave.id))
            }
            assertEquals(host.records, cancelledFirst.saves.records)
            assertNull(cancelledFirst.cancelling)
            val replacement = VaultRecovery.from(recovery.code)
            val other = VaultCopies.enroll(replacement, SyntheticKey(), root.resolve("other"))
            assertTrue(runCatching { other.reconcile(host, VaultRecovery()) }.isFailure)
            assertTrue(other.reconcile(host, replacement).isEmpty())
            assertTrue(replacement.restore(other.saves.records.single().decoded()).message.matches(message))
            assertNull(parseCodeSaves("null"))
            assertTrue(runCatching { parseCodeSaves("broken") }.isFailure)
            val vault = MessageVault(root, "test", device) { true }
            val label = vault.row(message, null)
            restarted.labels = mapOf(sent.id to label)
            restarted.write(file)
            assertFalse(file.readText().contains(message.id))
            assertFalse(file.readText().contains("syntheticviolet"))
            assertEquals(label, VaultCopies.read(file).labels[sent.id])
            val items = listOf(OwnerCodes.Item(label, sent))
            assertEquals(items, OwnerCodes.matching("password", items))
            assertTrue(OwnerCodes.matching("syntheticviolet", items).isEmpty())
            assertEquals(items, OwnerCodes.cited("[source](life:${message.id})", items, vault::identifier))
            assertTrue(OwnerCodes.cited("life:${message.id}", items, vault::identifier).isEmpty())
            val stale = VaultCopies.read(file)
            val retry = VaultCopies.read(file)
            val full = recovery.seal(message, Instant.now())
            retry.prepare(full, null, recovery)
            val error = runCatching {
                retry.sync(file, recovery, { host }) { throw LifeError.Failed("Encrypted saves are full", 413) }
            }.exceptionOrNull()
            assertEquals(413, (error as LifeError.Failed).status)
            assertEquals(listOf(sent), retry.saves.records)
            retry.remove(sent.id)
            retry.remove(full.id)
            assertTrue(retry.labels.isEmpty())
            assertNull(retry.pending)
            val pending = recovery.seal(message, Instant.now())
            val newer = recovery.seal(message, Instant.now()).toCodeSaveRecord()
            stale.prepare(pending, record.id, recovery)
            val latest = CodeSaves(recovery.identity, listOf(newer), listOf(record.id))
            assertTrue(stale.reconcile(latest, recovery).isEmpty())
            assertEquals(listOf(newer), stale.saves.records)
            assertEquals(pending.id, stale.pending?.save?.id)
            stale.remove(newer.id)
            stale.remove(pending.id)
            assertNull(stale.pending)
            assertEquals(setOf(newer.id, pending.id), stale.reconcile(latest, recovery).mapNotNull { it.remove }.toSet())
            other.remove(record.id)
            val removed = root.resolve("other")
            assertSame(LifeError.Unreachable, runCatching {
                other.sync(removed, replacement, { throw LifeError.Unreachable }) { fail("Unexpected send") }
            }.exceptionOrNull())
            val afterRestart = VaultCopies.read(removed)
            assertTrue(afterRestart.saves.records.isEmpty())
            assertTrue(record.id in afterRestart.saves.deleted)
            assertEquals(record.id, other.reconcile(host, replacement).single().remove)
            assertTrue(restarted.reconcile(other.saves, unlocked).isEmpty())
            assertTrue(restarted.saves.records.isEmpty())
        } finally {
            root.deleteRecursively()
        }
    }
}
