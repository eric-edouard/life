package com.ericedouard.life.settings

import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.text.input.KeyboardType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.ericedouard.life.settings.networks.ChatSignal
import com.ericedouard.life.settings.networks.ChatSignals
import com.ericedouard.life.settings.networks.MissedRefusals
import com.ericedouard.life.settings.networks.NetworkReach
import com.ericedouard.life.settings.networks.NetworksModel
import com.ericedouard.life.settings.networks.ReceiptSign
import com.ericedouard.life.settings.networks.SeenSignals
import com.ericedouard.life.settings.networks.SignInStep
import com.ericedouard.life.settings.networks.signInFieldInput

/** Pure JVM tests covering M8c (B157 `ReceiptSignTests.swift` port + B239 sign-in autofill hints). */
class ReadReceiptsAndOtpTest {
    private fun reach(
        source: String = "imessage",
        label: String = "iMessage",
        takesRead: Boolean,
        takesTyping: Boolean,
    ) = NetworkReach(
        source = source,
        label = label,
        state = NetworkReach.State.Ready,
        takes = ChatSignals(readReceipts = takesRead, typing = takesTyping),
    )

    /** B157 — Ported from `ReceiptSignTests.swift:eachNetworkSaysReadItsOwnWay`. */
    @Test fun eachNetworkSaysReadItsOwnWay() {
        assertEquals(ReceiptSign.Ticks(2, isLit = false), ReceiptSign.of("whatsapp", isRead = false))
        assertEquals(ReceiptSign.Ticks(2, isLit = true), ReceiptSign.of("whatsapp", isRead = true))
        assertEquals(ReceiptSign.Ticks(1, isLit = false), ReceiptSign.of("telegram", isRead = false))
        assertEquals(ReceiptSign.Ticks(2, isLit = false), ReceiptSign.of("telegram", isRead = true))
        assertEquals(ReceiptSign.Words("Delivered"), ReceiptSign.of("imessage", isRead = false))
        assertEquals(ReceiptSign.Words("Read 14:02"), ReceiptSign.of("imessage", isRead = true))
        assertEquals(ReceiptSign.Words("Delivered"), ReceiptSign.of("messenger", isRead = false))
        assertEquals(ReceiptSign.Words("Seen"), ReceiptSign.of("messenger", isRead = true))
        assertEquals(ReceiptSign.Nothing, ReceiptSign.of("instagram", isRead = false))
        assertEquals(ReceiptSign.Words("Seen"), ReceiptSign.of("instagram", isRead = true))
        assertEquals(ReceiptSign.Nothing, ReceiptSign.of("linkedin", isRead = false))
        assertEquals(ReceiptSign.Words("Seen"), ReceiptSign.of("linkedin", isRead = true))
        assertEquals(ReceiptSign.Nothing, ReceiptSign.of("line", isRead = false))
        assertEquals(ReceiptSign.Words("Read"), ReceiptSign.of("newer", isRead = true))
    }

    /** B157 — Ported from `ReceiptSignTests.swift:onlyWhatANetworkTakesIsSeen`. */
    @Test fun onlyWhatANetworkTakesIsSeen() {
        val both = SeenSignals(reach(takesRead = true, takesTyping = true)) { true }
        assertEquals(true, both.read)
        assertEquals(true, both.typing)

        val one = SeenSignals(reach(takesRead = false, takesTyping = true)) { true }
        assertEquals(true, one.typing)
        assertEquals(false, one.read)
        assertEquals(
            "In iMessage, people don’t see that you read, and see that you type.",
            one.spoken("iMessage"),
        )

        val off = SeenSignals(reach(takesRead = true, takesTyping = true)) { false }
        assertEquals(false, off.read)
        assertEquals(false, off.typing)
        assertEquals(
            "In iMessage, people don’t see that you read, and don’t see that you type.",
            off.spoken("iMessage"),
        )
    }

    /** B157 — Unknown state after a lost save + failed refresh never claims privacy ("don't see" / off). */
    @Test fun unknownPrivacyStateNeverAppearsOff() {
        val unknown = SeenSignals(reach("whatsapp", label = "WhatsApp", takesRead = true, takesTyping = true)) { null }
        assertNull(unknown.read)
        assertNull(unknown.typing)
        assertEquals(
            "In WhatsApp, people may or may not see that you read, and may or may not see that you type.",
            unknown.spoken("WhatsApp"),
        )

        val readUnknownTypingOff = SeenSignals(reach("whatsapp", label = "WhatsApp", takesRead = true, takesTyping = false)) { null }
        assertNull(readUnknownTypingOff.read)
        assertEquals(false, readUnknownTypingOff.typing)
        assertEquals(
            "In WhatsApp, people may or may not see that you read, and don’t see that you type.",
            readUnknownTypingOff.spoken("WhatsApp"),
        )
    }

    /** B157 — Per-(network, signal) refusals stay isolated and surface in `MissedRefusals` when viewing another app. */
    @Test fun signalRefusalsAreIsolatedPerNetworkAndSignal() {
        val model = NetworksModel(api = { null }, scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined))
        model.setSignalRefusal("whatsapp", ChatSignal.ReadReceipts, "Not saved.")
        assertEquals("Not saved.", model.signalRefusal("whatsapp", ChatSignal.ReadReceipts))
        assertNull(model.signalRefusal("whatsapp", ChatSignal.Typing))
        assertNull(model.signalRefusal("telegram", ChatSignal.ReadReceipts))

        val networks = listOf(
            reach("whatsapp", label = "WhatsApp", takesRead = true, takesTyping = true),
            reach("telegram", label = "Telegram", takesRead = true, takesTyping = true),
        )
        assertEquals(emptyList<String>(), MissedRefusals.lines(networks, shown = "whatsapp", refusal = model::signalRefusal))
        assertEquals(
            listOf("WhatsApp read receipts. Not saved."),
            MissedRefusals.lines(networks, shown = "telegram", refusal = model::signalRefusal),
        )
    }

    /** B157 — Ported from `ReceiptSignTests.swift:aRefusedSwitchIsSaidWhateverAppIsShown`. */
    @Test fun aRefusedSwitchIsSaidWhateverAppIsShown() {
        val networks = listOf(
            reach("whatsapp", label = "WhatsApp", takesRead = true, takesTyping = true),
            reach("imessage", label = "iMessage", takesRead = true, takesTyping = false),
        )
        fun lines(shown: String): List<String> = MissedRefusals.lines(networks, shown = shown) { source, signal ->
            if ((source == "whatsapp") == (signal == ChatSignal.ReadReceipts)) "Not saved: Life did not answer." else null
        }

        assertEquals(
            listOf(
                "WhatsApp read receipts. Not saved: Life did not answer.",
                "iMessage typing. Not saved: Life did not answer.",
            ),
            lines("imessage"),
        )
        assertEquals(
            listOf("iMessage typing. Not saved: Life did not answer."),
            lines("whatsapp"),
        )
    }

    /** B157 — ChatSignal maps each signal to its exact settings key and takes flag. */
    @Test fun chatSignalsMapToSettingKeysAndTakes() {
        assertEquals("messaging.readReceipts", ChatSignal.ReadReceipts.settingKey)
        assertEquals("messaging.typing", ChatSignal.Typing.settingKey)
        val wa = reach("whatsapp", label = "WhatsApp", takesRead = true, takesTyping = false)
        assertTrue(ChatSignal.ReadReceipts.isTakenBy(wa))
        assertFalse(ChatSignal.Typing.isTakenBy(wa))
    }

    /** B239 — Field kind inference matches Swift `NetworkSignIn.swift:171-185`, including `phone*` prefix fallback. */
    @Test fun signInFieldKindMatchesSwiftIncludingPhonePrefix() {
        assertEquals(SignInStep.Field.Kind.Secret, SignInStep.Field("pw", "Password", type = "password").kind)
        assertEquals(SignInStep.Field.Kind.Secret, SignInStep.Field("password", "Password", type = "text").kind)
        assertEquals(SignInStep.Field.Kind.Secret, SignInStep.Field("secret", "Secret").kind)
        assertEquals(SignInStep.Field.Kind.Email, SignInStep.Field("user", "Email", type = "email").kind)
        assertEquals(SignInStep.Field.Kind.Email, SignInStep.Field("email", "Email").kind)
        assertEquals(SignInStep.Field.Kind.Phone, SignInStep.Field("num", "Phone", type = "phone_number").kind)
        assertEquals(SignInStep.Field.Kind.Phone, SignInStep.Field("phone", "Phone").kind)
        assertEquals(SignInStep.Field.Kind.Phone, SignInStep.Field("phoneNumber", "Phone number").kind)
        assertEquals(SignInStep.Field.Kind.Code, SignInStep.Field("otp", "Code", type = "2fa_code").kind)
        assertEquals(SignInStep.Field.Kind.Code, SignInStep.Field("phone_code", "Code", type = "2fa_code").kind)
        assertEquals(SignInStep.Field.Kind.Code, SignInStep.Field("2fa_code", "Code").kind)
        assertEquals(SignInStep.Field.Kind.Text, SignInStep.Field("username", "Handle").kind)
    }

    /** B239 — Keyboard type and Android autofill ContentType match `SignInField.swift`. */
    @Test fun signInFieldInputMapsAutofillHintsAndKeyboards() {
        assertEquals(KeyboardType.Password to ContentType.Password, signInFieldInput(SignInStep.Field.Kind.Secret))
        assertEquals(KeyboardType.Email to ContentType.EmailAddress, signInFieldInput(SignInStep.Field.Kind.Email))
        assertEquals(KeyboardType.Phone to ContentType.PhoneNumber, signInFieldInput(SignInStep.Field.Kind.Phone))
        assertEquals(KeyboardType.Ascii to ContentType.SmsOtpCode, signInFieldInput(SignInStep.Field.Kind.Code))
        val (textKeyboard, textHint) = signInFieldInput(SignInStep.Field.Kind.Text)
        assertEquals(KeyboardType.Text, textKeyboard)
        assertNull(textHint)
    }
}
