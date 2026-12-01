import {
	DocumentBlock,
	DraftBlock,
	EdgeView,
	ItemRow,
	ItemsBlock,
	StepsLine,
	WhichPersonBlock,
} from "../system/index.js";
import { esc, MARK, pie, tick } from "../system/parts.js";
import { groups, items } from "./moments.js";

const layouts = {
	next: [
		"Next move",
		"Recommended. The decision comes first, with its reason directly beneath the row you open.",
	],
	source: [
		"From the conversation",
		"Read the original words first. The relevant items unfold underneath that exchange.",
	],
	time: [
		"As it happened",
		"A dated margin puts each item beside its arrival time. Open it to read what happened next.",
	],
};
const all = Object.assign({}, ...Object.values(groups));
const inGroup = (s, name) => Object.hasOwn(groups[name], s);
const button = (label, go, primary = false) =>
	"<button data-pill " +
	(primary ? "data-primary " : "") +
	'data-go="' +
	esc(go) +
	'">' +
	esc(label) +
	"</button>";
const actions = (...buttons) =>
	"<div data-actions>" + buttons.join("") + "</div>";
const meta = (text) => "<p data-meta>" + text + "</p>";
const body = (html) => "<div data-body>" + html + "</div>";
const box = (html) => "<div data-box>" + html + "</div>";
const icon = (mark, label, go) =>
	'<button data-icon aria-label="' +
	label +
	'" data-go="' +
	go +
	'">' +
	mark +
	"</button>";
const moment = document.querySelector("#moment"),
	layout = document.querySelector("#layout"),
	theme = document.querySelector("#theme");
for (const [name, group] of Object.entries(groups)) {
	const opt = document.createElement("optgroup");
	opt.label = name;
	for (const [id, title] of Object.entries(group))
		opt.append(new Option(title, id));
	moment.append(opt);
}
for (const [id, [title]] of Object.entries(layouts))
	layout.add(new Option(title, id));
const mic =
	'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
const voices = [
	"We can pull the first print after lunch.",
	"Leave the drying rack by the window.",
];
const receipts = {
	already: "Room choice already recorded",
	closed: "Workshop closed",
	contested: "Another draft is open for Kit",
	recipient: "Choose which Kit you mean",
	undoName: "One voice left",
	nameFailed: "Name wasn’t saved",
	later: "Later · tomorrow at nine",
	skipped: "Skipped",
	waiting: "Waiting on Ada",
	looking: "Looking for the key return",
	unseen: "No receipt yet · I’ll check again",
	seen: "Keys returned",
	queued: "Waiting for your connection",
	conflict: "Choice dropped · the room was booked",
	busy: "Reserving the room…",
	failed: "The room wasn’t reserved",
	work: pie(0.15) + "About 20 minutes",
	progress: pie(0.65) + "About 8 minutes left",
	stalled: "Stopped hearing back at 14:12",
	stopped: "Stopped",
	done: "Bright room reserved",
	old: "Withdrawn · the workshop was called off",
	expired: "The hold ended at four",
	replaced: "Ada offered a different room",
	unknown: "Status unavailable",
	editing: "Changing the wording…",
	hold: "Waiting to send",
	cancelled: "Cancelled before sending",
	sending: "Sending to Kit…",
	sent: "Sent to Kit",
	final: "Sent to Kit",
	delete: "Sent to Kit",
	deleting: "Deleting the message…",
	deleted: "Deleted for everyone",
	deny: "Couldn’t delete it · still in the chat",
	unsent: "Message wasn’t sent",
	uncertain: "Delivery unconfirmed",
	stale: "Kit wrote again before you sent it",
	named: "One voice left",
	unnamed: "Left unnamed",
	media: "Marked as recorded audio",
	last: "Both voices named",
	away: "Bright room reserved",
	late: "Ada replied at 14:20",
	closing: "Print workshop",
	rate: "Bright room reserved",
	rated: "Bright room reserved",
	dismissed: "Bright room reserved",
};
const completed = new Set(
	"seen done away rate rated dismissed sent final deleted last closed already".split(" "),
);
const closed = new Set("old expired replaced stale conflict".split(" "));
const details = {
	already: "You chose the bright room at 14:10. Ada has your answer.",
	later: "I’ll ask again tomorrow at nine.",
	skipped: "You passed on this choice.",
	waiting: "Ada is checking whether the room is free.",
	looking: "Checking the studio’s return receipt.",
	unseen: "The studio hasn’t recorded the keys yet.",
	seen: "The studio recorded the return at 15:10.",
	queued: "Your room choice will be checked before it goes.",
	conflict:
		"The studio booked the room while you were offline. Your choice didn’t go through.",
	busy: "The studio is checking availability.",
	failed: "The studio didn’t accept the reservation. You can try again.",
	work: "Two of six sheets checked.",
	progress: "Four of six sheets checked.",
	stalled: "Four sheets were checked. The last two are still unchecked.",
	stopped: "Four sheets were checked before you stopped.",
	done: "Ada is holding the bright room for tomorrow.",
	old: "The studio cancelled this session.",
	expired: "The studio released the room at four.",
	replaced: "The first room lost its daylight slot.",
	unknown: "Life hasn’t received a readable update for this item.",
};
const chatText = "Six sheets of cotton paper, please.";
function chat(s) {
  if(s==="contested")return meta("Your other draft stays held until you finish the open reply.")+button("Open reply","draft");
  if(s==="recipient")return actions(button("Kit · paper supplier","draft"),button("Kit · framer","framer"));
  if(s==="framer")return meta("The paper request names the supplier. No draft is ready for the framer.")+button("Choose recipient","recipient");
	const revised = ["editing", "revised"].includes(s);
	const displayed =
		current.draftText ||
		(s === "revised" ? "Could you bring six cotton sheets? Thanks!" : chatText);
	const sent = [
		"sent",
		"final",
		"delete",
		"deleting",
		"deleted",
		"deny",
	].includes(s);
	const recent = [{ text: "How much paper should I pack?", at: "13:05" }];
	if (sent)
		recent.push({
			sender: { ref: "me" },
			text: s === "deleted" ? "This message was deleted." : displayed,
			at: "13:08",
		});
	if (s === "stale")
		recent.push({ text: "I already packed eight sheets.", at: "13:09" });
	const avatar =
		"data:image/svg+xml," +
		encodeURIComponent(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><text x="20" y="28" font-size="24" font-family="system-ui" text-anchor="middle" fill="linen">K</text></svg>',
		);
	const preview = DraftBlock({
		face: avatar,
		channel: "whatsapp",
		to: "Kit",
		recent,
		text: sent || s === "stale" ? undefined : displayed,
	});
	const copy = {
		hold: "You can cancel while the message is held.",
		cancelled: "Nothing was sent.",
		sending: "Waiting for the chat to confirm.",
		unsent: "The chat rejected the message. Send again when you’re ready.",
		uncertain:
			"The chat didn’t confirm delivery. Check it before doing anything else.",
		stale: "The earlier draft is out of date.",
		delete: "Delete this exact message from the chat for both of you?",
		deny: "The chat declined the deletion.",
	};
	let controls = "";
	if (["draft", "revised", "unsent", "cancelled"].includes(s))
		controls = actions(
			button("Send", "hold", true),
			button("Later", "later"),
			button("Warmer", "editing"),
		);
	if (s === "hold") controls = button("Cancel", "cancelled");
	if (s === "sent" || s === "deny")
		controls = button("Delete for everyone", "delete");
	if (s === "delete")
		controls = actions(button("Keep", "sent"), button("Delete", "deleting"));
	return (
		(revised ? meta("Earlier draft · " + chatText) : "") +
		preview +
		(copy[s] ? "<p>" + copy[s] + "</p>" : "") +
		controls
	);
}
function voice(s, typed) {
  if(s==="nameFailed") return meta("Your choice didn’t reach Life. The voice is still unnamed.")+button("Try again","guess");
  if(s==="undoName")return meta(tick+"Ada · named")+actions(button("Undo","guess"),button("Next voice","named"));
	if (["last", "unnamed", "media"].includes(s))
		return "<p>" + esc(receipts[s]) + ".</p>";
	const second = ["another", "named"].includes(s);
	const naming = ["naming", "match", "fresh"].includes(s);
	const name = typed ?? (s === "match" ? "Ad" : s === "fresh" ? "Fern" : "");
	const person = ["Ada", "Kit"].filter(
		(p) => name && p.toLowerCase().startsWith(name.toLowerCase()),
	);
	const answers = naming
		? meta("Type or say their name below.") +
			actions(
				...person.map((p) => button(p, "identify:" + p)),
				...(name.trim() && !person.includes(name.trim())
					? [button(name.trim() + " · new person", "identify:" + name.trim())]
					: []),
				button("Back", "guess"),
				button("Leave unnamed", "unnamed"),
			)
		: actions(
				button(
					s === "self"
						? "It’s me"
						: s === "noguess" || s === "silent"
							? "Say their name"
							: second
								? "It’s Kit"
								: "It’s Ada",
					s === "noguess" || s === "silent"
						? "naming"
						: second
							? "last"
							: "named",
					true,
				),
				...(s === "noguess" || s === "silent"
					? []
					: [button("Someone else", "naming")]),
				button("Not a person", "media"),
				button("Later", "later"),
			);
	return (
		(s === "named" ? meta(tick + "Named " + esc(current.named || "Ada")) : "") +
		(s === "silent"
			? ""
			: box(
					'<div data-actions><button data-play="' +
						Number(second) +
						'" data-pill aria-label="Play recorded words">▷</button> <span data-words>' +
						voices[Number(second)] +
						"</span></div>" +
						button("Another moment", second ? "guess" : "another"),
				)) +
		(!naming && !["noguess", "silent"].includes(s)
			? meta(
					s === "self"
						? "Sounds like your voice."
						: second
							? "Kit spoke about the drying rack."
							: "Ada mentioned pulling the first print.",
				)
			: "") +
		answers
	);
}
function identify(s) {
	if (inGroup(s, "A message")) return "note";
	if (inGroup(s, "Voices")) return "voice";
	if (["looking", "seen", "unseen"].includes(s)) return "keys";
	if (["work", "progress", "stalled", "stopped", "handed"].includes(s))
		return "proof";
	return ["closing","closed"].includes(s) ? "close" : "room";
}
function expanded(s, id, v) {
	const item = items[id];
	if (s === "later" && id !== "room")
		return meta("I’ll ask again tomorrow at nine.");
	if (id === "voice") return voice(s, current.typed);
	if (id === "note") return chat(inGroup(s, "A message") || s==="framer" ? s : "draft");
	if (s === "tell") return button("Tell Life", "noop", true);
	if (s === "thinking") return meta("Tell Life · thinking…");
	if (s === "closed") return meta(tick + "Workshop closed");
	if (["rate", "rated", "dismissed"].includes(s))
		return (
			"<p>Ada is holding the room for tomorrow.</p>" +
			(s === "rate"
				? meta("How am I doing?") +
					actions(
						...["Not good", "Good", "Great"].map((x) => button(x, "rate:" + x)),
						button("Dismiss", "dismissed"),
					)
				: s === "rated"
					? meta(esc(current.rating || "Good") + " · Thanks")
					: "")
		);
	if (s === "late")
		return "<p>Ada replied, “The room is yours until five.”</p>";
	if (s === "away")
		return "<p>You chose the bright room from the notification.</p>";
	if (details[s])
		return (
			"<p>" +
			details[s] +
			"</p>" +
			({
				failed: button("Try again", "busy"),
				work: button("Stop", "stopped"),
				progress: button("Stop", "stopped"),
				stalled: button("Check again", "progress"),
			}[s] || "")
		);
	const reason = "<p>" + item[3] + "</p>",
		evidence = meta(item[4]);
	return (
		(v === "source" ? evidence + reason : reason + evidence) +
		actions(
			button(
				item[5],
				id === "keys"
					? "looking"
					: id === "proof"
						? "work"
						: id === "close"
							? "closed"
							: "busy",
				true,
			),
			button("Later", "later"),
			button("Tell Life", "tell"),
		)
	);
}
let current;
function row(id, s, v, defaultOpen = false, instance = id) {
	const item = items[id],
		opened = current.open[instance] ?? defaultOpen;
	const basic = ["list", "multi", "copies", "held", "one", "voices"].includes(
		s,
	);
	const status =
		receipts[s] ??
		(id === "voice"
			? opened
				? "Heard today at 13:42"
				: "From your conversations"
			: id === "keys"
				? 'Studio · <em class="td">tonight</em>'
				: id === "close"
					? "Print workshop"
					: item[1] + ' · <em class="td">today</em>');
	const title =
		id === "voice" && opened && !["last", "media", "unnamed"].includes(s)
			? "Who is this?"
			: item[0];
	const mark =
		'<span style="color:var(--fg);background:var(--tint);border-radius:50%;width:2.5rem;height:2.5rem;display:grid;place-items:center">' +
		(item[1]
			? esc(item[1][0])
			: '<span data-icon style="background:none">' +
				MARK[id === "voice" ? "person" : "doc"] +
				"</span>") +
		"</span>";
	const alone = s === "one";
	const head = alone
		? "<h3>" + esc(title) + "</h3>"
		: ItemRow({
				title,
				mark,
				line: (completed.has(s) ? tick : "") + status,
				isOpen: opened,
				state: closed.has(s) ? "outdated" : s,
				attrs: 'data-fold-id="' + instance + '"',
			});
	const later =
		id === "keys" && !opened && s === "list"
			? button("Later", "keys-later")
			: "";
	const detail = opened
		? '<div data-item="' +
			id +
			'">' +
			body(expanded(basic && id === "voice" ? "guess" : s, id, v)) +
			"</div>"
		: "";
	const content = "<div data-fold>" + head + later + "</div>" + detail;
	return alone
		? box(content)
		: v === "time"
			? "<div data-time><time>" +
				item[2] +
				"</time><div>" +
				content +
				"</div></div>"
			: content;
}
const rows = (s, v) =>
	["room", "keys", "voice"]
		.map((id, i) => row(id, current.states[id] || s, v, s === "multi" && i < 2))
		.join("");
const noteStates = {
	offline: ["You’re offline", "What you do waits · since 14:10"],
	pending: ["You’re offline", "Two answers waiting · since 14:10"],
	mac: [
		"Your Mac isn’t answering",
		"Your answers are saved here · since 14:10",
	],
	back: ["You’re offline", tick + "Back · caught up"],
	flushed: ["You’re offline", tick + "Back online · two answers sent"],
};
function content(s, v) {
	if (s === "opening") return rows("list", v) + button("One more", "full");
	if (s === "full")
		return ["room", "keys", "proof", "voice"]
			.map((id) => row(id, current.states[id] || "list", v))
			.join("");
	if (["pager", "mix", "threaded", "earlier"].includes(s)) {
		const previous =
			meta("Earlier · 11:40") +
			box("<p>Where are the keys?</p><p>In the drawer by the press.</p>");
		const latest =
			meta("You asked which room was free.") + row("room", "one", v, true);
		if (s === "earlier") return previous + button("Latest turn", "pager");
		if (s === "threaded") return previous + latest;
		return (
			(s === "mix" ? previous : "") + latest + button("Earlier turn", "earlier")
		);
	}
	if (
		[
			"inline",
			"read",
			"situation",
			"goal",
			"broken",
			"sourceText",
			"known",
		].includes(s)
	) {
		const link = button("Print workshop", s === "inline" ? "read" : "inline");
		if (s === "known")
			return (
				"<p>The workshop starts at ten.</p>" +
				meta("The latest room confirmation couldn’t be read.") +
				button("Read again", "read")
			);
		if (s === "sourceText")
			return DocumentBlock({
				kind: "note",
				title: "Studio key box",
				lines: ["Brass set · box six", "Window latch beside the drying rack."],
			});
		if (s === "inline") return link;
		if (s === "read")
			return link + StepsLine({ verb: "Opening", what: "the workshop notes" });
		if (s === "broken")
			return (
				link +
				meta("Life couldn’t open the workshop.") +
				button("Try again", "read")
			);
		return (
			link +
			body(
				row("room", "list", v) +
					meta(
						s === "goal"
							? "Bring six finished prints to the fair."
							: "The paper is packed. The studio needs your room choice before four.",
					) +
					button("Studio note", "sourceText"),
			)
		);
	}
	if (noteStates[s]) {
		const [title, line] = noteStates[s];
		return ItemsBlock({ rows: [{ face: "!", title, line }] });
	}
	if (s === "empty" || s === "missing") return "";
	if (s === "pictures")
		return WhichPersonBlock({
			people: ["Ada", "Kit"].map((name) => ({
				name,
				line: name === "Ada" ? "Studio" : "Paper",
				face:
					'<span style="color:linen;width:100%;text-align:center">' +
					name[0] +
					"</span>",
				attrs: 'data-go="person:' + name + '"',
			})),
		});
	if (current.person)
		return box(
			"<h3>" +
				esc(current.person) +
				"</h3><p>" +
				(current.person === "Ada"
					? "Print room coordinator."
					: "Bringing the cotton paper.") +
				"</p>",
		);
	if (s === "closed") return meta(tick + "Print workshop closed");
	if (["question", "qwait", "qfail", "handed"].includes(s))
		return s === "handed"
			? row("proof", "progress", v, true)
			: s === "question"
				? StepsLine({ verb: "Reading", what: "the workshop note" })
				: s === "qfail"
					? meta("Your question didn’t go through.") +
						button("Try again", "question")
					: meta("Waiting · goes when you’re back");
	if (s === "told")
		return current.words
			? StepsLine({ verb: "Reading", what: "the workshop notes" })
			: "<p>Ada can keep the room open until five.</p>";
	if (s === "arrival")
		return (
			meta("Monday, 11 May") + "<p>The blue ink needed a second pass. All six prints are on the drying rack.</p>" + button("↓ New item", "one")
		);
	if (["list", "multi", "held"].includes(s))
		return (
			(s === "held" ? meta("While you were in your meeting") : "") + rows(s, v)
		);
	if (s === "copies")
		return (
			row("room", current.states.room || s, v, false, "first") +
			meta("Later in the thread") +
			row("room", current.states.room || s, v, false, "second")
		);
	if (s === "replaced") return row("room", s, v) + row("alternate", "list", v);
	if (s === "away")
		return (
			row("room", s, v) + meta("While you were away · bright room reserved")
		);
	return row(current.active || identify(s), s, v, s !== "voices");
}
const sources = {
	alternate: ["Ada’s message", "The upstairs room is free."],
	room: ["Studio note", "The bright room is free until four."],
	keys: ["Key box label", "Return the brass set to box six."],
	note: ["Packing list", "Cotton paper for tomorrow’s workshop."],
	proof: ["Print notes", "Check the borders on all six sheets."],
	voice: [
		"Workshop note",
		"First pull after lunch. Drying rack by the window.",
	],
	close: ["Closing note", "Prints packed. Brass keys returned."],
};
const headings = {
	opening: "Hi, Sam",
	full: "What needs you",
	pager: "The bright room is free.",
	mix: "The bright room is free.",
	threaded: "The bright room is free.",
	earlier: "The studio keys",
	inline: "The room is still on hold.",
	read: "The room is still on hold.",
	situation: "The room is still on hold.",
	goal: "The room is still on hold.",
	broken: "The room is still on hold.",
	sourceText: "From the studio",
	known: "Tomorrow at ten.",
	list: "The print workshop",
	empty: "Nothing needs you.",
	missing: "No workshop items left.",
	multi: "Before the first print",
	copies: "The room decision",
	held: "Back at the studio",
	one: "The room hold ends at four.",
	arrival: "Yesterday’s print run",
	away: "The room is yours.",
	late: "Ada wrote back.",
	closing: "The last task is done.",
	pictures: "Who’s at the workshop?",
	question: "Which room is free?",
	qwait: "Which room is free?",
	qfail: "Which room is free?",
	handed: "Check the margins for me.",
	told: "About Choose the print room: can we stay later?",
	closed: "The workshop is finished.",
};
const counts = {
	opening: 4,
	full: 4,
	list: 3,
	multi: 3,
	copies: 1,
	one: 1,
	held: 3,
	arrival: 1,
	closing: 1,
	voices: 1,
};
function specimen(s, v) {
	const id = current.active || identify(s),
		[source, quote] = sources[id];
	const title =
		(s === "told" && current.words
			? "About " + items[id][0] + ": " + current.words
			: "") ||
		current.person ||
		headings[s] ||
		(id === "voice"
			? "Voices from the workshop"
			: id === "note"
				? "Paper for tomorrow"
				: id === "proof"
					? "The proof sheets"
					: id === "keys"
						? "The studio keys"
						: "Tomorrow’s print room");
	const quiet =
		noteStates[s] ||
		[
			"empty",
			"missing",
			"told",
			"question",
			"qwait",
			"qfail",
			"handed",
		].includes(s) ||
		current.person;
	const intro = quiet
		? ""
		: v === "source"
			? box(meta(source) + "<blockquote>“" + quote + "”</blockquote>")
			: v === "time"
				? meta("Tuesday, 12 May")
				: "";
	const titleHtml =
		'<h2 data-title style="font-size:var(--text-' +
		(s === "opening" ? "greeting" : v === "next" ? "question" : v === "source" ? "profile" : "header") +
		')">' +
		esc(title) +
		"</h2>";
	const lead =
		s === "opening"
			? titleHtml
			: quiet
				? noteStates[s]
					? ""
					: titleHtml
				: v === "source"
					? intro + titleHtml
					: v === "time"
						? intro + titleHtml
						: titleHtml;
	const naming = ["naming", "match", "fresh"].includes(s),
		armed = s === "tell";
	const field =
		naming || armed
			? '<input aria-label="' +
				(naming ? "Speaker name" : "Tell Life about the room") +
				'" placeholder="' +
				(naming ? "Type their name" : "About "+esc(items[id][0])+"…") +
				'" value="' +
				esc(
					current.typed ?? (s === "match" ? "Ad" : s === "fresh" ? "Fern" : ""),
				) +
				'">' +
				(armed ? icon(MARK.up, "Submit words", "submit") : "")
			: "<span>Ask Life</span>" + mic;
	const count =
		counts[s] ??
		(completed.has(s) || closed.has(s) || noteStates[s] || quiet ? 0 : 1);
	return (
		'<div data-phone class="life-system" style="color-scheme:inherit;--r:var(--panel-radius)">' +
		EdgeView({
			state: ["offline", "mac", "pending"].includes(s)
				? "still"
				: s === "thinking"
					? "working"
					: "rest",
		}) +
		"<div data-top>" +
		icon(
			String(count),
			"Open waiting items",
			count === 0
				? "empty"
				: count === 4
					? "full"
					: count === 3
						? "list"
						: count === 1
							? "one"
							: "list",
		) +
		'<span data-icon role="img" aria-label="Pendant connected">◉</span></div><section data-scroll tabindex="0" aria-label="Thread">' +
		lead +
		content(s, v) +
		"</section>" +
		(armed ? meta(esc(items[id][0])) : "") +
		"<footer>" +
		field +
		"</footer></div>"
	);
}
const board = document.querySelector("#board");
let sessions = {};
function fresh(s) {
	return { s, open: {}, states: {} };
}
function draw(v, keep = false) {
	current = sessions[v];
	const el = board.querySelector('[data-layout="' + v + '"]');
	const y = keep ? el.querySelector("[data-scroll]")?.scrollTop : 0;
	el.querySelector("[data-stage]").innerHTML = specimen(current.s, v);
	el.querySelector("[data-scroll]").scrollTop = y || 0;
}
function reset() {
	sessions = {};
	board.replaceChildren();
	for (const [v, [name, description]] of Object.entries(layouts)) {
		if (layout.value !== "all" && layout.value !== v) continue;
		const el = document.createElement("article");
		el.dataset.layout = v;
		el.innerHTML =
			"<h2>" + name + "</h2><p>" + description + "</p><div data-stage></div>";
		board.append(el);
		sessions[v] = fresh(moment.value);
		draw(v);
	}
}
const players = new Map();
function stop(v) {
	players.get(v)?.pause();
	players.delete(v);
}
function play(v, index, control) {
	if (players.has(v)) {
		stop(v);
		control.textContent = "▷";
		control.setAttribute("aria-label", "Play recorded words");
		return;
	}
	const audio = new Audio(
		new URL("./moment-" + index + ".m4a", import.meta.url),
	);
	players.set(v, audio);
	const words = voices[index].split(" "),
		line = control.closest("[data-box]").querySelector("[data-words]");
	audio.ontimeupdate = () => {
		const n = Math.floor((audio.currentTime / audio.duration) * words.length);
		line.innerHTML = words
			.map((w, i) => (i === n ? "<strong>" + w + "</strong>" : w))
			.join(" ");
	};
	const finish = () => {
		players.delete(v);
		control.textContent = "▷";
		control.setAttribute("aria-label", "Play recorded words");
		line.textContent = voices[index];
	};
	audio.onended = finish;
	audio
		.play()
		.then(() => {
			control.textContent = "Ⅱ";
			control.setAttribute("aria-label", "Pause recorded words");
		})
		.catch(() => {
			finish();
			line.textContent = voices[index] + " · Audio unavailable";
		});
}
board.addEventListener("click", (e) => {
	const el = e.target.closest("article"),
		b = e.target.closest("button,a");
	if (!el || !b) return;
	const v = el.dataset.layout,
		st = sessions[v];
	current = st;
	if (b.hasAttribute("data-play")) return play(v, Number(b.dataset.play), b);
	if (b.matches("a")) {
		e.preventDefault();
		b.closest("[data-body]").querySelector(".cb-cl")?.scrollIntoView({block:"nearest"});
		return;
	}
	if (b.dataset.foldId) {
		st.open[b.dataset.foldId] = b.getAttribute("aria-expanded") !== "true";
		draw(v, true);
		return;
	}
	const go = b.dataset.go;
	const item = b.closest("[data-item]")?.dataset.item;
	if (item) st.active = item;
	if (!go || go === "noop") return;
	if (go === "hold" && st.s === "revised")
		st.draftText = "Could you bring six cotton sheets? Thanks!";
	stop(v);
	if (go === "keys-later") {
		st.states.keys = "later";
		draw(v, true);
		return;
	}
	if (go.startsWith("person:")) {
		st.person = go.slice(7);
		st.s = "person";
		draw(v);
		return;
	}
	if (go.startsWith("rate:")) {
		st.rating = go.slice(5);
		st.s = "rated";
	} else if (go.startsWith("identify:")) {
		st.named = go.slice(9);
		st.s = "named";
	} else if (go === "submit") {
		if (!st.typed?.trim()) return;
		st.words = st.typed;
		st.s = "thinking";
	} else if (
		["list", "multi", "held", "copies", "opening", "full"].includes(st.s) &&
		item &&
		["later", "busy", "looking"].includes(go)
	) {
		st.states[item] = go;
		draw(v, true);
		if (go !== "later")
			setTimeout(() => {
				if (sessions[v] === st && st.states[item] === go) {
					st.states[item] = go === "busy" ? "done" : "seen";
					draw(v, true);
				}
			}, 1200);
		return;
	} else st.s = go;
	if (!item && ["list", "one", "full", "empty"].includes(st.s)) {
		sessions[v] = fresh(st.s);
	}
	st.open = {};
	st.typed = undefined;
	draw(v);
	const after = {
		read: "situation",
		busy: "done",
		hold: "sending",
		sending: "sent",
		editing: "revised",
		deleting: "deleted",
		thinking: "told",
		looking: "seen",
	};
	const before = st.s;
	if (after[before])
		setTimeout(
			() => {
				if (sessions[v] === st && st.s === before) {
					st.s = after[before];
					draw(v, true);
					if (st.s === "sending")
						setTimeout(() => {
							if (sessions[v] === st && st.s === "sending") {
								st.s = "sent";
								draw(v, true);
							}
						}, 1000);
				}
			},
			before === "hold" ? 3500 : 1200,
		);
});
board.addEventListener("input", (e) => {
	if (!e.target.matches("input")) return;
	const el = e.target.closest("article"),
		v = el.dataset.layout,
		st = sessions[v];
	st.typed = e.target.value;
	if (st.s === "tell") return;
	current = st;
	el.querySelector("[data-body]").innerHTML = voice("naming", st.typed);
});
board.addEventListener("keydown", (e) => {
	if (e.key === "Enter" && e.target.matches("input"))
		e.target.parentElement.querySelector("button")?.click();
});
function choose() {
	for (const v of players.keys()) stop(v);
	reset();
}
moment.onchange = layout.onchange = choose;
theme.onchange = () =>
	(document.documentElement.dataset.theme = theme.value.toLowerCase());
reset();
