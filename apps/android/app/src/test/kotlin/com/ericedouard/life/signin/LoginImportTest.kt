package com.ericedouard.life.signin

import com.ericedouard.life.FakePreferences
import com.ericedouard.life.answers.OwnerCheck.Outcome
import com.ericedouard.life.answers.passed
import java.time.Instant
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
    @Test fun maskedAccountsAreDistinctWithinASite() {
        val entries = listOf("alex", "amy").map { ImportCandidate("example.test", "$it@example.test", "synthetic") }
        val labels = importAccountLabels(entries)
        assertEquals(2, labels.values.toSet().size)
        assertTrue(labels.values.all { it.startsWith("a•••@example.test · Account ") })
    }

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

    private fun transfer(vararg items: String) = LoginImport.parseTransfer("""{"version":{"major":1},"accounts":[{"items":[${items.joinToString()}]}]}""")

    private fun item(url: String, account: String?, password: String?, modified: Long? = null): String {
        fun field(name: String, value: String?) = value?.let { ",\"$name\":{\"fieldType\":\"string\",\"value\":\"$it\"}" }.orEmpty()
        return """{"title":"Made up"${modified?.let { ",\"modifiedAt\":$it" }.orEmpty()},"scope":{"urls":[$url]},
            "credentials":[{"type":"basic-auth"${field("username", account)}${field("password", password)}}]}"""
    }

    @Test fun aTransferKeepsOneLoginPerSiteAndLeavesTheRestBehind() {
        val parsed = transfer(
            item("\"https://shop.example.test/a\",\"https://shop.example.test/b\",\"pay.example.test\"", " sam@example.test ", " p w "),
            item("\"https://shop.example.test\"", "sam@example.test", "other"),
            item("\"http://plain.example.test\"", "sam", "x"),
            item("\"https://sam:secret@url.example.test\"", "sam", "x"),
            item("\"https://nopass.example.test\"", "sam", null),
            item("\"https://nouser.example.test\"", null, "x"),
            item("", "sam", "x"),
            """{"scope":{"urls":["https://key.example.test"]},"credentials":[{"type":"passkey","username":"sam"}]}""",
            """{"scope":{"androidApps":[{"bundleId":"test.example"}]},"credentials":[{"type":"basic-auth"}]}""",
        )!!
        assertEquals(listOf("shop.example.test|sam@example.test", "pay.example.test|sam@example.test"), parsed.candidates.map { it.id })
        assertEquals(" p w ", parsed.candidates[0].password)
        assertEquals(7, parsed.rejected)
        assertEquals(1, parsed.duplicates)
        assertFalse(parsed.toString().contains(" p w "))
    }

    // Payment companies' published test numbers.
    @Test fun aTransferKeepsItsCardsAndCountsWhatItLeaves() {
        fun card(number: String, expiry: String?) = """{"credentials":[{"type":"credit-card","number":{"value":"$number"},
            "fullName":{"value":"Sam"},"pin":{"value":"9999"},"verificationNumber":{"value":"123"}
            ${expiry?.let { ",\"expiryDate\":{\"value\":\"$it\"}" }.orEmpty()}}]}"""
        val visa = "4242424242424242"
        val parsed = transfer(card("4242 4242-4242 4242", "2031-04"), card(visa, "2031-04"), card(visa, "2020-01"), card(visa, null))!!
        assertEquals(listOf(visa), parsed.cards.map { it.number })
        assertEquals("123", parsed.cards.single().code)
        assertEquals(listOf(0, 2, 1), listOf(parsed.candidates.size, parsed.rejected, parsed.duplicates))
        assertFalse(parsed.toString().contains(visa))
    }

    @Test fun onlyACardThatCanPayIsACard() {
        val now = Instant.parse("2026-12-31T12:00:00Z")
        fun card(number: String = "4242424242424242", expiry: String = "2031-04", code: String? = "123") =
            PaymentCard.of(number, " Sam Made-Up ", expiry, code, now)
        assertEquals("Sam Made-Up", card()?.holder)
        assertEquals(null, card(code = "")!!.code)
        listOf("4242424242424241", "0000000000000000", "42424242", "٤٢٤٢٤٢٤٢٤٢٤٢٤٢٤٢").forEach { assertEquals(null, card(it)) }
        listOf("12", "12a").forEach { assertEquals(null, card(code = it)) }
        listOf("2026-11", "2031-13", "04/31", "").forEach { assertEquals(null, card(expiry = it)) }
        assertEquals("PaymentCard(Visa 4242)", card(expiry = "2026-12").toString())
        assertEquals(
            listOf("Mastercard", "Mastercard", "American Express", "Card"),
            listOf("5555555555554444", "2223003122003222", "378282246310005", "6011111111111117").map { card(it)?.face?.brand },
        )
    }

    @Test fun aTransferThatIsNotOneIsRefusedAndAHugeOneStops() {
        assertEquals(null, LoginImport.parseTransfer("not json"))
        assertEquals(null, LoginImport.parseTransfer("[]"))
        assertEquals(null, LoginImport.parseTransfer(" ".repeat(LoginImport.MAX_TRANSFER_CHARS + 1)))
        val many = transfer(*Array(LoginImport.MAX_ROWS + 1) { item("\"https://s$it.example.test\"", "sam", "x") })!!
        assertEquals(LoginImport.MAX_ROWS, many.candidates.size)
        assertTrue(many.truncated)
    }

    @Test fun itemEditsDoNotProveAPasswordChanged() = runBlocking {
        val shop = "\"https://shop.example.test\""
        fun kept(vararg items: String) = transfer(*items)!!.candidates.single().password
        java.io.File("../../../fixtures/vault-item-edits.tsv").forEachLine { row ->
            val (first, second, expected) = row.split('\t')
            assertEquals(expected, kept(item(shop, "sam", "first", first.toLong()), item(shop, "sam", "second", second.toLong())))
        }
        assertEquals("old", kept(item(shop, "sam", "old", 100), item(shop, "sam", "new", 200)))
        assertEquals("new", kept(item(shop, "sam", "new", 200), item(shop, "sam", "old", 100)))
        // A missing date proves nothing.
        assertEquals("first", kept(item(shop, "sam", "first"), item(shop, "sam", "dated", 200)))
        // Creation dates are item metadata too.
        val made = item(shop, "sam", "made", 300).replace("\"modifiedAt\":300", "\"modifiedAt\":null,\"creationAt\":300")
        assertEquals("old", kept(item(shop, "sam", "old", 100), made))

        suspend fun bring(password: String, at: Long?) = logins.importBatch(listOf(ImportCandidate("shop.example.test", "sam", password, at)))
        suspend fun held() = (logins.read(logins.list().single()) as SavedLogins.Read.Password).words
        assertEquals(1, bring("first", 100).saved)
        assertEquals(1, bring("undated", null).skipped)
        assertEquals(1, bring("older", 50).skipped)
        assertEquals("first", held())
        assertEquals(1, bring("newer", 200).updated)
        assertEquals("newer", held())
    }

    @Test fun importBatchUsesOnePromptStopsOnCancelAndReadsBackWithPerUseUnlock() = runBlocking {
        val batch = listOf(
            ImportCandidate("billing.example.test", "alex@example.test", "pass-1"),
            ImportCandidate("portal.example.test", "sam@example.test", "pass-2"),
            ImportCandidate("portal.example.test", "sam@example.test", "dup-pass"),
        )
        assertEquals(
            ImportBatchResult(saved = 2, updated = 0, skipped = 1, failed = 0),
            logins.importBatch(batch),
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

    @Test fun manualLoginValidatorAcceptsBareHostAndRefusesInsecureOrOversized() {
        val bare = LoginImport.login("accounts.shop.example", " sam@example.test ", "secret")
        assertEquals("accounts.shop.example", bare?.site)
        assertEquals("sam@example.test", bare?.account)
        assertEquals("secret", bare?.password)

        val ported = LoginImport.login("https://portal.example.test:8443/sign-in", "sam", "pw")
        assertEquals("portal.example.test:8443", ported?.site)

        // Reject http://, embedded user/password, blank fields, and > MAX_FIELD_CHARS.
        assertEquals(null, LoginImport.login("http://shop.example", "sam", "pw"))
        assertEquals(null, LoginImport.login("https://user:pass@shop.example", "sam", "pw"))
        assertEquals(null, LoginImport.login("user:pass@shop.example", "sam", "pw"))
        assertEquals(null, LoginImport.login("https://user@shop.example", "sam", "pw"))
        assertEquals(null, LoginImport.login("not a host", "sam", "pw"))
        assertEquals(null, LoginImport.login("shop.example", "   ", "pw"))
        assertEquals(null, LoginImport.login("shop.example", "sam", ""))
        val tooLong = "a".repeat(LoginImport.MAX_FIELD_CHARS + 1)
        assertEquals(null, LoginImport.login("https://$tooLong.example", "sam", "pw"))
        assertEquals(null, LoginImport.login("shop.example", tooLong, "pw"))
        assertEquals(null, LoginImport.login("shop.example", "sam", tooLong))
    }
}
