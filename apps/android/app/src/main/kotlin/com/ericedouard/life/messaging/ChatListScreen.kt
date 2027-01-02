package com.ericedouard.life.messaging

import android.content.Context
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListItemInfo
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.ericedouard.life.App
import com.ericedouard.life.R
import com.ericedouard.life.answers.signInPINRef
import com.ericedouard.life.cards.CardPage
import com.ericedouard.life.cards.hisClock
import com.ericedouard.life.settings.MacStep
import com.ericedouard.life.settings.SettingsOpening
import com.ericedouard.life.settings.hiddenInLifeAction
import com.ericedouard.life.settings.SettingsPath
import com.ericedouard.life.settings.SettingsView
import com.ericedouard.life.settings.openSettings
import com.ericedouard.life.settings.phone.ComputerStepSheet
import com.ericedouard.life.shell.READING_WIDTH
import com.ericedouard.life.ui.Brand
import com.ericedouard.life.ui.DesignBasic
import com.ericedouard.life.ui.Face
import com.ericedouard.life.ui.LocalDesign
import com.ericedouard.life.ui.LocalOpenLink
import com.ericedouard.life.ui.Panel
import com.ericedouard.life.ui.Pill
import com.ericedouard.life.ui.QuietNote
import com.ericedouard.life.ui.body
import com.ericedouard.life.ui.heading
import com.ericedouard.life.ui.isLargeText
import com.ericedouard.life.ui.small
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import java.io.IOException
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap

/** A list of his chats, his or the archived one: in Life's order, what is wrong with a network over it, the way to the
 * archived ones under it. */
@Composable
internal fun ChatListScreen(
    app: App, list: ChatListModel, padding: PaddingValues, openArchived: () -> Unit = {}, filters: @Composable () -> Unit = {},
) {
    val scope = rememberCoroutineScope()
    val state = rememberLazyListState()
    val rows = list.rows
    KeepPlace(state, rows)
    var isPulled by remember { mutableStateOf(false) }
    val clock = hisClock()
    val now by produceState(Instant.now()) {
        while (true) {
            delay(60_000)
            value = Instant.now()
        }
    }
    LaunchedEffect(state, list) {
        snapshotFlow { Triple(state.layoutInfo.visibleItemsInfo.lastChat, list.rows.size, list.isEarlierMissing) }.distinctUntilChanged()
            .collect { (key) -> if (key != null) list.reached(key) }
    }
    LaunchedEffect(state, list) {
        snapshotFlow { list.rows.drop(state.firstVisibleItemIndex.minus(ROWS_AROUND).coerceAtLeast(0)).take(3 * ROWS_AROUND).flatMap { it.pictures } }
            .distinctUntilChanged().collect { if (it.isNotEmpty()) app.chats.pictures.want(it) }
    }
    LaunchedEffect(state) {
        // Another choice of chats starts at its top.
        snapshotFlow { app.chats.sources to app.chats.isByPerson }.drop(1).collect { state.scrollToItem(0) }
    }
    val refresh = {
        isPulled = true
        scope.launch {
            try {
                list.refresh()
            } finally {
                isPulled = false
            }
        }
        Unit
    }
    Column(Modifier.padding(top = padding.calculateTopPadding())) {
        filters()
        PullToRefreshBox(isPulled, onRefresh = refresh) {
            val newest = list.newest
            val canMark = app.thread.outOfReachSince == null
            val openLink = LocalOpenLink.current
            val gutter = LocalDesign.current[DesignBasic.Gutter].dp
            val troubleKey = newest?.networks
                ?.filter { it.state in setOf("signed_out", "connecting", "down") }
                ?.joinToString(",") { "${it.source}:${it.state}" }
                ?.takeIf { canMark && it.isNotEmpty() }
            LaunchedEffect(troubleKey) { if (troubleKey != null) app.store.settingsModel.refreshIntegrations() }
            LazyColumn(Modifier.fillMaxSize(), state, contentPadding = PaddingValues(top = 8.dp, bottom = padding.calculateBottomPadding()), horizontalAlignment = Alignment.CenterHorizontally) {
                val line = Modifier.widthIn(max = READING_WIDTH).fillMaxWidth().padding(horizontal = gutter)
                // One item, there from the start: the list keeps its first row in place, and what came in over it would go unseen.
                item("head") {
                    Column(line.padding(vertical = 6.dp), Arrangement.spacedBy(12.dp)) {
                        newest?.networks?.forEach { network ->
                            NetworkNoticeRow(app, network, isReachable = canMark)
                        }
                        list.staleBecause?.takeIf { canMark }?.let { Notice("These chats may be old", it) }
                    }
                }
                when {
                    newest == null -> item("nothing read") {
                        Column(line.padding(vertical = 12.dp), Arrangement.spacedBy(16.dp)) {
                            QuietNote(list.problem ?: "Reading your chats…")
                            if (list.problem != null) Pill("Try again", primary = false, onClick = refresh)
                        }
                    }
                    newest.networks.isEmpty() -> item("empty") {
                        Column(line, horizontalAlignment = Alignment.CenterHorizontally) {
                            Empty("Connect your chats", "Read and answer them here", Modifier)
                            Pill("Choose an app", primary = true) { app.openSettings(SettingsOpening(listOf(SettingsPath.MessagingNetworks))) }
                        }
                    }
                    rows.isEmpty() && !list.isShapeRead -> item("nothing read") { Box(line.padding(vertical = 12.dp)) { QuietNote("Reading your chats…") } }
                    rows.isEmpty() && list.isArchived -> item("empty") { Empty("Nothing archived", "Chats you archive in Life show here", line) }
                    rows.isEmpty() && app.chats.sources?.size == 1 -> item("empty") {
                        val name = networkName(app.chats.sources.orEmpty().first())
                        Empty("No chats on $name yet", "Chats from $name show here", line)
                    }
                    rows.isEmpty() -> item("empty") { Empty("No chats here yet", "Chats from your networks show here", line) }
                }
                items(rows, key = ChatRow::key, contentType = { CHAT }) { row ->
                    val isMuted = row.isMuted(now)
                    val rowTime = remember(row.last.at, now, clock.zone) { clock.rowTime(row.last.at, now) }
                    val mark: (ChatMark) -> Unit = { app.store.scope.launch { app.chats.mark(row, it) } }
                    var isMenuOpen by remember { mutableStateOf(false) }
                    SwipeForMarks(row, canMark, line.animateItem(), mark) {
                        // Opaque: what the swipe does stands under it.
                        Box(Modifier.fillMaxWidth().background(Brand.current.page)) {
                            ChatRowView(
                                // Out from his tap on Send of a message that takes its place, as in its chat.
                                if (row.draft?.requestForOwner in app.chats.replacedDrafts) row.copy(draft = null) else row,
                                rowTime, isMuted, row.typingLine(app.chats.typingIn(row)), row.target?.let { app.chats.notSaved(it) }?.words,
                                app.chats.pictures, openMenu = { isMenuOpen = true },
                            ) { row.target?.let { app.pages.open(ChatPage(it, row.name)) } }
                            ChatMarksMenu(
                                row, isMuted, canMark, receiptNote(app.chats.sent(row.receipts)), isMenuOpen, { isMenuOpen = false },
                                openLink = openLink,
                                hiddenAction = row.hiddenInLifeAction(app.hiddenInLife),
                                onToggleHidden = { action ->
                                    if (action.isHidden) app.showInLife(action.target) else app.hideInLife(action.target)
                                },
                                outOfReachReason = app.thread.outOfReachReason,
                                mark = mark,
                            )
                        }
                    }
                }
                if (list.isReadingEarlier) {
                    item("earlier") { CircularProgressIndicator(Modifier.padding(16.dp).size(24.dp), color = Brand.current.muted) }
                }
                if (list.isEarlierMissing) {
                    item("earlier missing") {
                        Column(line.padding(vertical = 12.dp), Arrangement.spacedBy(12.dp)) {
                            QuietNote("Older chats couldn’t be read.")
                            Pill("Try again", primary = false) { scope.launch { list.readEarlier() } }
                        }
                    }
                }
                if (newest != null && !list.isArchived && newest.archivedCount > 0) {
                    item("archived") {
                        Box(
                            line.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = openArchived),
                            contentAlignment = Alignment.CenterStart,
                        ) { BasicText("Archived (${newest.archivedCount})", style = body(Brand.current.muted)) }
                    }
                }
            }
        }
    }
}

/** A list holds its first row on screen in place, and follows it when a message takes it to the top: here he stays where he reads. */
@Composable
private fun KeepPlace(state: LazyListState, rows: List<ChatRow>) {
    val before = remember { arrayOf(rows) }
    // Before the rows are laid out again, when the list still says where he was.
    SideEffect {
        val first = state.firstVisibleItemIndex - ITEMS_OVER_ROWS
        if (before[0] !== rows && isTakenUp(before[0].map { it.key }, rows.map { it.key }, first)) {
            state.requestScrollToItem(state.firstVisibleItemIndex, state.firstVisibleItemScrollOffset)
        }
        before[0] = rows
    }
}

/** Whether the row at `first` went over one that stood above it. */
internal fun isTakenUp(before: List<String>, now: List<String>, first: Int): Boolean {
    val place = before.getOrNull(first)?.let(now::indexOf)?.takeIf { it >= 0 } ?: return false
    return before.take(first).any { now.indexOf(it) > place }
}

/** "head". */
private const val ITEMS_OVER_ROWS = 1

private const val CHAT = "chat"

/** The last chat on screen. What stands under the chats comes and goes as they are read, and says nothing of where he is. */
internal val List<LazyListItemInfo>.lastChat: String? get() = lastOrNull { it.contentType == CHAT }?.key as? String

/** How many rows past the first on screen have their pictures ready, and as many more under it as fill it. */
private const val ROWS_AROUND = 10

/** Single conversation identity used across chat list, header, info, and forward sheet (`ChatFace`, #5412). */
data class ChatFaceIdentity(
    val name: String,
    val isOrganization: Boolean,
    val pictureId: String?,
    val isGroup: Boolean,
) {
    companion object {
        fun of(name: String, partyKind: String?, picture: ChatPicture?, isGroup: Boolean): ChatFaceIdentity =
            ChatFaceIdentity(
                name = name,
                isOrganization = !isGroup && partyKind == "organization",
                pictureId = picture?.oneID,
                isGroup = isGroup,
            )
    }
}

private val ChatRow.pictures: List<String> get() = picture.ids

/** Only the conversation's own image (`oneID`); participant stacks never represent the group (#5412). */
internal val ChatPicture?.ids: List<String> get() = listOfNotNull(this?.oneID)

@Composable
internal fun Notice(title: String, detail: String) = Panel {
    Column(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(2.dp)) {
        BasicText(title, style = heading(Brand.current.ink))
        BasicText(detail, style = small(Brand.current.muted))
    }
}

/**
 * Done at the computer, seen by the step's sheet or on coming back: what it stopped is read again, once. A step no longer
 * offered stays awaited until his settings say it is done, as its sheet reads it (`ComputerStepStage`: a messaging app's step
 * is gone once the computer did its part). A refresh cut short stays due (the iPhone's `ComputerStepReturn`).
 */
@Composable
internal fun RefreshOnceStepIsDone(source: String, step: MacStep?, view: SettingsView?, isReachable: Boolean, refresh: suspend () -> Unit) {
    var offered by remember(source) { mutableStateOf<String?>(null) }
    LaunchedEffect(source, step?.id) { step?.let { offered = it.id } }
    val isDone = isReachable && view != null && offered?.let { id ->
        view.macStep(id)?.let { it.status == MacStep.Status.Done } ?: id.startsWith("network:")
    } == true
    LaunchedEffect(source, isDone) {
        if (isDone) {
            refresh()
            offered = null
        }
    }
}

/** Shared by the chat list and chat info: offers Reconnect, Show sign-in PIN or the computer's own step when eligible (A205). */
@Composable
internal fun NetworkNoticeRow(app: App, network: ListedNetwork, isReachable: Boolean) {
    val settings = app.store.settingsModel
    val integrations = settings.integrations
    val pinRef = if (isReachable && network.state == "signed_out") {
        app.thread.page?.card("fix:signed-out/${network.source}")?.takeIf { it.isAnswerable }?.card?.signInPINRef(network.source)
    } else null
    val action = if (isReachable) network.reconnectAction(integrations, pinRef, settings.view) else null
    val step = (action as? NetworkAction.ComputerStep)?.step
    // Over the list it outlives the notice: his sheet still says it is done once the network is back.
    var opened by remember(network.source) { mutableStateOf<MacStep?>(null) }
    opened?.let {
        ComputerStepSheet(app, it.id, isRepair = it.status == MacStep.Status.Broken || settings.view?.isStopped(it.id) == true) { opened = null }
    }
    LaunchedEffect(network.source, network.state, isReachable) {
        if (isReachable && network.state == "signed_out") settings.refresh()
    }
    RefreshOnceStepIsDone(network.source, step, settings.view, isReachable) {
        settings.refreshIntegrations()
        app.chats.list.refresh()
    }
    val (title, detail) = (if (isReachable) network.noticeFor(integrations) else network.notice) ?: return
    Panel {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}, Arrangement.spacedBy(2.dp)) {
                BasicText(title, style = heading(Brand.current.ink))
                BasicText(detail, style = small(Brand.current.muted))
            }
            when (action) {
                is NetworkAction.ShowPin -> Pill("Show PIN", primary = true) { app.pages.open(CardPage(action.ref)) }
                is NetworkAction.Reconnect -> Pill("Reconnect", primary = true) {
                    app.openSettings(SettingsOpening(listOf(SettingsPath.ReconnectNetwork(action.source, action.label))))
                }
                is NetworkAction.ComputerStep -> Pill(if (action.isAccess) "Allow access" else "Set up", primary = true) { opened = action.step }
                null -> {}
            }
        }
    }
}

@Composable
private fun Empty(title: String, detail: String, modifier: Modifier) {
    val brand = Brand.current
    Column(
        modifier.padding(top = 48.dp, bottom = 24.dp).semantics(mergeDescendants = true) {},
        Arrangement.spacedBy(8.dp), Alignment.CenterHorizontally,
    ) {
        Box(Modifier.size(FACE).background(brand.tint, CircleShape), contentAlignment = Alignment.Center) {
            Icon(painterResource(R.drawable.ic_chat), contentDescription = null, tint = brand.muted)
        }
        BasicText(title, style = heading(brand.ink))
        BasicText(detail, style = body(brand.muted).copy(textAlign = TextAlign.Center))
    }
}

// The look of a row. What it says is `ChatRowLines`.

private const val MENU = "Pin, mute, archive and more"
private val FACE = 52.dp
private val MARK = 18.dp

/** One chat: its face with its networks' marks, its name over its newest message, its time over what is unread. */
@Composable
private fun ChatRowView(
    row: ChatRow, time: String, isMuted: Boolean, typing: String?, notSaved: String?, pictures: ChatPictures, openMenu: () -> Unit, open: () -> Unit,
) {
    val brand = Brand.current
    val haptics = LocalHapticFeedback.current
    fun openMenuByHand() {
        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        openMenu()
    }
    val isLarge = isLargeText
    // A muted chat asks nothing of him.
    val new = if (isMuted) brand.muted else brand.ink
    val timeStyle = small(if (row.isUnread) new else brand.muted)
    Row(
        Modifier.clearAndSetSemantics {
            text = AnnotatedString(listOfNotNull(row.spoken(time, isMuted, typing), notSaved).joinToString(". "))
            role = Role.Button
            onClick { open(); true }
            onLongClick(MENU) { openMenuByHand(); true }
        }.combinedClickable(onLongClickLabel = MENU, onLongClick = ::openMenuByHand, onClick = open).padding(vertical = 10.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        ChatFace(row.name, row.picture, row.partyKind, row.networks, pictures, isGroup = row.isGroup)
        Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                // As wide as the time leaves, so the time keeps the edge however short the name.
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                    BasicText(
                        row.name, Modifier.weight(1f, fill = false), maxLines = if (isLarge) 2 else 1, overflow = TextOverflow.Ellipsis,
                        style = heading(brand.ink).copy(fontWeight = if (row.isUnread) FontWeight.SemiBold else FontWeight.Normal),
                    )
                    if (isMuted) Mark(R.drawable.ic_muted, 14.dp, Modifier.padding(start = 6.dp))
                }
                if (!isLarge) {
                    if (row.marks.pinned != null) Mark(R.drawable.ic_pinned, 14.dp, Modifier.padding(start = 8.dp))
                    BasicText(time, Modifier.padding(start = 6.dp), style = timeStyle)
                }
            }
            if (isLarge) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    BasicText(time, style = timeStyle)
                    if (row.marks.pinned != null) Mark(R.drawable.ic_pinned, 14.dp, Modifier.padding(start = 8.dp))
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                SecondLine(row, typing, Modifier.weight(1f))
                if (row.unread > 0) {
                    BasicText(
                        row.unreadCount, Modifier.background(new, CircleShape).padding(horizontal = 7.dp, vertical = 1.dp),
                        style = small(brand.page).copy(fontWeight = FontWeight.SemiBold),
                    )
                } else if (row.marks.markedUnread) {
                    Box(Modifier.padding(top = 5.dp, end = 5.dp).size(10.dp).background(new, CircleShape))
                }
            }
            if (notSaved != null) BasicText(notSaved, style = small(brand.flag))
        }
    }
}

@Composable
private fun SecondLine(row: ChatRow, typing: String?, modifier: Modifier) {
    val brand = Brand.current
    val style = small(brand.muted).copy(fontSize = body(brand.muted).fontSize * 0.88f)
    Row(modifier, Arrangement.spacedBy(6.dp)) {
        val draft = row.draft.takeIf { typing == null }
        val icon = previewIcon(row.last.kind).takeIf { typing == null }
        when {
            draft != null -> BasicText("Draft", style = style.copy(color = brand.ai, fontWeight = FontWeight.SemiBold))
            icon != null -> Mark(icon, 16.dp, Modifier.padding(top = 2.dp))
        }
        // Two lines on every row, so the list keeps one rhythm.
        BasicText(
            typing ?: draft?.preview ?: row.previewLine, minLines = 2, maxLines = 2, overflow = TextOverflow.Ellipsis,
            style = if (draft != null) style.copy(color = brand.ai) else style,
        )
    }
}

private fun previewIcon(kind: String): Int? = when (kind) {
    "photo", "gif" -> R.drawable.ic_photo
    "video" -> R.drawable.ic_camera
    "voice" -> R.drawable.ic_wave
    "file" -> R.drawable.ic_doc
    else -> null
}

@Composable
private fun Mark(icon: Int, size: Dp, modifier: Modifier) =
    Icon(painterResource(icon), contentDescription = null, modifier.size(size), tint = Brand.current.muted)

/** Single conversation avatar (never a participant stack) with optional network marks at the corner (#5412). */
@Composable
internal fun ChatFace(
    name: String,
    picture: ChatPicture?,
    partyKind: String?,
    networks: List<String>,
    pictures: ChatPictures,
    isGroup: Boolean = false,
    size: Dp = FACE,
) {
    val brand = Brand.current
    val identity = ChatFaceIdentity.of(name, partyKind, picture, isGroup)
    Box(Modifier.size(size)) {
        Face(identity.name, identity.isOrganization, identity.pictureId?.let(pictures::get), size)
        if (networks.isNotEmpty()) {
            val markSize = if (size < FACE) (size * 0.35f).coerceAtLeast(14.dp) else MARK
            Row(Modifier.align(Alignment.BottomEnd).offset(4.dp, 2.dp)) {
                networks.forEach { NetworkMark(it, Modifier.background(brand.page, CircleShape).padding(2.dp).size(markSize)) }
            }
        }
    }
}

/** A network's own mark, from the one set every app of Life draws (`assets/marks/networks`). */
@Composable
fun NetworkMark(network: String, modifier: Modifier, fallback: (@Composable () -> Unit)? = null) {
    val context = LocalContext.current
    val mark = remember(network) { networkMark(context, network) }
    when {
        mark != null -> Image(mark, contentDescription = null, modifier)
        fallback != null -> fallback()
        else -> Icon(painterResource(R.drawable.ic_chat), contentDescription = null, modifier, tint = Brand.current.muted)
    }
}

private val networkMarks = ConcurrentHashMap<String, ImageBitmap>()

private fun networkMark(context: Context, network: String): ImageBitmap? = networkMarks[network] ?: try {
    context.assets.open("$network.png").use { BitmapFactory.decodeStream(it) }?.asImageBitmap()?.also { networkMarks[network] = it }
} catch (_: IOException) {
    null
}

/** As small in memory as it is drawn: 216 points of no transparency. */
internal fun pictureOf(bytes: ByteArray): ImageBitmap? = BitmapFactory.decodeByteArray(
    bytes, 0, bytes.size, BitmapFactory.Options().apply { inPreferredConfig = android.graphics.Bitmap.Config.RGB_565 },
)?.asImageBitmap()
