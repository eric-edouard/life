package com.ericedouard.life.signin

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.passed
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LoginImportTest {
    private val prefs = FakePreferences()
    private val key = MadeUpKey()
    private var hasLock = true
    private var outcome: Outcome = passed()
    private val asked = mutableListOf<String>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val logins = SavedLogins(prefs, key, { hasLock }, scope) { reason, _ ->
        asked += reason
        outcome
    }

    @After fun stop() = scope.cancel()

    @Test fun parseGooglePasswordCsvHandlesBomCrlfQuotesAndRejectsMalformedInput() {
        val csv = "\uFEFFname,url,username,password,note\r\n" +
            "Utility,https://billing.example.test:443/login,alex@example.test,\"pass,with\"\"quotes\nand-newline\",ok\r\n" +
            "Duplicate,HTTPS://BILLING.EXAMPLE.TEST/other,alex@example.test,other-pass,dup\r\n" +
            "HttpOnly,http://insecure.example.test/login,alex@example.test,pass,no\r\n" +
            "EmbeddedCreds,https://user:secret@billing.example.test/login,alex@example.test,pass,no\r\n" +
            "EmptyPass,https://empty.example.test/login,alex@example.test,,no\r\n" +
            "Ported,https://portal.example.test:8443/sign-in,sam@example.test,s3cr3t!,ok\r\n"

        val parsed = LoginImport.parseGooglePasswordCsv(csv.toByteArray())
        assertFalse(parsed.truncated)
        assertEquals(1, parsed.duplicates)
        assertEquals(3, parsed.rejected)
        assertEquals(2, parsed.candidates.size)
        assertEquals("billing.example.test", parsed.candidates[0].site)
        assertEquals("alex@example.test", parsed.candidates[0].account)
        assertEquals("pass,with\"quotes\nand-newline", parsed.candidates[0].password)
        assertEquals("portal.example.test:8443", parsed.candidates[1].site)
        assertEquals("s3cr3t!", parsed.candidates[1].password)
        assertFalse(parsed.candidates[0].toString().contains("quotes"))

        // Invalid UTF-8 bytes must be rejected whole, never silently corrupted into U+FFFD.
        val latin1 = byteArrayOf(0x6E, 0x61, 0x6D, 0x65, 0x2C, 0x75, 0x72, 0x6C, 0xFF.toByte())
        val badUtf8 = LoginImport.parseGooglePasswordCsv(latin1)
        assertTrue(badUtf8.candidates.isEmpty())
        assertEquals(1, badUtf8.rejected)

        // Unclosed quote at EOF must be rejected rather than swallowing subsequent rows.
        val unclosed = "name,url,username,password\r\n" +
            "Good,https://good.example.test/,a@example.test,okpass\r\n" +
            "Broken,https://broken.example.test/,b@example.test,\"never-closed\r\n" +
            "Swallowed,https://next.example.test/,c@example.test,secret\r\n"
        val badQuote = LoginImport.parseGooglePasswordCsv(unclosed.toByteArray())
        assertEquals(1, badQuote.candidates.size)
        assertEquals("good.example.test", badQuote.candidates[0].site)
        assertEquals(1, badQuote.rejected)
    }

    @Test fun importBatchUsesOnePromptStopsOnCancelAndReadsBackWithPerUseUnlock() = runBlocking {
        val batch = listOf(
            ImportCandidate("billing.example.test", "alex@example.test", "pass-1"),
            ImportCandidate("portal.example.test", "sam@example.test", "pass-2"),
            ImportCandidate("portal.example.test", "sam@example.test", "dup-pass"),
        )
        assertEquals(
            ImportBatchResult(saved = 2, updated = 0, skipped = 1, failed = 0),
            logins.importBatch(batch, ImportConflictPolicy.KeepExisting),
        )
        // Entire multi-login batch used exactly ONE biometric prompt.
        assertEquals(1, asked.size)

        // Each read still prompts individually and decrypts accurately.
        val saved = logins.list()
        assertEquals(2, saved.size)
        assertEquals("pass-1", (logins.read(saved[0]) as SavedLogins.Read.Password).words)
        assertEquals("pass-2", (logins.read(saved[1]) as SavedLogins.Read.Password).words)
        assertEquals(3, asked.size)

        // Cancel stops immediately with zero further prompts and leaves existing logins intact.
        asked.clear()
        outcome = Outcome.NotPassed("Cancelled")
        assertEquals(
            ImportBatchResult(saved = 0, updated = 0, skipped = 0, failed = 2),
            logins.importBatch(
                listOf(
                    ImportCandidate("new1.example.test", "a@example.test", "p1"),
                    ImportCandidate("new2.example.test", "b@example.test", "p2"),
                ),
            ),
        )
        assertEquals(1, asked.size)
        assertEquals(2, logins.list().size)
    }
}
