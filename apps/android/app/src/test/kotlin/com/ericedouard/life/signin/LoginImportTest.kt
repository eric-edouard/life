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
import org.junit.Test

class LoginImportTest {
    private val prefs = FakePreferences()
    private val key = MadeUpKey()
    private var hasLock = true
    private var outcome: Outcome = passed()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val logins = SavedLogins(prefs, key, { hasLock }, scope) { _, _ -> outcome }

    @After fun stop() = scope.cancel()

    @Test fun parseGooglePasswordCsvHandlesBomQuotesNewlinesAndRejectsUnsafeRows() {
        val csv = "\uFEFFname,url,username,password,note\n" +
            "Utility,https://billing.example.test:443/login,alex@example.test,\"pass,with\"\"quotes\nand-newline\",ok\n" +
            "Duplicate,HTTPS://BILLING.EXAMPLE.TEST/other,alex@example.test,other-pass,dup\n" +
            "HttpOnly,http://insecure.example.test/login,alex@example.test,pass,no\n" +
            "EmbeddedCreds,https://user:secret@billing.example.test/login,alex@example.test,pass,no\n" +
            "EmptyPass,https://empty.example.test/login,alex@example.test,,no\n" +
            "Ported,https://portal.example.test:8443/sign-in,sam@example.test,s3cr3t!,ok\n"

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
    }

    @Test fun importBatchRespectsConflictPolicyAndReportsExactCounts() = runBlocking {
        val initial = listOf(ImportCandidate("billing.example.test", "alex@example.test", "initial-pass"))
        assertEquals(ImportBatchResult(saved = 1, updated = 0, skipped = 0, failed = 0), logins.importBatch(initial))

        val batch = listOf(
            ImportCandidate("billing.example.test", "alex@example.test", "updated-pass"),
            ImportCandidate("portal.example.test", "sam@example.test", "new-pass"),
            ImportCandidate("portal.example.test", "sam@example.test", "dup-pass"),
        )
        assertEquals(
            ImportBatchResult(saved = 1, updated = 0, skipped = 2, failed = 0),
            logins.importBatch(batch, ImportConflictPolicy.KeepExisting),
        )
        assertEquals(
            ImportBatchResult(saved = 0, updated = 1, skipped = 0, failed = 0),
            logins.importBatch(listOf(batch[0]), ImportConflictPolicy.ReplaceExisting),
        )

        hasLock = false
        assertEquals(
            ImportBatchResult(saved = 0, updated = 0, skipped = 0, failed = 3),
            logins.importBatch(batch),
        )
    }
}
