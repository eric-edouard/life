package com.ericedouard.life.pictures

import android.content.Intent
import android.content.pm.ShortcutManager
import androidx.test.platform.app.InstrumentationRegistry
import com.ericedouard.life.pictures.Look.Dark
import com.ericedouard.life.pictures.Look.LargeText
import com.ericedouard.life.pictures.Look.Light
import com.ericedouard.life.pictures.Look.Wide
import com.ericedouard.life.pendant.Shortcuts
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Test

class ShellPictures : Pictures() {
    @Test fun notPaired() = picture("not-paired", "Life", "A phone paired with nothing yet: the way to pair.", life = { null }) { see("Pair with Life") }

    @Test fun pairing() = picture(
        "pairing", "Settings, pairing", "A valid pairing link was opened: which computer, and his yes before anything happens.",
        life = { null }, link = PAIRING_LINK,
    ) { see("Pair this phone") }

    @Test fun thread() = picture(
        "thread", "Life", "His thread: two asks answered, two cards, and his newest ask still being worked on.", Light, Dark, LargeText, Wide,
    ) { see(MadeUpDay.WORKING) }

    /** The launcher is another app's: the shortcuts are read back, and Ask Life opened as it opens it. */
    @Test fun ask() = picture("ask-from-the-icon", "Life", "Ask Life, from the app's icon held: his thread, the keyboard up.") {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        tap("Messaging")
        waitFor("the app's shortcuts") {
            context.getSystemService(ShortcutManager::class.java).dynamicShortcuts.map { "${it.shortLabel}" }.toSet() ==
                setOf("Ask Life")
        }
        context.startActivity(Shortcuts.ask(context).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        seeKeyboard()
    }

    @Test fun card() = picture("card", "A card", "A message Life drafted, whole, with its answers.", Light, Dark, LargeText) {
        see(MadeUpDay.WORKING)
        repeat(6) {
            if (has("Hi Inês")) return@repeat
            scrollUp()
        }
        see("Hi Inês")
    }

    @Test fun confirm() = picture("card-confirm", "A card", "Life checks it is him: It's me at the full width, Not me.", Light, Dark, LargeText, life = ::checking) {
        tap(CONFIRM)
        see("Not me")
    }

    @Test fun confirmWithoutALock() = picture("card-confirm-no-lock", "A card", "It's me on a phone with no screen lock: why nothing was sent, and the way to set one.", Light, Dark, LargeText, life = ::checking) {
        tap(CONFIRM)
        tap("It's me")
        see("Set a screen lock")
        scrollTo("Open security settings")
        check(answers.isEmpty()) { "It sent $answers" }
    }

    /** Android's settings open on his tap alone. Back with a lock set, the card no longer asks for one, and checks and sends nothing by itself. */
    @Test fun confirmAfterSettingALock() = picture("card-confirm-lock-set", "A card", "Back from Android's settings with a screen lock set: the card as it was.", life = ::checking) {
        backWithAScreenLock {}
    }

    @Test fun confirmAgainAfterSettingALock() = picture("card-confirm-lock-set-passed", "A card", "Back with a screen lock set, then It's me again and the PIN: nothing gone wrong.", life = ::checking) {
        backWithAScreenLock {
            tap("It's me")
            enterPin()
            waitFor("his answer") { answers.isNotEmpty() }
            check("\"ownerVerified\":true" in answers.single()) { answers.single() }
        }
    }

    private fun Walk.backWithAScreenLock(then: () -> Unit) {
        tap(CONFIRM)
        tap("It's me")
        tap("Open security settings")
        // Android's security page is Settings' own, or Safety Center's where the phone has it.
        waitForApp("com.android.settings", "com.google.android.permissioncontroller")
        see("Security")
        withScreenLock {
            back()
            waitForApp("com.ericedouard.life")
            waitFor("the card without its line") { has("It's me") && !has("Set a screen lock") && !has("Open security settings") }
            seeNoPrompt()
            check(answers.isEmpty()) { "It sent $answers" }
            then()
        }
    }

    /** Android's real prompt: it cannot be pictured, so what the computer got is checked. */
    @Test fun confirmWithTheScreenLock() = picture("card-confirm-cancelled", "A card", "It's me, then Android's prompt cancelled: why nothing was sent.", life = ::checking) {
        withScreenLock {
            tap(CONFIRM)
            tap("It's me")
            cancelPrompt()
            see("You cancelled")
            check(answers.isEmpty()) { "It sent $answers" }
        }
    }

    @Test fun confirmed() = picture("card-confirm-passed", "A card", "It's me, then the PIN in Android's prompt: the card with nothing gone wrong.", life = ::checking) {
        withScreenLock {
            tap(CONFIRM)
            tap("It's me")
            enterPin()
            waitFor("his answer") { answers.isNotEmpty() }
            check("\"ownerVerified\":true" in answers.single()) { answers.single() }
        }
    }

    @Test fun confirmOutOfReach() = picture("card-confirm-out-of-reach", "A card", "Out of reach: no It's me, and why.", life = ::checking) {
        see(CONFIRM)
        loseTheComputer()
        // The thread uncovered reads at once: no wait for its next half minute.
        tap("Messaging")
        tap("Life")
        see("Your computer isn’t answering")
        tap(CONFIRM)
        see("Confirming needs your computer.")
    }

    @Test fun outOfReach() = picture("out-of-reach", "Life", "The computer cannot be reached: the toast over the thread read last.", Light, Dark) {
        see(MadeUpDay.WORKING)
        loseTheComputer()
        // The thread uncovered reads at once: no wait for its next half minute.
        tap("Messaging")
        tap("Life")
        see("Your computer isn’t answering")
    }

    private fun checking(): MadeUpLife {
        val confirm = MadeUpDay.option("confirm", "It's me") + ("verifiesOwner" to JsonPrimitive(true))
        val card = MadeUpDay.card(
            "dec_made_up_confirm", "09:30", CONFIRM, "Is it you asking for the alarm code?", "Asked from the kitchen tablet.",
            options = listOf(JsonObject(confirm), MadeUpDay.option("decline", "Not me")), recommended = "confirm",
        )
        return MadeUpLife(mapOf(
            "read_life_conversation" to MadeUpDay.thread(listOf(card)),
            "answer_request_for_owner" to """{"ref":"dec_made_up_confirm","kind":"agent question"}""",
        ))
    }

    private companion object {
        const val CONFIRM = "Confirm it's you"
        /** Made up, and never followed past its question: nobody taps yes. */
        val PAIRING_LINK = "life://pair?life=http://127.0.0.1:4747&code=ABC234&phoneProof=${"p".repeat(43)}" +
            "&url=http://127.0.0.1:4747/voice&token=made-up-token-0001&mac=${"a".repeat(64)}&relay=https://relay.example"
    }
}
