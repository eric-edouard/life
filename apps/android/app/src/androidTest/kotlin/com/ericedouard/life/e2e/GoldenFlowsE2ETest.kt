package com.ericedouard.life.e2e

import android.app.KeyguardManager
import android.content.Intent
import android.graphics.Rect
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.ericedouard.life.messaging.KeystoreVaultKey
import com.ericedouard.life.messaging.openRecord
import com.ericedouard.life.messaging.sealRecord
import com.ericedouard.life.messaging.vaultDecryptor
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.util.UUID
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import androidx.core.net.toUri
import androidx.lifecycle.ViewModelProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.SearchCondition
import androidx.test.uiautomator.Searchable
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import com.ericedouard.life.App
import com.ericedouard.life.MainActivity
import com.ericedouard.life.Store
import com.ericedouard.life.onboarding.SetupPage
import com.ericedouard.life.onboarding.SetupRecord
import com.ericedouard.life.onboarding.SetupWalkCursor
import com.ericedouard.life.pairing.Half
import com.ericedouard.life.pictures.MadeUpDay
import com.ericedouard.life.pictures.MadeUpLife
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import java.util.regex.Pattern

/**
 * Deterministic, zero-LLM behavioral E2E suite covering core mobile Golden Flows against [MadeUpLife]:
 * onboarding/pairing, Ask Life with citations, unified Messaging single-send drafts, Matters, Agent delegation, and Privacy settings.
 */
@RunWith(AndroidJUnit4::class)
class GoldenFlowsE2ETest {
    init {
        check(Build.HARDWARE == "ranchu") { "GoldenFlowsE2ETest runs on an emulator only, never on someone's phone." }
    }

    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(instrumentation)
    private val context = instrumentation.targetContext

    @Before fun prepareEmulator() {
        device.wakeUp()
        for (command in listOf(
            "wm dismiss-keyguard",
            "settings put global hide_error_dialogs 1",
            "settings put secure anr_show_background 0",
            "settings put global window_animation_scale 0",
            "settings put global transition_animation_scale 0",
            "settings put global animator_duration_scale 0",
        )) device.executeShellCommand(command)
        dismissSystemDialogs()
    }

    /** A fresh managed emulator can exercise the provider, but cannot approve an owner prompt. */
    @Test fun vaultRequiresDeviceAuthentication() {
        check(!context.getSystemService(KeyguardManager::class.java).isDeviceSecure)
        val scope = UUID.randomUUID().toString()
        val control = "vault-test.$scope"
        val owner = KeystoreVaultKey(scope)
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        try {
            KeyPairGenerator.getInstance("RSA", "AndroidKeyStore").apply {
                initialize(
                    KeyGenParameterSpec.Builder(control, KeyProperties.PURPOSE_DECRYPT)
                        .setKeySize(2048)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
                        .setDigests(KeyProperties.DIGEST_SHA256)
                        .build(),
                )
            }.generateKeyPair()
            val proof = ByteArray(32).also { java.security.SecureRandom().nextBytes(it) }
            val sealed = store.getCertificate(control).publicKey.sealRecord(proof)
            val opened = vaultDecryptor(store.getKey(control, null) as PrivateKey).openRecord(sealed)
            assertTrue(MessageDigest.isEqual(proof, opened))
            val failure = runCatching { owner.enroll() }.exceptionOrNull()
            assertTrue(generateSequence(failure) { it.cause }.any {
                it is IllegalStateException || it is java.security.InvalidAlgorithmParameterException
            })
            assertFalse(store.containsAlias("life.vault.$scope"))
        } finally {
            owner.forget()
            store.deleteEntry(control)
        }
    }

    /** Golden flow `onboarding-phone`: unpaired prompt, Day setup walk defer, and persisted resume on relaunch. */
    @Test fun onboardingPairingDeferAndResume() {
        launch(life = null, setup = SetupRecord(), cursor = SetupWalkCursor())
        see("Pair with Life")
        tap("Pair with Life")
        see("Pair with your computer")
        see("Scan the code")

        withSetup("power" to "needed", "backup" to "needed").use { life ->
            launch(life = life, setup = SetupRecord(isBegun = true, isOpen = true), cursor = SetupWalkCursor(laterPages = listOf(SetupPage.Health.id)))
            see("Let’s switch on your day")
            see("Continue")
            waitUntil("settings and integrations loaded") {
                val model = Store.of(context).settingsModel
                model.view != null && model.integrations != null
            }

            tap("Continue")
            tap("Allow notifications")
            denyFirstRequest()
            see("No alerts for now")
            assertFalse("declining must not allow alerts", NotificationManagerCompat.from(context).areNotificationsEnabled())
            assertFalse(device.hasObject(By.text("Allow notifications")))
            tap("Go on")
            see("Allow location")

            tap("Not now")
            see("Do you wear a pendant?")

            val persisted = Store.of(context).setup.cursor
            assertTrue("declined alerts stay off for this walk", SetupPage.Notifications.id in persisted.laterPages)
            assertTrue("deferred location should be recorded", SetupPage.Place.id in persisted.laterPages)
            assertEquals("walk cursor should advance to pendant", SetupPage.Pendant.id, persisted.page)

            // Relaunch without resetting pairing or SetupStore to verify resume skips intro and deferred step.
            relaunch()
            see("Do you wear a pendant?")
            assertFalse("resumed walk must not return to intro", device.hasObject(By.textContains("Let’s switch on your day")))
            assertFalse("resumed walk must not revisit deferred step", device.hasObject(By.textContains("Allow location")))
        }
    }

    /** Golden flow `core-question`: send a question in the Life thread and verify cited answer + source open. */
    @Test fun askLifeRendersCitedAnswer() {
        val thread = MadeUpDay.thread(
            listOf(
                MadeUpDay.turn(
                    1, "07:52", "What’s on today?",
                    "Lunch with Inês at Café Moinho at 13:00.",
                ),
            ),
        )
        val reply = """{"kind":"reply","entry":2,"text":"Marta Lindqvist scheduled the boiler technician for Friday between 9 and 11.\n\n[What Marta wrote](life:note:boiler-visit)","refs":["life:note:boiler-visit"]}"""
        MadeUpLife(
            mapOf(
                "read_life_conversation" to thread,
                "ask_life" to reply,
                "fetch note:boiler-visit" to "Marta, Note, 16 Dec\nFriday between 9 and 11 works for the boiler visit.",
            ),
        ).use { life ->
            launch(life = life)
            see("Café Moinho")

            write("When is the boiler visit?")
            tapIcon("Send")

            see("When is the boiler visit?")
            see("boiler technician")
            see("What Marta wrote")

            tap("What Marta wrote")
            see("Friday between 9 and 11 works")
        }
    }

    /** Golden flow `thread-catch-up`: what Life said while the app was away waits behind the pill, which goes back to where it starts;
     * read once, it is read for good. */
    @Test fun whatLifeSaidWhileAwayIsCaughtUpOn() {
        val before = MadeUpDay.turn(1, "07:52", "What’s on today?", "Lunch with Inês at 13:00.")
        val week = "Here is your whole week.\n\n" + (1..30).joinToString("\n\n") { "Item $it: a made-up plan, long enough to take a line or two on a phone." } + "\n\nThat is all."
        val says = ConcurrentHashMap(
            mapOf("read_life_conversation" to MadeUpDay.thread(listOf(before)), "read_agent_work" to agentWorkFixture()),
        )
        MadeUpLife(says).use { life ->
            launch(life = life)
            see("Lunch with Inês")
            // Seen, and kept as read.
            waitUntil("initial read recorded") { currentReadThrough() != null }
            val beforeRead = currentReadThrough()!!

            device.pressHome()
            says["read_life_conversation"] = MadeUpDay.thread(listOf(before, MadeUpDay.turn(2, "09:00", "And the week?", week)))
            relaunch()
            see("That is all.")
            see("1 new message")
            // Over the field, and what his agents are on up in the session pill: neither covers the other.
            val news = find(By.text("1 new message"), "1 new message").visibleBounds
            assertTrue("the pill stands clear of the field", news.bottom <= find(By.clazz("android.widget.EditText"), "the field").visibleBounds.top)
            assertTrue("his agents stand at the top", find(By.descEndsWith("2 agents working"), "2 agents working").visibleBounds.bottom < news.top)
            // Away with the pill up: nothing is read meanwhile.
            device.pressHome()
            Thread.sleep(1_500)
            relaunch()
            tap("1 new message")
            see("Here is your whole week.")
            waitUntilGone(By.text("1 new message"))
            // Wait for ThreadScreen's 600ms reading-dwell to persist readThrough before relaunching.
            waitUntil("catch-up read recorded") { currentReadThrough()?.isAfter(beforeRead) == true }

            relaunch()
            see("That is all.")
            assertFalse("read once, read for good", device.hasObject(By.text("1 new message")))

            // He reads far up when Life says more: the arrow says so and takes him to it.
            repeat(3) {
                device.swipe(device.displayWidth * 3 / 4, device.displayHeight * 3 / 10, device.displayWidth * 3 / 4, device.displayHeight * 7 / 10, 20)
                device.waitForIdle()
            }
            find(By.desc("Scroll to bottom"), "the arrow")
            says["read_life_conversation"] = MadeUpDay.thread(
                listOf(before, MadeUpDay.turn(2, "09:00", "And the week?", week), MadeUpDay.turn(3, "09:30", "", "The parcel came.")),
            )
            instrumentation.runOnMainSync { resumedApp()!!.refresh() }
            see("1 new message")
            assertFalse("nothing moved under him", device.hasObject(By.textContains("The parcel came.")))
            tap("1 new message")
            see("The parcel came.")
            waitUntilGone(By.text("1 new message"))
        }
    }

    @Test fun multiSelectSomethingElseAnswersWithoutTicks() {
        val question = MadeUpDay.card(
            "dec_paint", "09:55", "Pick colours", "Which colours?", "",
            options = listOf(MadeUpDay.option("red", "Red"), MadeUpDay.option("blue", "Blue")),
            recommended = "red",
            more = buildJsonObject { put("multiSelect", true) },
        )
        MadeUpLife(mapOf("read_life_conversation" to MadeUpDay.thread(listOf(question)))).use { life ->
            launch(life = life)
            scrollTo("Something else")
            tap("Something else")
            write("Green instead")
            tapIcon("Send")
            waitUntil("card answer") { life.answers.isNotEmpty() }
            val answer = life.answers.single()
            assertTrue("dec_paint" in answer && "Green instead" in answer)
            assertTrue("\"red\"" !in answer && "\"blue\"" !in answer)
            waitUntilGone(By.desc("Back to the answers"))
        }
    }

    /** Golden flow `core-reply`: switch to Messaging, verify incoming chat + DraftCard, tap Send once, assert single send. */
    @Test fun messagingDraftSendsOnce() {
        MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_chat_list" to MadeUpLife.fixture("read_chat_list_draft_send")!!,
                "read_messaging_chat_page" to MadeUpLife.fixture("read_messaging_chat_page_draft")!!
                    .replace("\"state\": \"unknown\"", "\"state\": \"ready\"")
                    .replace(
                        "\"onMessage\": \"whatsapp:33600000001@s.whatsapp.net/2\",",
                        "\"onMessage\": \"whatsapp:33600000001@s.whatsapp.net/2\", \"quoted\": {\"sender\": \"Ben\", \"text\": \"See you at dinner at 8\"},",
                    ),
                "answer_request_for_owner" to MadeUpLife.fixture("answer_request_for_owner_sent")!!,
            ),
        ).use { life ->
            launch(life = life)
            tap("Messaging")
            see("Ben")
            see("Draft: Perfect, see you there")

            tapRow("Ben")
            see("See you at dinner at 8")
            see("Perfect, see you there")
            see("Send")

            tap("Send")
            waitUntil("single send recorded") { life.answers.isNotEmpty() }
            waitUntilGone(By.text("Send"))

            assertEquals("Send must dispatch exactly one answer_request_for_owner call", 1, life.answers.size)
            val sent = life.answers.single()
            assertTrue("sent payload should reference draft request", "dec_000000000001" in sent)
            assertTrue("sent payload should choose send option", "\"send\"" in sent)
        }
    }

    /** Regression: the date line came after his bubble, and everything over it moved as the message took its place. */
    @Test fun aSentMessageLandsWhereItsBubbleStood() {
        val page = Json.parseToJsonElement(
            MadeUpLife.fixture("read_messaging_chat_page")!!.replace("\"state\": \"unknown\"", "\"state\": \"ready\""),
        ).jsonObject
        val messages = page.getValue("messages").jsonArray
        fun pageWith(messages: List<JsonElement>) = JsonObject(page + ("messages" to JsonArray(messages))).toString()
        val before = JsonObject(
            messages.first().jsonObject + mapOf("kind" to JsonPrimitive("text"), "text" to JsonPrimitive("Dinner at 8?"), "sticker" to JsonNull),
        )
        val says = ConcurrentHashMap(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_chat_list" to MadeUpLife.fixture("read_chat_list_draft_send")!!,
                "read_messaging_chat_page" to pageWith(listOf(before)),
                "submit_request_for_owner" to MadeUpLife.fixture("submit_request_for_owner_typed")!!,
                "answer_request_for_owner" to MadeUpLife.fixture("answer_request_for_owner_sent")!!,
            ),
        )
        MadeUpLife(says).use { life ->
            launch(life = life)
            tap("Messaging")
            tapRow("Ben")
            see("Dinner at 8?")
            write("On my way")
            tapIcon("Send")
            see("Today ")
            waitUntil("the send answered") { life.answers.isNotEmpty() }
            val bubble = By.desc("Sent: On my way")
            find(bubble, "his sent bubble")
            device.waitForIdle()
            fun top(words: String) = find(By.textContains(words), words).visibleBounds.top
            val stood = listOf(top("Dinner at 8?"), top("Today "))

            val mine = JsonObject(
                before + mapOf(
                    "id" to JsonPrimitive("msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/9"), "at" to JsonPrimitive(Instant.now().toString()),
                    "fromMe" to JsonPrimitive(true), "sender" to JsonNull, "text" to JsonPrimitive("On my way"),
                    "sentByCard" to JsonPrimitive("dec_000000000001"), "delivery" to JsonPrimitive("sent"),
                ),
            )
            says["read_messaging_chat_page"] = pageWith(listOf(mine, before))
            life.tell(MadeUpLife.fixture("events_poll_chat_changed_reread")!!)
            waitUntilGone(bubble)
            see("On my way")
            device.waitForIdle()
            assertEquals("nothing over it moves", stood, listOf(top("Dinner at 8?"), top("Today ")))
        }
    }

    /** Golden flow `core-promise`: open a Matter surface and assert briefing, open requests, and History render. */
    @Test fun matterSurfaceRendersBriefingAndHistory() {
        MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread(
                    listOf(
                        MadeUpDay.turn(2, "08:31", "Who helps with this?", "Them:\n```life:pictures\n[\"life:person:avery\"]\n```"),
                        MOVERS_CARD,
                        LIFT_TIMES_CARD,
                    ),
                ),
                "fetch person:avery/now" to """{"ref":"person:avery","name":"Avery Lind","kind":"person","line":"your friend, in Lisbon","open":[{"id":"matter_aaaaaaaaaaaa","name":"$PIANO_NAME"}]}""",
                "read_matter" to PIANO_MATTER,
            ),
        ).use { life ->
            launch(life = life)
            tapIcon("Avery Lind")
            tap(PIANO_NAME)

            see("One call and one yes")
            see("Needs you")
            see("Also open")

            scrollTo("History")
            tap("History")
            see("Lift booked")
        }
    }

    /** Golden flow `core-delegate`: the session pill holds his agents: closed their count, open each one, and a tap opens its matter. */
    @Test fun agentDelegationRendersWorkCard() {
        MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_agent_work" to agentWorkFixture(),
            ),
        ).use { life ->
            launch(life = life)
            tapSpokenEnd("2 agents working")

            find(By.desc("More model settings"), "More model settings")
            see("Car for Saturday")
            see("Comparing the last two quotes")
            see("Step 4 of 5")
            see("Subtask")
            see("Gym membership")

            device.pressBack()
            tapSpokenEnd("2 agents working")
            see("Gym membership")

            // The link to his agents, from another tab with a page left over the thread: both go, and the pill stands open.
            tapRow("Car for Saturday")
            waitUntilGone(By.text("Gym membership"))
            follow("life://open?screen=messaging")
            follow("life://open?screen=agent-work")
            see("Gym membership")
            find(By.desc("More model settings"), "More model settings")
        }
    }

    /** Golden flow `safety-privacy`: open Settings Privacy controls and assert data-source hiding guard renders. */
    @Test fun settingsPrivacyControlsRenderState() {
        MadeUpLife().use { life ->
            launch(life = life, link = "life://open?screen=settings/privacy")
            see("Memory stored here")

            click(By.descStartsWith("Data sources:"), "Data sources")
            see("WhatsApp")

            tap("WhatsApp")
            see("Hidden from memory")

            tap("Hidden from memory")
            see("Hide WhatsApp from memory?")
        }
    }

    /** A5: floating pills fade out while an open call card's answers sit under them and return when scrolled clear. */
    @Test fun floatingPillsLeaveCallCardAnswersFree() {
        val above = (1..3).map { i ->
            MadeUpDay.turn(
                i, "08:${(10 + i).toString().padStart(2, '0')}",
                "Earlier check $i?",
                "Earlier answer $i with enough detail to give the thread real height above the call card.",
            )
        }
        val callCard = MadeUpDay.card(
            ref = "dec_call_bikes",
            at = "08:20",
            title = "Call North Pier Bikes",
            question = "Confirm the rear wheel is ready before Friday?",
            context = "Nora dropped off the touring bike on Tuesday and asked whether the rear wheel is trued and ready.\n\n" +
                "FULL_CONTEXT_ONLY_ON_PAGE: Ask them to leave the spare spokes and receipt in the pannier bag.",
            options = listOf(
                MadeUpDay.option("called", "Called"),
                MadeUpDay.option("no_answer", "No answer"),
            ),
            recommended = "called",
            more = buildJsonObject {
                put("group", JsonPrimitive("agent question"))
                put(
                    "needs",
                    JsonArray(
                        listOf(
                            buildJsonObject {
                                put("kind", JsonPrimitive("call"))
                                put("line", JsonPrimitive("Call North Pier Bikes at +33 1 42 68 53 00"))
                                put("label", JsonPrimitive("North Pier Bikes"))
                                put("number", JsonPrimitive("+33 1 42 68 53 00"))
                            },
                        ),
                    ),
                )
            },
        )
        val below = (4..15).map { i ->
            MadeUpDay.turn(
                i, "08:${(20 + i).toString().padStart(2, '0')}",
                "Errand $i before Friday?",
                "Yes, errand $i is sorted and logged. Sam confirmed the schedule and left the printed notes by the door.",
            )
        }
        val thread = MadeUpDay.thread(above + listOf(callCard) + below)
        MadeUpLife(
            mapOf(
                "read_life_conversation" to thread,
                "answer_request_for_owner" to """{"ref":"dec_call_bikes","kind":"agent question"}""",
            ),
        ).use { life ->
            launch(life = life)
            val stripBottomY = find(By.clazz("android.widget.EditText"), "the field").visibleBounds.top
            val stripTopY = stripBottomY - device.displayWidth / 5
            val targetMidY = (stripTopY + stripBottomY) / 2

            // Each drag is as long as what is left to go, so it settles in the strip instead of swinging over it.
            val cx = device.displayWidth / 2
            val h = device.displayHeight
            fun placeAnswerInStrip() {
                repeat(20) {
                    val midY = boundsNow("No answer")?.centerY()
                    when {
                        midY == null -> device.swipe(cx, (h * 0.30f).toInt(), cx, (h * 0.72f).toInt(), 25)
                        midY in stripTopY..stripBottomY -> return
                        midY < stripTopY -> {
                            val delta = ((targetMidY - midY) * 0.65f).toInt().coerceIn(50, (h * 0.25f).toInt())
                            device.swipe(cx, (h * 0.35f).toInt(), cx, (h * 0.35f).toInt() + delta, 25)
                        }
                        else -> {
                            val delta = ((midY - targetMidY) * 0.65f).toInt().coerceIn(50, (h * 0.25f).toInt())
                            device.swipe(cx, (h * 0.60f).toInt(), cx, (h * 0.60f).toInt() - delta, 25)
                        }
                    }
                    device.waitForIdle()
                }
                throw AssertionError("No answer button must stand in the bottom pill strip (${screenSummary()})")
            }
            placeAnswerInStrip()

            // Compact call card: title + number shown, full long context stays off the chat card.
            see("Call North Pier Bikes")
            see("+33 1 42 68 53 00")
            assertFalse(
                "full long context must not show inline in chat call card",
                device.hasObject(By.textContains("FULL_CONTEXT_ONLY_ON_PAGE")),
            )

            // The jump button must be gone while the card's answers sit under them.
            waitUntilGone(By.desc("Scroll to bottom"))

            // Scroll up slightly so the answers leave the strip (still > 1 screen above bottom): the jump button returns.
            repeat(4) {
                val answer = boundsNow("No answer")
                if (answer != null && answer.bottom < stripTopY - 40) return@repeat
                device.swipe(cx, (h * 0.65f).toInt(), cx, (h * 0.38f).toInt(), 30)
                device.waitForIdle()
            }
            assertTrue(
                "Scroll to bottom pill must return once answers scroll clear",
                device.wait(Until.hasObject(By.desc("Scroll to bottom")), WAIT_MILLIS),
            )

            // Tapping the call card opens the full request page with the full context, then go back.
            tap("Call North Pier Bikes")
            see("FULL_CONTEXT_ONLY_ON_PAGE")
            tapIcon("Back")
            see("Call North Pier Bikes")

            // Scroll "No answer" back into the bottom strip, verify pills fade again, and tap by screen coordinates.
            placeAnswerInStrip()
            waitUntilGone(By.desc("Scroll to bottom"))

            find(By.text("No answer"), "No answer button")
            val bounds = checkNotNull(boundsNow("No answer")) { "No answer left the screen (${screenSummary()})" }
            device.click(bounds.centerX(), bounds.centerY())
            waitUntil("answer_request_for_owner sent for call card") {
                life.answers.any { it.contains("dec_call_bikes") && it.contains("no_answer") }
            }
            assertFalse("tapping No answer must not open Working on", device.hasObject(By.text("Working on")))
            assertFalse("tapping No answer must not jump to bottom", device.hasObject(By.textContains("Errand 15")))
        }
    }

    private fun launch(
        life: MadeUpLife?,
        link: String? = null,
        setup: SetupRecord? = READY_SETUP,
        cursor: SetupWalkCursor? = SetupWalkCursor(),
    ) {
        val store = Store.of(context)
        File(context.filesDir, "shares").deleteRecursively()
        if (life == null) store.pairing.forget(Half.Life) else store.pairing.save(life.credentials)
        store.pairing.pairing = life?.voicePairing
        if (setup != null) store.setup.record = setup
        if (cursor != null) store.setup.cursor = cursor
        instrumentation.startActivitySync(
            Intent(context, MainActivity::class.java)
                .setData(link?.toUri())
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
        )
        dismissSystemDialogs()
    }

    /** A link while the app is open: the activity there takes it. */
    private fun follow(link: String) {
        context.startActivity(Intent(context, MainActivity::class.java).setData(link.toUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        device.waitForIdle()
    }

    private fun relaunch(link: String? = null) {
        instrumentation.startActivitySync(
            Intent(context, MainActivity::class.java)
                .setData(link?.toUri())
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK),
        )
        dismissSystemDialogs()
    }

    private fun dismissSystemDialogs() {
        if (device.currentPackageName == "android") {
            device.findObject(By.pkg("android").text("Wait"))?.click()
                ?: device.findObject(By.pkg("android").text("Close app"))?.click()
        }
    }

    private fun see(words: String, within: Long = WAIT_MILLIS) {
        if (!device.wait(Until.hasObject(By.textContains(words)), within)) {
            throw AssertionError("Expected “$words” on screen (${screenSummary()})")
        }
    }

    private fun tap(words: String) = click(By.text(words), words)

    private fun tapIcon(name: String) = click(By.desc(name), name)

    private fun tapSpokenEnd(words: String) = click(By.descEndsWith(words), words)

    private fun tapRow(words: String) = click(By.textStartsWith(words), words)

    private fun write(words: String) {
        find(By.clazz("android.widget.EditText"), "the field").text = words
    }

    private fun scrollTo(words: String) {
        repeat(8) {
            if (device.wait(Until.hasObject(By.textContains(words)), 1_000L)) return
            device.swipe(
                device.displayWidth * 3 / 4,
                device.displayHeight * 6 / 10,
                device.displayWidth * 3 / 4,
                device.displayHeight * 3 / 10,
                40,
            )
            device.waitForIdle()
        }
        see(words)
    }

    private fun waitUntil(what: String, predicate: () -> Boolean) {
        val met = device.wait(
            object : SearchCondition<Boolean>() {
                override fun apply(args: Searchable): Boolean = predicate()
            },
            WAIT_MILLIS,
        )
        assertTrue("Timed out waiting for $what", met == true)
    }

    private fun waitUntilGone(selector: BySelector) {
        assertTrue("Expected $selector to disappear", device.wait(Until.gone(selector), WAIT_MILLIS))
    }

    private fun click(selector: BySelector, words: String) {
        repeat(TRIES) { attempt ->
            try {
                find(selector, words).click()
                return
            } catch (e: StaleObjectException) {
                if (attempt == TRIES - 1) throw e
            }
        }
    }

    /** One tap on Android's prompt can be lost: tap until it closes. Asked again after a refusal, its button has another
     * id (`permission_deny_and_dont_ask_again_button`), so a second request stays up and fails the test. */
    private fun denyFirstRequest() {
        val deny = By.res(Pattern.compile(".*:id/permission_deny_button"))
        find(deny, "Don’t allow")
        repeat(TRIES) {
            try {
                device.findObject(deny)?.click()
            } catch (_: StaleObjectException) {
            }
            if (device.wait(Until.gone(deny), 5_000L)) return
        }
        error("Android's prompt stayed up after $TRIES taps (${screenSummary()})")
    }

    /** Where `words` stand now, or null: looked up again when the screen is redrawn between finding and measuring them. */
    private fun boundsNow(words: String): Rect? {
        repeat(TRIES - 1) {
            try {
                return device.findObject(By.text(words))?.visibleBounds
            } catch (_: StaleObjectException) {
            }
        }
        return device.findObject(By.text(words))?.visibleBounds
    }

    private fun find(selector: BySelector, words: String, within: Long = WAIT_MILLIS): UiObject2 =
        device.wait(Until.findObject(selector), within) ?: error("“$words” never showed (${screenSummary()})")

    private fun currentReadThrough(): Instant? {
        var result: Instant? = null
        instrumentation.runOnMainSync { result = resumedApp()?.thread?.readThrough }
        return result
    }

    /** On the main thread alone. */
    private fun resumedApp(): App? =
        (ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).firstOrNull() as? MainActivity)
            ?.let { ViewModelProvider(it)[App::class.java] }

    private fun screenSummary(): String {
        val pkg = device.currentPackageName ?: "unknown"
        val texts = runCatching {
            device.findObjects(By.text(Pattern.compile(".+"))).mapNotNull { it.text?.trim() }.filter { it.isNotEmpty() }.distinct().take(12)
        }.getOrDefault(emptyList())
        return "pkg=$pkg, texts=$texts"
    }

    private fun withSetup(vararg states: Pair<String, String>): MadeUpLife {
        val words = mapOf(
            "power" to ("Never sleep" to "Life works at night, even with the lid closed"),
            "backup" to ("Backup" to "An encrypted copy of your memory, if your computer breaks"),
        )
        val steps = states.map { (id, state) ->
            buildJsonObject {
                put("id", id)
                put("label", words.getValue(id).first)
                put("gain", words.getValue(id).second)
                put("state", state)
                put("macStep", id)
            }
        }
        val settings = Json.parseToJsonElement(MadeUpLife.fixture("read_settings")!!).jsonObject
        val atComputer = settings.getValue("macSteps").jsonArray.map { it.jsonObject }.map { step ->
            val state = states.firstOrNull { JsonPrimitive(it.first) == step["id"] }?.second ?: return@map step
            JsonObject(step + ("status" to JsonPrimitive(state)))
        }
        val changed = mapOf("setupSteps" to JsonArray(steps), "macSteps" to JsonArray(atComputer))
        return MadeUpLife(
            mapOf(
                "read_life_conversation" to MadeUpDay.thread,
                "read_settings" to JsonObject(settings + changed).toString(),
            ),
        )
    }

    private companion object {
        const val WAIT_MILLIS = 15_000L
        const val TRIES = 3
        val READY_SETUP = SetupRecord(isBegun = true, isOpen = false, hasCompletedFlow = true, isInterviewDone = true)

        const val PIANO_NAME = "Move Rowan’s piano to the new flat"

        val MOVERS_CARD: JsonObject = MadeUpDay.card(
            ref = "dec_movers",
            at = "08:10",
            title = "Call the movers before noon",
            question = "Their online form is full until 15 January.",
            context = "Ask for the van with the tail lift.",
            options = listOf(
                MadeUpDay.option("call", "Call the movers"),
                MadeUpDay.option("called", "I called"),
                MadeUpDay.option("drop", "Drop"),
            ),
            recommended = "call",
            more = buildJsonObject {
                put("deadline", JsonPrimitive("2026-12-28T11:00:00.000Z"))
                putJsonObject("matter") {
                    put("id", "matter_aaaaaaaaaaaa")
                    put("name", PIANO_NAME)
                }
            },
        )

        val LIFT_TIMES_CARD: JsonObject = MadeUpDay.card(
            ref = "dec_lift_times",
            at = "08:15",
            title = "Send Avery the lift times",
            question = "Send Avery the booked lift window for 30 December?",
            context = "",
            options = null,
            recommended = "send",
            draft = buildJsonObject {
                put("channel", "whatsapp")
                put("to", "Avery Lind")
                put("text", "Hi Avery, the lift is booked for us on 30 December until 6 pm.")
            },
            more = buildJsonObject {
                put("deadline", JsonPrimitive("2026-12-29T10:00:00.000Z"))
                putJsonObject("matter") {
                    put("id", "matter_aaaaaaaaaaaa")
                    put("name", PIANO_NAME)
                }
            },
        )

        const val PIANO_MATTER = """{"id":"matter_aaaaaaaaaaaa","name":"Move Rowan’s piano to the new flat","status":"moving",
            "matterBriefing":{"headline":"One call and one yes, before the lift closes on 30 December.","parts":[
              {"title":"Lift booking","text":"The building holds it for you until that evening.","date":"2026-12-30"},
              {"title":"Tuning","text":"Avery has not said which week suits.","date":null}
            ]},
            "requestsForOwner":[
              {"ref":"dec_movers","title":"Call the movers before noon"},
              {"ref":"dec_lift_times","title":"Send Avery the lift times"}
            ],
            "steps":[
              {"ref":"obs_000000000001","day":"2026-12-24","text":"Lift booked","ending":{"at":"2026-12-24T14:00:00.000Z"}}
            ],
            "sources":[],
            "told":[]}"""

        fun agentWorkFixture(now: Instant = Instant.now()): String = """{"version":"aw1","running":[
            {"turn":41,"title":"Car for Saturday","doing":"Comparing the last two quotes","steps":{"done":3,"total":5},"eta":null,"since":"${now.minusSeconds(360)}","isStarting":false,"isSilent":false,"matter":"matter_aaaaaaaaaaaa","runsOn":{"driver":"claudeAgent","label":"Claude","model":"Opus 5.5"},"endedAt":null,"outcome":null},
            {"turn":42,"title":"Subtask","doing":null,"steps":null,"eta":null,"since":"${now.minusSeconds(240)}","isStarting":false,"isSilent":false,"matter":null,"runsOn":{"driver":"codex","label":"Codex","model":null},"endedAt":null,"outcome":null}
        ],"finished":[
            {"turn":40,"title":"Gym membership","doing":null,"steps":{"done":4,"total":4},"eta":null,"since":"${now.minusSeconds(840)}","isStarting":false,"isSilent":false,"matter":null,"runsOn":{"driver":"claudeAgent","label":"Claude","model":"Sonnet 5.5"},"endedAt":"${now.minusSeconds(120)}","outcome":"finished"}
        ]}"""
    }
}
