package com.ericedouard.life.messaging

import com.ericedouard.life.connector.OutOfReachReason

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import com.ericedouard.life.ReadCache
import com.ericedouard.life.answers.ActionState
import com.ericedouard.life.answers.ChatAnswerEnd
import com.ericedouard.life.answers.DraftDelivery
import com.ericedouard.life.answers.NetworkName
import com.ericedouard.life.files.ChatFileForm
import com.ericedouard.life.connector.LifeAPI
import com.ericedouard.life.connector.LifeError
import com.ericedouard.life.files.ThreadFile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Instant
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import java.io.File

/**
 * His chats, in memory only except the first page of the default unarchived list (`ReadCache`, metadata only:
 * `last.preview` and `draft` stripped before writing, excluded from backups, dropped on pairing change).
 */
/**
 * Persists uncertain unsends per pairing in app-private storage (excluded by `res/xml/no_backup.xml`)
 * so a process restart never re-offers an unsend whose outcome is unknown.
 */
internal class UnsureUnsendsStore(private val file: File?) {
    @Serializable private data class Saved(val pairingId: String, val items: Map<String, String>)

    fun load(pairingId: String): Map<String, String> {
        val target = file ?: return emptyMap()
        if (!target.exists()) return emptyMap()
        val saved = runCatching { LifeAPI.json.decodeFromString<Saved>(target.readText()) }.getOrNull()
        if (saved == null || saved.pairingId != pairingId) {
            target.delete()
            return emptyMap()
        }
        return saved.items
    }

    /** Whether it is on disk (always, with no file to keep it in). */
    fun save(pairingId: String, items: Map<String, String>): Boolean {
        val target = file ?: return true
        if (items.isEmpty()) return target.delete() || !target.exists()
        return runCatching {
            target.parentFile?.mkdirs()
            val tmp = File(target.parentFile, "${target.name}.tmp")
            tmp.writeText(LifeAPI.json.encodeToString(Saved(pairingId, items)))
            try {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            } catch (_: Exception) {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
        }.isSuccess
    }

    fun clear() {
        file?.delete()
    }
}

class Chats(
    private val api: () -> LifeAPI?, private val pause: suspend (Long) -> Unit = { delay(it) }, private val isOutOfReach: () -> Boolean = { false },
    private val outOfReachReason: () -> OutOfReachReason? = { null },
    chatFilesDir: File? = null,
    cache: ReadCache? = null,
    private val sendDoor: ChatSendDoor = NoSendDoor,
    unsureUnsendsFile: File? = null,
    unsureForwardsFile: File? = null,
    private val enablePrefetch: Boolean = true,
    private val showsHiddenInLife: () -> Boolean = { false },
    private val hiddenEpoch: () -> Long = { 0L },
    private val keptByPerson: () -> Boolean,
) {
    /** Only these networks; null: all. Kept until he changes it, or the app closes. */
    var sources by mutableStateOf<List<String>?>(null)
        private set
    /** His pick, shown at once and until what this phone holds of Life's settings says the same. */
    private var pickedByPerson by mutableStateOf<Boolean?>(null)
    val isByPerson: Boolean get() = pickedByPerson ?: keptByPerson()
    private val shape get() = ChatListShape(isByPerson, sources)

    val list = ChatListModel(api, isArchived = false, cache = cache, showsHiddenInLife = showsHiddenInLife, hiddenEpoch = hiddenEpoch) { shape }
    val archived = ChatListModel(api, isArchived = true, showsHiddenInLife = showsHiddenInLife, hiddenEpoch = hiddenEpoch) { shape }
    val pictures = ChatPictures(api)
    val media = ChatMedia(api, chatFilesDir)
    val voiceTranscripts = VoiceNoteTranscriptCache(api)

    /** The chats he opened, the last one last: those closed keep their newest page, `PAGES_KEPT` of them. */
    private val pages = LinkedHashMap<ChatTarget, ChatPageModel>()
    /** Message-only `msg:` opens (#5134) keyed by `around` ref so distinct iMessage links never collide on empty `ChatTarget()`. */
    private val messagePages = mutableMapOf<String, ChatPageModel>()
    private val chatSends = mutableMapOf<ChatTarget, ChatSends>()

    /** The drafts a message of his took the place of (`ChatSends.replaced`), over every chat: the chat list's row and the
     * request's row in the thread read it with no chat opened. */
    var replacedDrafts by mutableStateOf<Map<String, List<String>>>(emptyMap())
        private set
    /** Per-chat composer state kept in memory only, dropped on unpair/pairing change. */
    val composers = ComposerStore<ThreadFile>()
    private var prefetchJob: Job? = null

    /** Messages whose unsend returned `unsure`: persisted per pairing so restart never re-offers them. */
    private val unsureUnsendsStore = UnsureUnsendsStore(unsureUnsendsFile)
    /** Forward `(messageId, targetChat)` keys under way or that may have gone: persisted per pairing before anything leaves, so reopening never re-offers Send. */
    private val unsureForwardsStore = UnsureUnsendsStore(unsureForwardsFile)
    private var unsurePairingId: String? = null
    val unsureUnsends = mutableStateMapOf<String, String>()
    val unsureForwards = mutableStateMapOf<String, String>()
    /** Message ids with an unsend confirmation currently in flight (blocks concurrent double confirmation). */
    private val inFlightUnsends = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    private fun syncUnsurePairing(pairingId: String?) {
        if (pairingId == unsurePairingId) return
        unsurePairingId = pairingId
        unsureUnsends.clear()
        unsureForwards.clear()
        if (pairingId != null) {
            unsureUnsends.putAll(unsureUnsendsStore.load(pairingId))
            unsureForwards.putAll(unsureForwardsStore.load(pairingId))
        }
    }

    /** Restores persisted uncertain unsends and forwards for the current pairing (called lazily and at startup). */
    fun hydrateUnsureUnsends() {
        syncUnsurePairing(api()?.pairingId)
    }

    /** Why forwarding `messageId` into `into` is not offered: one is under way or may have gone; null if none. */
    fun unsureForwardReason(messageId: String, into: ChatRef): String? {
        syncUnsurePairing(api()?.pairingId)
        return unsureForwards[forwardKey(messageId, into)]
    }

    init {
        hydrateUnsureUnsends()
    }

    /** Fire-and-forget typing indicator for a chat; silently dropped if unpaired, typed-code paired, or out of reach. */
    suspend fun setTyping(chat: ChatRef, isTyping: Boolean) {
        val api = api() ?: return
        if (isOutOfReach() || list.newest?.sendsFromHere != true) return
        runCatching { api.sendTyping(chat.description, isTyping) }
    }

    /** Sends a typed reaction card directly through `Answers` (never queued behind `ChatSends`). */
    suspend fun react(chat: ChatRef, message: MessageRef, key: String): ChatAnswerEnd {
        if (!canRunChatAct(list.newest?.sendsFromHere, isOutOfReach())) return ChatAnswerEnd.OutOfReach
        val card = OwnerComposedMessage.reaction(key, chat, message)
        return sendDoor.askAndSend(
            card = card,
            isReachable = {
                MessagingReach.canSend(
                    isLifeOutOfReach = isOutOfReach(),
                    sendsFromHere = list.newest?.sendsFromHere,
                    networks = list.newest?.networks.orEmpty(),
                    source = chat.source,
                )
            },
        )
    }

    /** Removes the owner's reaction via `act_in_chat`, gated on phone token + reach. */
    suspend fun unreact(chat: ChatRef, message: MessageRef, key: String): ChatActEnd {
        val api = api() ?: return ChatActEnd.OutOfReach
        if (!canRunChatAct(list.newest?.sendsFromHere, isOutOfReach())) return ChatActEnd.OutOfReach
        val end = api.actInChat(ChatAct.unreact(key, chat, message))
        if (api()?.pairingId != api.pairingId) return ChatActEnd.OutOfReach
        return end
    }

    /** Unsends a message for everyone via `act_in_chat` (`confirmed = true`); `unsure` sticks across restarts and concurrent calls are blocked. */
    suspend fun unsend(chat: ChatRef, message: MessageRef): ChatActEnd {
        val api = api() ?: return ChatActEnd.OutOfReach
        syncUnsurePairing(api.pairingId)
        if (!canRunChatAct(list.newest?.sendsFromHere, isOutOfReach())) return ChatActEnd.OutOfReach
        val key = message.description
        if (key in unsureUnsends) {
            return ChatActEnd.Unsure(unsureUnsends[key].orEmpty())
        }
        if (!inFlightUnsends.add(key)) {
            return ChatActEnd.Unsure("Unsend is already in progress.")
        }
        return try {
            val end = api.actInChat(ChatAct.unsend(chat, message))
            if (api()?.pairingId != api.pairingId) return ChatActEnd.OutOfReach
            if (end is ChatActEnd.Unsure) {
                unsureUnsends[key] = end.reason
                unsureUnsendsStore.save(api.pairingId, unsureUnsends.toMap())
            }
            end
        } finally {
            inFlightUnsends.remove(key)
        }
    }

    /** Sets the composer reply target for `target`, resetting `seenUpTo` when replying on a different chat/network. */
    fun replyTo(target: ChatTarget, message: ChatMessage) {
        val pageTarget = target.toPageTarget() ?: return
        val ref = MessageRef.parse(message.id) ?: return
        val replyChat = ChatRef.parse(message.chat)
        val existing = composers[pageTarget]
        val nextSeen = when {
            existing.seenUpTo == null -> null
            replyChat != null && replyChat.holds(existing.seenUpTo) -> existing.seenUpTo
            replyChat != null -> {
                val page = heldPage(target)
                ChatComposerRules.newestIn(replyChat, page?.messages.orEmpty(), page?.chat)
            }
            else -> null
        }
        composers[pageTarget] = existing.copy(target = ComposerTarget.Reply(ref), seenUpTo = nextSeen)
    }

    /** Opens `message` for editing, saving any prior draft inside `beforeEdit` so Cancel/Send restores it. */
    fun edit(target: ChatTarget, message: ChatMessage) {
        val pageTarget = target.toPageTarget() ?: return
        val chatRef = ChatRef.parse(message.chat) ?: return
        val msgRef = MessageRef.parse(message.id) ?: return
        composers[pageTarget] = composers[pageTarget].edit(msgRef, chatRef, message.text)
    }

    /** Reads `chat`'s newest floor epoch second for a forward preview; null if pairing changed or unpaired. */
    suspend fun newestSecond(chat: ChatRef): Result<List<ChatMessage>>? {
        val startApi = api() ?: return null
        return try {
            val page = startApi.readChatPage(ChatTarget(chat = chat.description))
            if (api()?.pairingId != startApi.pairingId) return null
            Result.success(newestSecondOf(page.messages))
        } catch (e: LifeError) {
            if (api()?.pairingId != startApi.pairingId) return null
            Result.failure(e)
        }
    }

    /**
     * Forwards `message` into `into` using the exact digest of its text and full file bytes, seen up to `seen`. Claimed on
     * disk before anything leaves, and given back only once it surely went or surely did not: a closed sheet, a lost answer
     * or a killed app leaves it claimed. Closing the sheet never cuts it short.
     */
    suspend fun forward(message: ChatMessage, into: ChatRef, seen: List<ChatMessage>): ChatAnswerEnd {
        val startApi = api() ?: return ChatAnswerEnd.OutOfReach
        syncUnsurePairing(startApi.pairingId)
        val key = forwardKey(message.id, into)
        unsureForwards[key]?.let { reason -> return ChatAnswerEnd.NotAsked(reason) }
        val canGo: () -> Boolean = {
            MessagingReach.canSend(
                isLifeOutOfReach = isOutOfReach(),
                sendsFromHere = list.newest?.sendsFromHere,
                networks = list.newest?.networks.orEmpty(),
                source = into.source,
            )
        }
        if (!canGo()) return ChatAnswerEnd.OutOfReach
        unsureForwards[key] = "May have gone. Check ${NetworkName.of(into.source)}."
        if (!unsureForwardsStore.save(startApi.pairingId, unsureForwards.toMap())) {
            unsureForwards -= key
            return ChatAnswerEnd.NotAsked("This phone couldn’t keep track of it. Nothing was sent.")
        }
        return withContext(NonCancellable) {
            val end = sendForward(startApi, message, into, seen, canGo)
            if (end.isForwardSettled && api()?.pairingId == startApi.pairingId) {
                syncUnsurePairing(startApi.pairingId)
                unsureForwards -= key
                unsureForwardsStore.save(startApi.pairingId, unsureForwards.toMap())
            }
            end
        }
    }

    private suspend fun sendForward(
        startApi: LifeAPI, message: ChatMessage, into: ChatRef, seen: List<ChatMessage>, canGo: () -> Boolean,
    ): ChatAnswerEnd {
        val bytes = mutableListOf<ByteArray>()
        for (file in message.files) {
            val token = file.token
            val data = if (token != null) media.readBytes(token, ChatFileForm.FULL) else null
            if (data == null) {
                return if (isOutOfReach() || api()?.pairingId != startApi.pairingId) ChatAnswerEnd.OutOfReach
                else ChatAnswerEnd.NotAsked("Couldn’t read the file to forward. Nothing was sent.")
            }
            bytes += data
        }
        if (api()?.pairingId != startApi.pairingId) return ChatAnswerEnd.OutOfReach
        val card = buildForwardCard(message, into, seen, bytes)
        return sendDoor.askAndSend(card = card, isReachable = canGo)
    }

    private fun heldPage(target: ChatTarget): ChatPageModel? =
        pages[target] ?: messagePages.values.firstOrNull { it.effectiveTarget == target }

    internal fun resolvedChatPage(target: ChatTarget, around: String? = null): ChatPageModel? =
        if (target.chat == null && target.person == null && around != null) messagePages[around] else pages[target]

    internal var invalidateCode: (suspend (Set<String>) -> Unit)? = null
    internal var vaultSession: VaultSession? = null

    private fun newPageModel(target: ChatTarget) =
        ChatPageModel(api, target, showsHiddenInLife = showsHiddenInLife, hiddenEpoch = hiddenEpoch) { media.dropChat(chatTempKey(it)) }
            .also { page ->
                page.vaultCapture = { vaultSession?.capture() }
                page.onDraftsRead = { chatSends[page.effectiveTarget]?.readPage(it) }
            }

    fun page(target: ChatTarget, around: String? = null): ChatPageModel {
        if (target.chat == null && target.person == null) {
            if (around == null) return newPageModel(target)
            return messagePages.getOrPut(around) { newPageModel(target) }
        }
        val page = pages.remove(target) ?: newPageModel(target)
        pages[target] = page
        pages.values
            .filterNot { it.isOpen || it === page || chatSends[it.target]?.hasUnfinishedWork == true }
            .dropLast(PAGES_KEPT)
            .forEach {
                pages -= it.target
                chatSends -= it.target
            }
        readReplacedDrafts()
        return page
    }

    /** Per-chat reach networks combining the list with a fresher open-page `networkReach` for its head member (#5339). */
    internal fun networksForReach(target: ChatTarget, source: String?): List<ListedNetwork>? {
        val listNetworks = list.newest?.networks
        if (source == null) return listNetworks
        val page = heldPage(target)
        val effective = effectiveNetworkReach(source, page?.chat, page?.loadedAt, listNetworks.orEmpty(), list.loadedAt)
            ?: return listNetworks
        if (listNetworks == null) return listOf(effective)
        return listNetworks.filterNot { it.source == source } + effective
    }

    /** Per-chat typed-send queue, pinned in memory while it has unfinished work. */
    fun sends(target: ChatTarget): ChatSends = chatSends.getOrPut(target) {
        ChatSends(
            door = sendDoor,
            newest = { chatRef ->
                val page = heldPage(target)
                ChatComposerRules.newestIn(chatRef, page?.messages.orEmpty(), page?.chat)
            },
            isReachable = { chatRef ->
                MessagingReach.canSend(
                    isLifeOutOfReach = isOutOfReach(),
                    sendsFromHere = list.newest?.sendsFromHere,
                    networks = networksForReach(target, chatRef.source).orEmpty(),
                    source = chatRef.source,
                )
            },
            isDraftReachable = { channel ->
                MessagingReach.canSendDraft(
                    isLifeOutOfReach = isOutOfReach(),
                    sendsFromHere = list.newest?.sendsFromHere,
                    networks = networksForReach(target, channel),
                    channel = channel,
                )
            },
            isLifeReachable = { !isOutOfReach() },
            sameSecond = { ref -> ChatComposerRules.sameSecondOf(ref, heldPage(target)?.messages.orEmpty()) },
        ).also { sends ->
            sends.onReplaced = ::readReplacedDrafts
        }
    }

    private fun readReplacedDrafts() {
        replacedDrafts = buildMap { chatSends.values.forEach { putAll(it.replacedWords) } }
    }

    /** A read of Life's thread asked at `askedAtMs` landed. */
    fun readThread(askedAtMs: Long) = chatSends.values.forEach { it.readThread(askedAtMs) }

    internal fun isHeldInMemory(target: ChatTarget): Boolean = target in pages

    /** The chats and messages a tap of his is on its way for: a second one meanwhile does nothing. */
    private val marking = mutableSetOf<Any>()
    /** Per chat, or person, why his last tap was not kept. */
    private val refused = mutableStateMapOf<Any, NotSaved>()

    fun notSaved(target: ChatTarget): NotSaved? = refused[target]
    fun notSavedFor(person: String): NotSaved? = refused[person]

    /** A phone paired by a typed code sends nothing for him: its read is Life's alone. */
    fun sent(receipts: List<ReadReceipt>) = receipts.takeUnless { list.newest?.sendsFromHere == false }.orEmpty()

    suspend fun mark(row: ChatRow, mark: ChatMark) {
        put(row.target ?: return, row.readTo, row.receipts, mark)
    }

    suspend fun mark(page: ChatPageModel, mark: ChatMark) =
        put(page.effectiveTarget, page.readTo.ifEmpty { page.chat?.chats.orEmpty().map { ReadTo(it, null) } }, page.receipts, mark)

    /** His tap, shown at once wherever the chat is and taken back if Life refuses it. Out of reach nothing is asked, nor kept for later. */
    private suspend fun put(target: ChatTarget, chats: List<ReadTo>, receipts: List<ReadReceipt>, mark: ChatMark) {
        if (chats.isEmpty()) return
        // Refused too: Life may have moved the read before the network said no.
        if (once(target, mark) { api -> api.write(target, chats, receipts, mark) }) refreshLists()
    }

    private suspend fun refreshLists() {
        list.refresh()
        if (archived.newest != null) archived.refresh()
    }

    /** How drafts for this 1:1's person notify, in every chat with them. */
    suspend fun notifyPerson(page: ChatPageModel, level: String?) {
        val was = page.chat?.personNotify ?: return
        val isAsked = once(was.person, ChatMark.Notify(level)) { api ->
            page.setPersonNotify(level)
            try {
                api.changePersonNotify(was.person, level)
                null
            } catch (e: LifeError) {
                page.setPersonNotify(was.notify)
                e
            }
        }
        // It may be told of no one chat.
        if (isAsked) page.refresh()
    }

    /** One write at a time under `key`, its refusal kept with why. Whether Life was asked. */
    private suspend fun once(key: Any, mark: ChatMark, write: suspend (LifeAPI) -> LifeError?): Boolean {
        if (!marking.add(key)) return false
        try {
            refused -= key
            val api = api() ?: return false
            if (isOutOfReach()) {
                refused[key] = NotSaved(mark, outOfReachWords(outOfReachReason()))
                return false
            }
            val error = write(api)
            if (api()?.pairingId != api.pairingId) return false
            if (error != null) refused[key] = NotSaved(mark, error.reason, error.isLost)
            return true
        } finally {
            marking -= key
        }
    }

    /** The receipts Life answered, or that may have gone: none goes again but by his tap. */
    private val receiptsGone = mutableSetOf<ReadReceipt>()
    /** Those whose answer is awaited, one entry per call: apart, so a call that never left forgets no other's. */
    private val receiptsOnTheWay = mutableListOf<ReadReceipt>()

    private suspend fun LifeAPI.send(receipt: ReadReceipt) {
        var hasNeverLeft = false
        receiptsOnTheWay += receipt
        try {
            sendReadReceipt(receipt)
        } catch (e: LifeError) {
            hasNeverLeft = !e.isLost && e !is LifeError.Refused
            throw e
        } finally {
            receiptsOnTheWay -= receipt
            if (!hasNeverLeft) receiptsGone += receipt
        }
    }

    /** He sees the chat's newest message: read, with no word of it when that fails. Whether Life has all of it. A chat whose
     * receipt went, or may have, is read in Life alone. */
    suspend fun readAsSeen(page: ChatPageModel, chats: List<ReadTo>, receipts: List<ReadReceipt>): Boolean {
        val api = api()
        if (chats.isEmpty() || api == null || isOutOfReach()) return false
        val error = api.write(page.target, chats, receipts - receiptsGone - receiptsOnTheWay, ChatMark.Read)
        // The tab's count: a read that changes no mark wakes no poll. Refused too, as for his tap.
        refreshLists()
        return error == null
    }

    private suspend fun LifeAPI.write(target: ChatTarget, chats: List<ReadTo>, receipts: List<ReadReceipt>, mark: ChatMark): LifeError? {
        val tap = Tap(mark)
        // One never read has nothing to show it on, and no read of its own to drop it.
        val shownBy = listOf(list, archived).filter { it.newest != null }.map { it.taps } + listOfNotNull(pages[target]?.taps)
        shownBy.forEach { it.add(target, tap) }
        return try {
            record(mark, chats, sent(receipts)) { send(it) }
            tap.isSaved = true
            null
        } catch (e: LifeError) {
            shownBy.forEach { it.remove(target, tap) }
            e
        }
    }

    /** "Hide in Life" or shown again, his messages and theirs: the network keeps it. Null: done; else why not. */
    suspend fun hide(page: ChatPageModel, message: ChatMessage, isHidden: Boolean): String? {
        val api = api() ?: return null
        if (isOutOfReach()) return outOfReachWords(outOfReachReason())
        if (!marking.add(message.id)) return null
        page.setHidden(message.id, isHidden)
        return try {
            api.changeChatMarks(listOf(ReadTo(message.chat, null)), if (isHidden) "hide" else "unhide", JsonArray(listOf(JsonPrimitive(message.id))))
            if (isHidden) invalidateCode?.invoke(setOf(message.id))
            null
        } catch (e: LifeError) {
            page.setHidden(message.id, !isHidden)
            e.reason
        } finally {
            marking -= message.id
        }
    }

    /** Who is typing, by chat. */
    private val typing = mutableStateMapOf<String, List<String>>()
    /** Where the last poll ended; null: nothing is known of what happened since the list was read. */
    private var cursor: String? = null
    /** The list is to be read whatever a poll tells: one that failed is not known to be old, nor new. */
    private val isListOwed get() = cursor == null || list.problem != null || !list.isShapeRead

    /** A row per person, or one per app's chat; `save` keeps it in Life, and says whether it did. */
    suspend fun showBy(person: Boolean, save: suspend () -> Boolean) {
        pickedByPerson = person
        var isSaved = false
        try {
            isSaved = save()
        } finally {
            if (!isSaved && pickedByPerson == person) pickedByPerson = null
        }
        settingsRead()
    }

    fun settingsRead() {
        if (pickedByPerson == keptByPerson()) pickedByPerson = null
    }

    /** `source` shown or not beside the others picked; none left is all of them. */
    fun toggle(source: String) {
        val picked = sources.orEmpty()
        sources = (if (source in picked) picked - source else picked + source).ifEmpty { null }
    }

    fun showOnly(source: String) {
        sources = listOf(source)
    }

    /** Who types in `row`: a merged one, in any of its chats. */
    fun typingIn(row: ChatRow): List<String> = typingIn(row.merged?.map { it.ref } ?: listOfNotNull(row.ref))

    fun typingIn(chats: List<String>): List<String> = chats.flatMap { typing[it].orEmpty() }.distinct()

    /**
     * Keeps the list and the chats open as Life has them for as long as it runs, by one poll held at a time: a change is there within a moment
     * and a quiet hour costs a call a minute. The cursor is asked before the list, so nothing falls between the two, and
     * is kept only once what it told of was read. A chat closed while its tab was hidden (`hasPage` false) is let go here.
     */
    suspend fun follow(hasPage: (ChatTarget) -> Boolean = { true }) = coroutineScope {
        try {
            while (true) {
                val api = api() ?: return@coroutineScope
                val from = cursor
                pages.values.filterNot { hasPage(it.target) }.forEach(ChatPageModel::close)
                val isPageOwed = (pages.values + messagePages.values).any { it.isOpen && it.problem != null }
                val news = try {
                    api.pollChatChanges(from, if (isListOwed || isPageOwed) 0 else HELD_MILLIS)
                } catch (e: LifeError) {
                    // It may refuse the cursor itself. Out of reach says nothing of it.
                    if (e != LifeError.Unreachable && e != LifeError.UnknownPhone) cursor = null
                    null
                }
                if (api()?.pairingId != api.pairingId) return@coroutineScope
                val facts = news?.events.orEmpty().map { it.data }
                facts.forEach { if ("typing" in it.changes && it.chat != null) types(it.chat, it.typing) }
                val isListOld = news == null || isListOwed || facts.any { fact -> fact.changes.any { it != "typing" } }
                // The chat he has open first.
                val arePagesRead = (pages.values + messagePages.values).distinct().map { it.follow(facts.takeUnless { news == null || from == null }) }.all { it }
                val isRead = (!isListOld || list.refresh()) && arePagesRead
                if (isListOld && isRead && !isOutOfReach() && enablePrefetch) startPrefetch(this)
                if (news != null) cursor = news.cursor.takeIf { isRead }
                if (news == null || !isRead) pause(RETRY_MILLIS)
            }
        } finally {
            cancelPrefetch()
            // Nothing says when they stop, from here on.
            typing.clear()
            coroutineContext.cancelChildren()
        }
    }

    /** Prefetches up to 6 newest chats one at a time without marking them read (`MessagingStore.swift:125–145`). */
    fun startPrefetch(scope: CoroutineScope) {
        cancelPrefetch()
        val api = api() ?: return
        if (isOutOfReach()) return
        val targets = selectPrefetchRows(list.rows) { row ->
            val target = row.target ?: return@selectPrefetchRows false
            pages[target]?.needsPrefetch(row.last.id) ?: true
        }.mapNotNull { row -> row.target?.let { it to row.last.id } }
        if (targets.isEmpty()) return
        val pairingId = api.pairingId
        prefetchJob = scope.launch {
            val epoch = hiddenEpoch()
            if (showsHiddenInLife()) return@launch
            for ((target, _) in targets) {
                if (!currentCoroutineContext().isActive || api()?.pairingId != pairingId || isOutOfReach() || epoch != hiddenEpoch() || showsHiddenInLife()) return@launch
                val existing = pages[target]
                if (existing?.isOpen == true) continue
                val pageRead = try {
                    api.readChatPage(target, includeHidden = false)
                } catch (_: LifeError) {
                    if (isOutOfReach()) return@launch
                    continue
                }
                if (!currentCoroutineContext().isActive || api()?.pairingId != pairingId || isOutOfReach() || epoch != hiddenEpoch() || showsHiddenInLife()) return@launch
                val targetPage = pages.getOrPut(target) { newPageModel(target) }
                targetPage.seed(pageRead)
            }
        }
    }

    /** What a composer outside the chat's page needs before he sends (its language, what it takes, his own languages): no
     * read marks or receipts. */
    suspend fun prepareToSend(target: ChatTarget) {
        if (list.newest == null) list.refresh()
        val api = api() ?: return
        if (page(target).isOpen || isOutOfReach()) return
        val epoch = hiddenEpoch()
        val includeHidden = showsHiddenInLife()
        val read = try {
            api.readChatPage(target, includeHidden = includeHidden)
        } catch (_: LifeError) {
            return
        }
        if (api()?.pairingId != api.pairingId || epoch != hiddenEpoch() || includeHidden != showsHiddenInLife()) return
        page(target).seed(read)
    }

    private fun cancelPrefetch() {
        prefetchJob?.cancel()
        prefetchJob = null
    }

    private fun CoroutineScope.types(chat: String, names: List<String>) {
        if (names.isEmpty()) {
            typing -= chat
            return
        }
        // A list of its own each time, so that only the last one's end takes it away.
        val now = names.toMutableList()
        typing[chat] = now
        launch {
            pause(TYPING_MILLIS)
            if (typing[chat] === now) typing -= chat
        }
    }

    /** Cancels prefetch and purges list, page, media, transcript, and picture caches after a hide/reveal reset (#5468). */
    fun purgeHiddenCaches(includeLists: Boolean, clearDetails: Boolean = false, clearDisk: Boolean = true) {
        cancelPrefetch()
        if (clearDetails) {
            pages.values.forEach(ChatPageModel::close)
            pages.clear()
        } else {
            pages.values.filterNot { it.isOpen }.forEach { pages.remove(it.target) }
        }
        messagePages.values.forEach(ChatPageModel::close)
        messagePages.clear()
        pictures.forget()
        media.forget()
        voiceTranscripts.forget()
        if (includeLists) {
            list.purgeInMemoryAndDisk(clearDisk = clearDisk)
            archived.purgeInMemoryAndDisk(clearDisk = clearDisk)
        }
    }

    /** Paired again, or no more: nothing of the last Life stays. */
    fun forget() {
        cancelPrefetch()
        list.forget()
        archived.forget()
        pictures.forget()
        media.forget()
        voiceTranscripts.forget()
        pages.values.forEach(ChatPageModel::close)
        pages.clear()
        messagePages.values.forEach(ChatPageModel::close)
        messagePages.clear()
        chatSends.values.forEach(ChatSends::stopHolding)
        chatSends.clear()
        replacedDrafts = emptyMap()
        composers.startOver()
        typing.clear()
        refused.clear()
        receiptsGone.clear()
        unsureUnsends.clear()
        unsureForwards.clear()
        inFlightUnsends.clear()
        unsureUnsendsStore.clear()
        unsureForwardsStore.clear()
        unsurePairingId = null
        sources = null
        pickedByPerson = null
        cursor = null
    }

    companion object {
        const val HELD_MILLIS = 50_000L
        const val RETRY_MILLIS = 5_000L
        const val TYPING_MILLIS = 15_000L
        fun outOfReachWords(reason: OutOfReachReason?): String = (reason ?: OutOfReachReason.NotAnswering).messagingWords
        private const val PAGES_KEPT = 8
    }
}

/** It surely went, or surely did not: nothing was asked, no try left this phone, or Life ended it so. In part, or with no
 * word of its end, it is neither. Each forward asks a card of its own, so no earlier tap of it can be lost. */
internal val ChatAnswerEnd.isForwardSettled: Boolean
    get() = this !is ChatAnswerEnd.Answered || when (DraftDelivery.of(state)) {
        DraftDelivery.Sent -> true
        DraftDelivery.NotSent -> state is ActionState.Failed
        else -> false
    }

/** Key identifying one forwarded message into one target chat (A230). */
internal fun forwardKey(messageId: String, targetChat: ChatRef): String = "$messageId|${targetChat.description}"

private object NoSendDoor : ChatSendDoor {
    override suspend fun askAndSend(
        card: OwnerComposedMessage,
        isReachable: () -> Boolean,
        sameSecond: () -> List<String>,
        asked: (ref: String, cardVersion: String) -> Unit,
    ): ChatAnswerEnd = ChatAnswerEnd.OutOfReach

    override suspend fun answerCard(
        ref: String,
        cardVersion: String,
        isReachable: () -> Boolean,
    ): ChatAnswerEnd = ChatAnswerEnd.OutOfReach
}

/** Which rows a list has: one per person or per app's chat, of these networks (null: all). */
data class ChatListShape(val isByPerson: Boolean = false, val sources: List<String>? = null) {
    /** As Life's own list decides it. */
    fun takes(row: ChatRow) = sources == null || row.source in sources || row.merged?.any { it.source in sources } == true
}

/**
 * A list of his chats (`read_chat_list`), page after page as he scrolls. One read at a time. A change of any chat is a
 * new version of the whole list, so a read that finds one reads every page shown again and swaps them at once: no chat
 * is ever twice on it, nor between two pages. A read that fails leaves the list as it was. Another `shape` shows what is
 * held of it until its own read. Used from the main thread.
 */
class ChatListModel(
    private val api: () -> LifeAPI?,
    val isArchived: Boolean,
    private val cache: ReadCache? = null,
    private val showsHiddenInLife: () -> Boolean = { false },
    private val hiddenEpoch: () -> Long = { 0L },
    private val shape: () -> ChatListShape,
) {
    private var pages by mutableStateOf<List<ChatList>>(emptyList())
    /** The shape `pages` were read in. */
    private var shapeRead by mutableStateOf(ChatListShape())
    /** The last pages read of every network. */
    private var every by mutableStateOf<List<ChatList>>(emptyList())
    /** True when what is shown came from last launch's offline metadata cache and no live read has landed yet. */
    var isStaleFromCache by mutableStateOf(false)
        private set
    private val reading = Mutex()
    /** His taps on its rows. */
    val taps = Taps()

    init {
        hydrateFromCache()
    }

    /** Restores the last launch's metadata-only first page as stale until a live read arrives. */
    fun hydrateFromCache() {
        if (isArchived || showsHiddenInLife() || pages.isNotEmpty() || cache == null) return
        val pairingId = api()?.pairingId ?: return
        val text = cache.read(pairingId, CACHE_NAME) ?: return
        val cached = runCatching { LifeAPI.json.decodeFromString<ChatList>(text).withoutMessageWords() }.getOrNull() ?: return
        pages = listOf(cached)
        every = listOf(cached)
        shapeRead = ChatListShape()
        isStaleFromCache = true
    }

    /** Whether Life has answered for the shape asked: only then is an empty list a fact. */
    val isShapeRead: Boolean get() = pages.isNotEmpty() && shapeRead == shape()
    val rows by derivedStateOf {
        val asked = shape()
        val held = if (shapeRead == asked) pages else every
        val rows = held.flatMap { it.chats }.distinctBy { it.key }.filter(asked::takes).map { it to taps.shown(it) }
            // One he just archived, or took back, is on the other list.
            .filter { (row, shown) -> shown.marks.archived == row.marks.archived || shown.marks.archived == isArchived }
        val (pinned, others) = rows.partition { (row, shown) -> row.marks.pinned == null && shown.marks.pinned != null }
        (pinned + others).map { it.second }
    }
    /** The newest page, for the counts and the networks; null until one was read. */
    val newest: ChatList? get() = pages.firstOrNull()
    /** When the chat list was last read live from Life (null when only hydrated from offline cache). */
    var loadedAt by mutableStateOf<Instant?>(null)
        private set
    /** The tab's count: Life's own. None without a network, whatever it says. */
    val unreadChats: Int get() = newest?.takeIf { it.networks.isNotEmpty() }?.unreadChats ?: 0
    var isReadingEarlier by mutableStateOf(false)
        private set
    /** The next page did not come. */
    var isEarlierMissing by mutableStateOf(false)
        private set
    /** Why the last read of what is shown failed. */
    var problem by mutableStateOf<String?>(null)
        private set
    private var failuresInARow by mutableIntStateOf(0)
    private val seenEarlierCursors = mutableSetOf<String>()
    /** Why the rows shown may be old: cached from last launch, or repeated failures. */
    val staleBecause: String?
        get() = when {
            problem != null && pages.isNotEmpty() && (failuresInARow > 1 || !isShapeRead || isStaleFromCache) -> problem
            isStaleFromCache && pages.isNotEmpty() -> "Waiting for your computer to answer."
            else -> null
        }

    /** Reads what is shown again; whether it could. */
    suspend fun refresh(): Boolean = reading.withLock {
        val api = api() ?: return@withLock false
        val asked = shape()
        val includeHidden = showsHiddenInLife()
        val epoch = hiddenEpoch()
        val held = pages.takeIf { asked == shapeRead && !isStaleFromCache && !includeHidden }.orEmpty()
        val saved = taps.saved()
        val read = attempt(api) {
            val newest = api.readChatList(isArchived, asked.isByPerson, asked.sources, held = held.firstOrNull(), includeHidden = includeHidden)
            if (newest === held.firstOrNull()) return@attempt held
            buildList {
                add(newest)
                while (size < held.size) add(api.readChatList(isArchived, asked.isByPerson, asked.sources, before = last().earlier ?: break, includeHidden = includeHidden))
            }
        } ?: return@withLock false
        if (epoch != hiddenEpoch() || includeHidden != showsHiddenInLife()) return@withLock false
        // He left the tab meanwhile (`keepNewest`).
        seenEarlierCursors.clear()
        pages = if (held.isNotEmpty() && pages.size < held.size) read.take(1) else read
        shapeRead = asked
        isStaleFromCache = false
        loadedAt = Instant.now()
        taps.settle(saved)
        if (asked.sources == null) every = pages
        // Offline launch cache: first page of the default unarchived list only, stripped of message words, never when revealed.
        if (!isArchived && !includeHidden && asked == ChatListShape() && cache != null && !showsHiddenInLife() && epoch == hiddenEpoch()) {
            runCatching { LifeAPI.json.encodeToString(read.first().withoutMessageWords()) }
                .getOrNull()?.let { cache.write(api.pairingId, CACHE_NAME, it) }
        }
        isEarlierMissing = false
        true
    }

    /** The row `key` is the last on screen: near the end, the next page is read. */
    suspend fun reached(key: String) {
        if (isNearEnd(key)) readEarlier { isNearEnd(key) }
    }

    /** The next page, his Try again too. `isWanted`: still, once what was being read is. */
    suspend fun readEarlier(isWanted: () -> Boolean = { true }): Unit = reading.withLock {
        val cursor = pages.lastOrNull()?.earlier
        val api = api()
        val includeHidden = showsHiddenInLife()
        val epoch = hiddenEpoch()
        if (cursor == null || api == null || !isWanted()) return@withLock
        if (cursor in seenEarlierCursors) {
            pages = pages.dropLast(1) + pages.last().copy(earlier = null)
            return@withLock
        }
        isReadingEarlier = true
        isEarlierMissing = false
        val read = try {
            api.readChatList(isArchived, shapeRead.isByPerson, shapeRead.sources, before = cursor, includeHidden = includeHidden)
        } catch (_: LifeError) {
            null
        } finally {
            isReadingEarlier = false
        }
        // Paired again meanwhile, reveal mode/epoch changed, or he left the tab (`keepNewest`): it would follow nothing.
        if (api()?.pairingId != api.pairingId || pages.lastOrNull()?.earlier != cursor || epoch != hiddenEpoch() || includeHidden != showsHiddenInLife()) return@withLock
        if (read == null) {
            isEarlierMissing = true
            return@withLock
        }
        val existingKeys = pages.flatMapTo(mutableSetOf()) { page -> page.chats.map { it.key } }
        val addedCount = read.chats.count { it.key !in existingKeys }
        val nextCursor = paginationNextCursor(cursor, read.earlier, addedCount, seenEarlierCursors)
        seenEarlierCursors += cursor
        pages = if (addedCount <= 0) {
            pages.dropLast(1) + pages.last().copy(earlier = nextCursor)
        } else {
            pages + read.copy(earlier = nextCursor)
        }
    }

    /** One that failed waits for his tap, or for the list to be read again. */
    private fun isNearEnd(key: String): Boolean {
        // Another shape's rows, until its own are read.
        if (!isShapeRead || isEarlierMissing || pages.last().earlier == null) return false
        return rows.indexOfFirst { it.key == key } >= rows.size - FROM_END
    }

    /** He is elsewhere: only the newest page is kept up to date, however far down he went. */
    fun keepNewest() {
        pages = pages.take(1)
        every = every.take(1)
        seenEarlierCursors.clear()
        isEarlierMissing = false
    }

    /** Clears all in-memory pages and optionally disk cache after a hide/reveal reset (#5468). */
    fun purgeInMemoryAndDisk(clearDisk: Boolean = true) {
        pages = emptyList()
        every = emptyList()
        seenEarlierCursors.clear()
        loadedAt = null
        isEarlierMissing = false
        isStaleFromCache = false
        taps.forget()
        problem = null
        failuresInARow = 0
        if (clearDisk) cache?.clear()
    }

    fun forget() {
        pages = emptyList()
        loadedAt = null
        seenEarlierCursors.clear()
        isEarlierMissing = false
        isStaleFromCache = false
        every = emptyList()
        taps.forget()
        problem = null
        failuresInARow = 0
        cache?.dropOthers()
    }

    /** What `read` answered; null when it failed, or when another Life was paired meanwhile. */
    private suspend fun <T> attempt(api: LifeAPI, read: suspend () -> T): T? {
        val (answer, error) = try {
            read() to null
        } catch (e: LifeError) {
            null to e
        }
        if (api()?.pairingId != api.pairingId) return null
        problem = error?.reason
        failuresInARow = if (error == null) 0 else failuresInARow + 1
        return answer
    }

    companion object {
        const val CACHE_NAME = "chat_list.json"
        private const val FROM_END = 15
    }
}

/** The pictures of the chats on screen, the last `KEPT` he scrolled past. */
class ChatPictures(private val api: () -> LifeAPI?, private val decode: (ByteArray) -> ImageBitmap? = ::pictureOf) {
    private val shown = mutableStateMapOf<String, ImageBitmap>()
    /** Every id asked, the last wanted last. One Life had no picture for is here only, and not asked again. */
    private val wanted = LinkedHashSet<String>()
    private val reading = Mutex()

    operator fun get(id: String?): ImageBitmap? = shown[id]

    /** Reads the ones of `ids` not read yet. One that failed is asked again the next time it is wanted. */
    suspend fun want(ids: List<String>): Unit = reading.withLock {
        val api = api() ?: return@withLock
        // One id Life would refuse, and it refuses them all.
        val asked = ids.filter(PICTURE_ID::matches).distinct()
        val missing = asked.filterNot(wanted::contains)
        for (batch in missing.chunked(PICTURES_AT_ONCE)) {
            val read = try {
                api.readPictures(batch)
            } catch (_: LifeError) {
                return@withLock
            }
            val pictures = withContext(Dispatchers.Default) { read.mapNotNull { (id, bytes) -> decode(bytes)?.let { id to it } } }
            if (api()?.pairingId != api.pairingId) return@withLock
            wanted += batch
            shown += pictures
        }
        wanted -= asked.toSet()
        wanted += asked
        val gone = wanted.take((wanted.size - KEPT).coerceAtLeast(0)).toSet()
        wanted -= gone
        shown -= gone
    }

    fun forget() {
        shown.clear()
        wanted.clear()
    }

    internal companion object {
        const val KEPT = 200
        val PICTURE_ID = Regex("[0-9a-f]{32}")
    }
}
