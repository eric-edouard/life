import {
	AskCard,
	ItemRow,
	QuestionBlock,
	PlaceBlock,
	StepsLine,
} from "../system/index.js";
import { esc, MARK, pie, tick } from "../system/parts.js";

const glyph = (path) =>
	`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const marks = [
	glyph('<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/>'),
	glyph('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>'),
	MARK.pin,
	glyph(
		'<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v4M8 21h8"/>',
	),
	glyph(
		'<path d="M12 20S3 14 3 8a5 5 0 0 1 9-2 5 5 0 0 1 9 2c0 6-9 12-9 12Z"/>',
	),
];
const mark = (svg) =>
	`<span class="xib" aria-hidden="true" style="flex:none">${svg}</span>`;
const text = (value) => `<div>${esc(value)}</div>`;
const quiet = (value) =>
	`<div style="color:var(--muted);font-size:var(--text-line)">${esc(value)}</div>`;
const head = (value) =>
	`<div style="font-size:var(--text-profile);font-weight:650;line-height:1.2">${esc(value)}</div>`;
const title = (value) =>
	`<b style="font-size:var(--text-title);font-weight:650">${esc(value)}</b>`;
const tile = (html) => `<div class="box">${html}</div>`;
const button = (label, action, primary = false) =>
	QuestionBlock({
		answers: [label],
		recommended: primary ? label : undefined,
		attrs: `data-action="${esc(action)}"`,
	});
const pill = (label, action, primary = false) =>
	`<button type="button" data-action="${esc(action)}" style="min-height:2.75rem;min-width:2.75rem;padding-inline:.8rem;border-radius:100vw;background:var(--${primary ? "fg" : "tint"});color:var(--${primary ? "on" : "fg"});font-weight:650;font-size:var(--text-body)">${esc(label)}</button>`;
const options = (arr, selected, action) =>
	arr
		.map(
			([label, sub], i) =>
				`<button type="button" data-action="${action}" data-i="${i}" aria-pressed="${i === selected}" style="display:flex;align-items:start;gap:.75rem;text-align:left;width:100%;min-height:2.75rem;padding:.75rem;border-radius:var(--block-radius);background:var(--${i === selected ? "tint" : "tile"})"><span aria-hidden="true" style="color:var(--fg)">${i === selected ? "●" : "○"}</span><span>${title(label)}${i === 0 ? '<span style="display:block;font-size:var(--text-heading);color:var(--ai)">Life’s pick</span>' : ""}${quiet(sub)}</span></button>`,
		)
		.join("");
const steps = (arr) =>
	`<ol style="margin:0;padding-inline-start:1.4em">${arr.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>`;
const perms = [
	{
		name: "Notifications",
		fresh: "Tell you when something needs you",
		allowed: "On · quiet during a Focus",
		off: "Off · turn on in Settings",
		limited: "Delivered quietly · turn on Banners",
		why: "I buzz only for what needs you: a reply, a payment, a time to leave. The rest waits here.",
		example: () =>
			tile(
				title("Life") +
					text("Ari asked if Friday still works. Your reply is ready."),
			),
		choices: [
			["Quiet during a Focus or call", "iPhone also asks for Focus status"],
			["Notify me only", "I may buzz during a Focus"],
		],
		fix: [
			"Tap Notifications",
			"Turn on Allow Notifications, Lock Screen and Banners",
		],
	},
	{
		name: "Your pendant",
		fresh: "Keeps what it hears on this iPhone",
		allowed: "Paired · battery 82%",
		off: "Bluetooth off · turn on in Settings",
		skipped: "No pendant · skipped",
		why: "A pendant hears your day, so you never take notes. Your phone reaches it over Bluetooth.",
		example: () =>
			tile(
				title("“Testing, this is Niko, in the kitchen.”") +
					quiet("Heard by your pendant, written on your Mac."),
			),
		choices: [
			["Omi", "The round one"],
			["Limitless Pendant", "The small square one"],
			["I don’t have one", "No Bluetooth needed"],
		],
		fix: ["Turn on Bluetooth"],
	},
	{
		name: "Location, always",
		fresh: "iPhone asks twice: “While Using”, then “Always”",
		allowed: "Always · each conversation gets its place",
		half: "Half done · when iPhone asks again, tap “Change to Always Allow”",
		off: "Off · choose Always in Settings",
		limited: "Only while the app is open · choose Always",
		approximate: "Approximate only · turn on Precise Location",
		why: "Each conversation gets the place it happened, and “where was I on Tuesday?” has an answer.",
		example: () =>
			tile(
				title("Coffee with Ari") +
					quiet("Tuesday · 10:20 to 10:55") +
					PlaceBlock({ name: "Café Juniper", address: "Example Square" }),
			),
		choices: [
			["Always", "Every conversation gets its place, even with the app closed"],
			["Only while the app is open", "Most pendant conversations get no place"],
		],
		fix: ["Tap Location", "Choose Always"],
	},
	{
		name: "Microphone",
		fresh: "Hold the mic and talk; I write what you say",
		allowed: "On",
		off: "Off · turn on in Settings",
		why: "Hold the mic in the field below, talk, let go: I write what you say. Only the words are kept.",
		example: () =>
			tile(
				quiet("You hold the mic and say") +
					title("“Remind me to call the plumber tomorrow at nine.”"),
			),
		fix: ["Turn on Microphone"],
	},
	{
		name: "Apple Health",
		fresh: "Sleep and workouts",
		asked: "Asked · first read tomorrow morning",
		off: "Nothing came last night · check in Settings",
		why: "Sleep and workouts tell me how your days really go. Read only: I never write to Health.",
		example: () =>
			tile(
				text("Last night · Slept 7 h 10") +
					text("Saturday · Ran 5.2 km in 31 min"),
			),
		fix: ["Tap Health, then Data Access", "Tap Life, then Turn On All"],
	},
];
const fresh = ["fresh", "fresh", "fresh", "fresh", "fresh"];
const mixed = ["allowed", "allowed", "limited", "fresh", "off"];
const all = ["allowed", "allowed", "allowed", "allowed", "asked"];
const withStatus = (i, s) => fresh.map((x, j) => (i === j ? s : x));
const scenes = [];
const add = (id, label, kind, props = {}, note = "") =>
	scenes.push({ id, label, kind, ...props, note });
for (const [id, label] of [
	["start", "Before scanning"],
	["invalid", "Invalid pasted link"],
	["confirm", "Confirm the Mac"],
	["working", "Checking the connection"],
	["done", "Paired"],
	["fail", "Mac not reached"],
	["partial", "Mac paired, voice connection failed"],
])
	add(`pair-${id}`, label, "pair");
add("setup-loading", "Reading setup on first launch", "loading");
add("welcome", "First greeting", "setup", { states: fresh, greeting: true });
add("mixed", "Permissions: partly configured", "setup", { states: mixed });
add("all", "Permissions: all asked", "setup", { states: all });
for (const [i, p] of perms.entries()) {
	add(`why-${i}`, `${p.name}: Why?`, "setup", { states: fresh, open: i });
	if (i !== 1)
		add(`permission-${i}-asking`, `${p.name}: asking`, "setup", {
			states: fresh,
			asking: i,
			focus: i,
		});
	for (const state of [
		"off",
		"limited",
		"approximate",
		"half",
		"allowed",
		"asked",
		"skipped",
	])
		if (p[state])
			add(`permission-${i}-${state}`, `${p.name}: ${state}`, "setup", {
				states: withStatus(i, state),
				open: ["off", "limited", "approximate"].includes(state) ? i : undefined,
			});
}
for (const [id, label] of [
	["notifications", "Allow notifications"],
	["focus", "Share Focus status"],
	["bluetooth", "Allow Bluetooth"],
	["location-first", "First location prompt"],
	["location-second", "Second location prompt"],
	["microphone", "Allow microphone"],
	["health", "Health access"],
	["settings", "Return from iOS Settings"],
	["local-network", "Allow local network"],
])
	add(
		`ios-${id}`,
		`iOS: ${label}`,
		"native",
		{ native: id },
		"Illustrative system-owned surface; the prompt itself is not a design choice.",
	);
for (const [id, label] of [
	["looking", "Looking for pendant"],
	["pairing", "Found it, pairing"],
	["timeout", "Pendant did not answer"],
	["busy", "Pendant held by another app"],
	["paired", "Pendant paired"],
])
	add(`pendant-${id}`, label, "setup", {
		states: withStatus(1, id === "paired" ? "allowed" : "fresh"),
		pendant: id,
		focus: 1,
	});
for (const [id, label] of [
	["empty", "Pick messaging apps"],
	["selected", "Two apps selected"],
	["busy", "Signing in one at a time"],
	["partial", "One connected, one not yet"],
	["failed", "None connected"],
	["done", "Both connected"],
	["left", "Messaging left for later"],
	["known", "Already connected: step skipped"],
])
	add(`apps-${id}`, label, "apps", { appState: id });
for (const [id, label] of [
	["starting", "Sign-in starting"],
	["form", "Sign-in form, empty"],
	["form-ready", "Sign-in form, ready"],
	["code", "Waiting for a code"],
	["qr", "Waiting for a QR scan"],
	["emoji", "Waiting for confirmation"],
	["web", "Network’s own sign-in page"],
	["sending", "Submitting sign-in"],
	["failed", "Sign-in failed"],
	["done", "Sign-in finished"],
	["cancel", "Sign-in closed"],
])
	add(`signin-${id}`, label, "signin", { sign: id });
for (const [id, label] of [
	["ask", "Tell Life what’s going on"],
	["typing", "First words in the field"],
	["speaking", "Dictating the first words"],
	["heard", "First words sent"],
	["working", "Life is working"],
	["reply", "First useful answer"],
	["failure", "First answer failed"],
	["left", "Interview left for later"],
	["resume", "Resume unfinished setup"],
	["complete", "Setup complete"],
])
	add(`interview-${id}`, label, "interview", { interview: id });
const variants = [
	[
		"A · One quiet list",
		"Recommended — one glance, less scrolling, closest to the picked setup.",
	],
	[
		"B · Open conversation",
		"Bare rows in the thread and more room for long explanations.",
	],
	[
		"C · Spacious tiles",
		"Separate quiet surfaces within the list; a wider action strip.",
	],
];
const choiceStore = new Map();
const appPicks = new Map();
function detail(p, i, status, variant) {
	const pick =
		choiceStore.get(`${variant}-${i}`) ?? (status === "skipped" ? 2 : 0);
	return `<div class="permission-detail">${text(p.why)}${p.example()}${i === 2 && ["fresh", "half"].includes(status) ? title("The iPhone asks twice") + steps(["First, now: Allow While Using App", "Then: Change to Always Allow"]) : ""}${p.choices && ["fresh", "skipped"].includes(status) ? title(i === 1 ? "Which one?" : "Your choice") + options(p.choices, pick, `choice-${i}`) : ""}${["off", "limited", "approximate"].includes(status) ? title("To change it") + steps(["Tap Settings on the row", ...(status === "approximate" ? ["Tap Location", "Turn on Precise Location"] : p.fix)]) : ""}${i === 4 && status === "fresh" ? quiet("The iPhone never tells an app what you refused, so I’ll know tomorrow morning.") : ""}</div>`;
}
function pendant(state) {
	const line = {
		looking: "Looking…",
		pairing: "Found it, pairing…",
		timeout: "It did not answer. Keep it close and hold its button again.",
		busy: "Another app may hold it. Close that connection and try again.",
		paired: "Paired · battery 82%",
	}[state];
	const failed = ["timeout", "busy"].includes(state);
	return tile(
		title("Your Omi") +
			`<div class="input-line">${state === "paired" ? tick : failed ? "" : pie(state === "pairing" ? 0.66 : 0.15)}<div style="color:var(--${failed ? "flag" : state === "paired" ? "ok" : "fg"})">${esc(line)}</div></div>`,
	);
}
function permissionList(s, v, open) {
	const states = s.states,
		done = states.filter((x) => !["fresh", "half"].includes(x)).length;
	const rows = perms
		.map((p, i) => {
			const status = states[i];
			const line = p[status] ?? p.fresh;
			const pairing = i === 1 && ["looking", "pairing"].includes(s.pendant),
				asking = s.asking === i;
			const retry = i === 1 && ["timeout", "busy"].includes(s.pendant);
			const rowAction = retry ? "pendant-looking" : `allow-${i}`;
			const act = asking
				? quiet("Asking…")
				: pairing
					? quiet("Pairing…")
					: status === "fresh"
						? pill(i === 1 ? "Pair" : "Allow", rowAction, true)
						: ["limited", "off", "approximate"].includes(status)
							? pill("Settings", "ios-settings")
							: "";
			const why = `<button type="button" data-action="why-${i}" aria-expanded="${open === i}" aria-label="Why ${esc(p.name)}?" style="min-height:2.75rem;min-width:2.75rem;color:var(--muted);font-size:var(--text-line);font-weight:650;margin-inline-start:.2rem">Why? ${open === i ? "⌃" : "⌄"}</button>`;
			const statusLine = `<div style="font-size:var(--text-line);color:var(--${["off", "limited", "approximate"].includes(status) ? "flag" : status === "allowed" ? "ok" : "muted"})">${esc(line)}</div>`;
			const words = title(p.name) + statusLine;
			let row;
			if (v === 0)
				row = `<div class="permission-line">${mark(marks[i])}<div>${title(p.name)} ${why}${statusLine}</div><div>${act}</div></div>`;
			else if (v === 1)
				row = `<div class="wide-line">${mark(marks[i])}<div>${words}</div></div><div class="wide-actions">${why}${act}</div>`;
			else
				row = tile(
					`<div class="wide-line">${mark(marks[i])}<div>${words}</div></div><div class="wide-actions" style="display:grid;grid-template-columns:auto minmax(0,1fr)">${why}${asking ? quiet("Asking…") : pairing ? quiet("Pairing…") : act ? button(status === "fresh" ? (i === 1 ? "Pair" : "Allow") : "Settings", status === "fresh" ? rowAction : "ios-settings", status === "fresh") : ""}</div>`,
				);
			return `<section data-permission="${i}">${row}${i === 1 && s.pendant ? pendant(s.pendant) : ""}${open === i ? detail(p, i, status, v) : ""}</section>`;
		})
		.join("");
	const header = title("Set up your phone") + quiet(`${done} of 5 done`);
	const body = `<div class="${v === 1 ? "roomy-list" : "setup-list"}">${rows}</div>`;
	return v === 0
		? AskCard({
				title: "Set up your phone",
				line: `${done} of 5 done`,
				mark: mark(MARK.check),
				body,
			})
		: `<div class="turn-stack"><div>${header}</div>${body}</div>`;
}
function packageTurn(v, heading, copy, body, actions = "") {
	if (v === 0)
		return AskCard({
			title: heading,
			line: copy,
			mark: mark(MARK.bubble),
			body,
			answers: actions,
		});
	if (v === 1)
		return (
			head(heading) +
			text(copy) +
			`<div class="turn-stack">${body}${actions}</div>`
		);
	return (
		`<div style="font-size:var(--text-question);font-weight:650;line-height:1.15">${esc(heading)}</div>` +
		quiet(copy) +
		tile(body) +
		actions
	);
}
function pair(s, v) {
	const id = s.id.slice(5),
		address = "studio-mac.example";
	const checks = (lines) =>
		lines
			.map(
				([a, b]) =>
					`<div class="input-line">${a === "ok" ? tick : a === "bad" ? '<span style="color:var(--flag)">!</span>' : pie(a === "busy" ? 0.5 : 0)}${text(b)}</div>`,
			)
			.join("");
	let h = "Pair with your Mac",
		copy = "Once, takes a minute.",
		body = "",
		actions = "";
	if (["start", "invalid"].includes(id)) {
		body =
			steps([
				"Open Life on your Mac.",
				"Scan the code on its last step with the Camera.",
			]) + button("Paste link", "pair-confirm");
		if (id === "invalid")
			body += text(
				"That link isn’t a pairing link. Scan the code on your Mac again.",
			);
	} else if (id === "confirm") {
		copy = address;
		body = tile(quiet("This phone will connect to") + title("Your Mac"));
		actions =
			button("Pair this phone", "pair-working", true) +
			button("Cancel", "pair-start");
	} else if (id === "working") {
		h = "Pairing";
		copy = address;
		body = checks([
			["ok", "The link is valid"],
			["busy", "The Mac accepts this phone"],
			["wait", "Your thread reads"],
		]);
		actions = StepsLine({ verb: "Checking", what: "your Mac" });
	} else if (id === "done") {
		h = "Paired";
		copy = address;
		body = checks([
			["ok", "The link is valid"],
			["ok", "The Mac accepts this phone"],
			["ok", "Your thread reads"],
		]);
		actions = button("Done", "welcome", true);
	} else {
		h = "Not paired";
		copy = address;
		body =
			checks(
				id === "partial"
					? [
							["ok", "Your thread reads"],
							["bad", "The voice connection did not answer"],
						]
					: [
							["ok", "The link is valid"],
							["bad", "The Mac did not accept this phone"],
						],
			) +
			text(
				id === "partial"
					? "Life is paired. The voice connection is not."
					: "Your Mac could not be reached. Check that it is awake and online.",
			);
		actions =
			button("Try again", "pair-working", true) +
			button("Cancel", "pair-start");
	}
	return packageTurn(v, h, copy, body, actions);
}
function apps(s, v) {
	const state = s.appState;
	if (state === "known") return interview({ interview: "ask" }, v);
	if (state === "left")
		return (
			head("Whenever you’re ready") +
			text("Sure. It waits with the rest, never a reminder.") +
			ItemRow({
				title: "Connect your messaging apps",
				line: "From setup · Later",
				mark: mark(MARK.bubble),
				attrs: 'data-action="apps-empty"',
			})
		);
	const isPicking = ["empty", "selected"].includes(state);
	const picks = appPicks.get(v) ?? new Set(state === "empty" ? [] : [0, 1]);
	const rows = ["Telegram", "Messenger", "Instagram"]
		.map((name, i) => {
			const selected = picks.has(i);
			if (!isPicking && !selected) return "";
			const result =
				state === "busy" && i === 0
					? "Signing in…"
					: (state === "done" && i < 2) || (state === "partial" && i === 0)
						? "Connected"
						: ["partial", "failed"].includes(state) && selected
							? "Not yet"
							: "";
			const control = `<button type="button" class="xib" aria-label="${selected ? "Unselect" : "Select"} ${name}" aria-pressed="${selected}" data-action="app-pick-${i}" ${isPicking ? "" : "disabled"}>${selected ? MARK.check : "○"}</button>`;
			const row = `<div class="permission-line">${control}<div>${title(name)}${result ? `<div style="color:var(--${result === "Connected" ? "ok" : "muted"});font-size:var(--text-line)">${result}</div>` : ""}</div>${result === "Connected" ? tick : ""}</div>`;
			return v === 2 ? tile(row) : row;
		})
		.join("");
	const action = isPicking
		? picks.size
			? button("Connect", "apps-busy", true)
			: button("Later", "apps-left", true)
		: state === "busy"
			? StepsLine({ verb: "Signing in", what: "to Telegram" })
			: state === "failed"
				? text("Sure. It waits with the rest, never a reminder.")
				: text("Done. Your connected chats arrive over the next hour.");
	return packageTurn(
		v,
		"Connect your messaging apps",
		"So I can read your chats and draft your replies: which of these do you use?",
		`<div class="roomy-list">${rows}</div>` +
			quiet("Nothing is sent in your name unless you say Send."),
		action,
	);
}
function signin(s, v) {
	const state = s.sign;
	let copy = "Connect Telegram to Life.",
		body = "",
		action = "";
	if (state === "starting")
		body = StepsLine({ verb: "Opening", what: "Sign in" });
	if (state === "form" || state === "form-ready") {
		body = tile(
			`<label>Phone number<input type="tel" placeholder="Example number" value="${state === "form-ready" ? "+1 202 555 0147" : ""}" readonly style="width:100%;min-height:2.75rem;font:inherit;color:var(--fg);background:var(--tint);border:0;border-radius:var(--control-radius);padding:.75rem"></label>`,
		);
		action =
			state === "form"
				? button("Continue", "signin-form-ready").replace(
						'<button type="button"',
						'<button type="button" disabled',
					)
				: button("Continue", "signin-sending", true);
	}
	if (state === "code") {
		body = tile(
			title("Enter the code in Telegram") +
				`<div style="font-size:var(--text-profile);font-family:var(--font-mono)">274 896</div>` +
				button("Copy", "signin-code") +
				quiet("Example code · waiting for Telegram to confirm"),
		);
		action = StepsLine({ verb: "Waiting", what: "for Telegram" });
	}
	if (state === "qr") {
		body = tile(
			title("Scan the code in your messaging app") +
				`<svg viewBox="0 0 21 21" role="img" aria-label="Illustrative code, not scannable" style="width:10rem;height:10rem;align-self:center;background:var(--fg);padding:.5rem;border-radius:var(--control-radius)"><g fill="var(--on)">${Array.from(
					{ length: 441 },
					(_, i) => i,
				)
					.filter((i) => (i * 17 + Math.floor(i / 21) * 13) % 11 < 5)
					.map(
						(i) =>
							`<rect x="${i % 21}" y="${Math.floor(i / 21)}" width="1" height="1"/>`,
					)
					.join("")}</g></svg>` +
				quiet("Example only · not scannable"),
		);
		action = StepsLine({ verb: "Waiting", what: "for the scan" });
	}
	if (state === "emoji") {
		body = tile(
			title("Confirm the matching symbols") +
				`<div style="font-size:var(--text-profile);text-align:center">● ◆ ▲</div>` +
				quiet("Example only"),
		);
		action = StepsLine({ verb: "Waiting", what: "for confirmation" });
	}
	if (state === "web") {
		copy = "Network’s own page · illustrative only";
		body = tile(text("Sign in using the app’s own sign-in page."));
		action = button("Close", "signin-cancel");
	}
	if (state === "sending")
		body = StepsLine({ verb: "Checking", what: "your sign-in" });
	if (state === "failed") {
		body = text(
			"Telegram did not accept the sign-in. Check the information and try again.",
		);
		action = button("Try again", "signin-form", true);
	}
	if (state === "done") {
		body = tick + text("Telegram connected.");
		action = button("Done", "apps-partial", true);
	}
	if (state === "cancel") {
		body = text(
			"Telegram was not connected. Your other connections are unchanged.",
		);
		action = button("Done", "apps-failed", true);
	}
	return packageTurn(
		v,
		state === "web" ? "Sign in to LinkedIn" : "Sign in to Telegram",
		copy,
		body,
		action,
	);
}
function interview(s, v) {
	const state = s.interview,
		question =
			"Tell me what’s going on in your life right now: what you’re working on, who matters, what you want this year.";
	if (state === "complete")
		return `<div style="font-size:var(--text-greeting);font-weight:650">Hi Niko</div>`;
	if (state === "left" || state === "resume")
		return (
			head("Hi Niko") +
			text("Sure. It waits with the rest, never a reminder.") +
			ItemRow({
				title: "Tell Life what’s going on",
				line: "From setup · Later",
				mark: mark(MARK.bubble),
				attrs: 'data-action="interview-ask"',
			}) +
			(state === "resume"
				? ItemRow({
						title: "Connect your messaging apps",
						line: "From setup · Later",
						mark: mark(MARK.bubble),
						attrs: 'data-action="apps-empty"',
					})
				: "")
		);
	if (["ask", "typing", "speaking"].includes(state))
		return packageTurn(
			v,
			"What should I know about you?",
			question,
			text("Just talk."),
			button("Later", "interview-left"),
		);
	const words =
		"I’m moving next month. Remind me to call the movers on Thursday.";
	if (state === "heard" || state === "working")
		return (
			`<div style="font-size:var(--text-question);font-weight:650;line-height:1.2">${esc(words)}</div>` +
			StepsLine({
				verb: state === "heard" ? "Heard" : "Finding",
				what: state === "heard" ? "" : "what needs to happen",
			})
		);
	if (state === "reply")
		return (
			quiet(words) +
			packageTurn(
				v,
				"Call the movers on Thursday",
				"Added to your list.",
				text("I’ll keep this on your list so it doesn’t get lost."),
			)
		);
	return packageTurn(
		v,
		"I couldn’t add that yet",
		words,
		text("Your words are here. Try again when Life is reachable."),
		button("Try again", "interview-working", true),
	);
}
const nativeCopy = {
	notifications: [
		"Allow notifications?",
		"Life can notify you when something needs you.",
		"Don’t Allow",
		"Allow",
	],
	focus: [
		"Share Focus Status?",
		"Life can stay quiet when you are in a Focus.",
		"Don’t Allow",
		"Allow",
	],
	bluetooth: [
		"Allow Bluetooth?",
		"Life uses Bluetooth to reach your pendant.",
		"Don’t Allow",
		"Allow",
	],
	"location-first": [
		"Allow Life to use your location?",
		"Each conversation gets the place it happened.",
		"Don’t Allow",
		"Allow Once",
		"Allow While Using App",
	],
	"location-second": [
		"Allow Life to use your location in the background?",
		"Keep adding places even with the app closed.",
		"Keep Only While Using",
		"Change to Always Allow",
	],
	microphone: [
		"Allow microphone access?",
		"Hold the mic and talk to Life.",
		"Don’t Allow",
		"Allow",
	],
	health: [
		"Health Access",
		"Choose what Life may read.",
		"Don’t Allow",
		"Allow",
	],
	settings: [
		"iOS Settings",
		"Return to Life after changing access.",
		"Back to Life",
	],
	"local-network": [
		"Allow local network access?",
		"Reach your Mac on this Wi-Fi.",
		"Don’t Allow",
		"Allow",
	],
};
function native(s, v) {
	const [h, copy, ...actions] = nativeCopy[s.native];
	const background =
		s.native === "local-network"
			? pair({ id: "pair-working" }, v)
			: permissionList({ states: s.native === "settings" ? mixed : fresh }, v);
	const result = {
		notifications: ["permission-0-off", "ios-focus"],
		focus: ["permission-0-allowed", "permission-0-allowed"],
		bluetooth: ["permission-1-off", "pendant-looking"],
		"location-first": [
			"permission-2-off",
			"permission-2-limited",
			"permission-2-half",
		],
		"location-second": ["permission-2-limited", "permission-2-allowed"],
		microphone: ["permission-3-off", "permission-3-allowed"],
		health: ["permission-4-asked", "permission-4-asked"],
		settings: ["mixed"],
		"local-network": ["welcome", "welcome"],
	}[s.native];
	const health =
		s.native === "settings"
			? tile(
					title("Life") +
						text("Location · While Using") +
						quiet("Choose Always in Location settings."),
				)
			: s.native === "health"
				? ["Sleep", "Workouts"]
						.map(
							(x) =>
								`<label style="display:flex;justify-content:space-between;align-items:center;min-height:2.75rem">${x}<input type="checkbox"></label>`,
						)
						.join("")
				: "";
	return (
		background +
		`<div role="dialog" aria-label="${esc(h)}" style="position:fixed;inset:0;z-index:12;display:grid;place-items:center;background:light-dark(color-mix(in srgb,var(--fg) 36%,transparent),color-mix(in srgb,var(--bg) 72%,transparent));padding:2rem;font-family:system-ui"><div style="background:var(--paper);border-radius:var(--panel-radius);padding:1.25rem;text-align:center;display:grid;gap:.75rem;max-width:100%">${title(h)}${text(copy)}${health}${actions.map((a, i) => button(a, result[i], a === actions.at(-1))).join("")}</div></div>`
	);
}
function renderScreen(s, v) {
	if (s.kind === "setup")
		return (
			(s.greeting
				? `<div style="font-size:var(--text-greeting);font-weight:650;line-height:1.1">Hi Niko</div>`
				: "") +
			(s.greeting
				? text(
						"I’m on your Mac now, reading your notes and calendar. Five things so I can help; leave any of them.",
					)
				: text("Five things so I can help; leave any of them.")) +
			permissionList(s, v, s.open) +
			(s.states.every((x) => !["fresh", "half"].includes(x))
				? text("That’s all I need on your phone.")
				: "")
		);
	if (s.kind === "loading")
		return (
			head("Hi Niko") +
			StepsLine({ verb: "Reading", what: "what your phone already allows" })
		);
	if (s.kind === "pair") return pair(s, v);
	if (s.kind === "apps") return apps(s, v);
	if (s.kind === "signin") return signin(s, v);
	if (s.kind === "native") return native(s, v);
	return interview(s, v);
}
const scene = document.querySelector("#scene"),
	theme = document.querySelector("#theme"),
	comparison = document.querySelector("#comparisons");
scene.innerHTML = scenes
	.map((s) => `<option value="${s.id}">${esc(s.label)}</option>`)
	.join("");
scene.value = new URLSearchParams(location.search).get("scene") ?? "welcome";
const active = () => scenes.find((s) => s.id === scene.value) ?? scenes[0];
let localOpen = new Map();
function draw() {
	const s = active(),
		t = theme.value;
	document.documentElement.dataset.theme = t;
	document.querySelector("#board").style.colorScheme = t;
	document.querySelector("#board").style.color = "var(--fg)";
	document.body.style.background = "var(--card)";
	document.querySelector("#notes").textContent =
		s.note ||
		"Tap a control to explore a simulated next state. Scroll within each phone for the rest of its turn.";
	comparison.innerHTML = variants
		.map(([name, desc], v) => {
			const effective = localOpen.has(v) ? { ...s, open: localOpen.get(v) } : s;
			const field =
				s.kind === "pair"
					? ""
					: `<div class="field" style="background:var(--tile)"><input aria-label="Ask Life" placeholder="Ask Life" value="${["typing", "speaking"].includes(s.interview) ? "I’m moving next month…" : ""}"><button class="xib" aria-label="${s.interview === "speaking" ? "Finish dictation" : s.interview === "typing" ? "Send" : "Microphone"}" data-action="${["typing", "speaking"].includes(s.interview) ? "interview-heard" : "interview-typing"}">${s.interview === "speaking" ? marks[3] : s.interview === "typing" ? MARK.up : marks[3]}</button></div>`;
			return `<article class="specimen" data-v="${v}"><h2>${name}</h2><p>${desc}</p><div class="viewport"><div class="ph life-system" style="color-scheme:${t};color:var(--fg);background:var(--bg)"><div class="sbar"><span>9:41</span><span>••• ▰</span></div>${s.kind === "pair" ? "" : `<div class="s-top"><button class="xib" aria-label="Waiting on you">${s.interview === "resume" ? 2 : ["left"].includes(s.interview) || s.appState === "left" ? 1 : 0}</button><button class="xib" aria-label="Pendant">${marks[1]}</button></div>`}<div class="stage turn-stack" style="${s.kind === "pair" ? "top:4rem;bottom:2.5rem" : s.interview === "complete" ? "align-content:center" : ""}">${renderScreen(effective, v)}</div>${field}<div class="home"></div></div></div></article>`;
		})
		.join("");
	for (const phone of comparison.querySelectorAll(".ph")) {
		const dialog = phone.querySelector('[role="dialog"]');
		if (dialog) phone.append(dialog);
	}
	resize();
	if (s.kind === "setup")
		for (const stage of comparison.querySelectorAll(".stage")) {
			const open = stage
				.querySelector('[aria-expanded="true"]')
				?.closest("[data-permission]");
			const focus =
				open ??
				(s.focus === undefined
					? null
					: stage.querySelector(`[data-permission="${s.focus}"]`));
			if (focus) stage.scrollTop = focus.offsetTop - 8;
		}
}
function resize() {
	for (const e of document.querySelectorAll(".viewport")) {
		const scale = Math.min(1, e.clientWidth / 390);
		e.style.height = `${844 * scale}px`;
		e.firstElementChild.style.setProperty(
			"transform",
			`scale(${scale})`,
			"important",
		);
		e.firstElementChild.style.width = "390px";
		e.firstElementChild.style.height = "844px";
		e.firstElementChild.style.left = `${Math.max(0, (e.clientWidth - 390 * scale) / 2)}px`;
	}
}
function go(id) {
	if (scenes.some((s) => s.id === id)) {
		scene.value = id;
		localOpen.clear();
		if (id !== "apps-busy") appPicks.clear();
		draw();
	}
}
scene.addEventListener("change", () => {
	localOpen.clear();
	appPicks.clear();
	draw();
});
theme.addEventListener("change", draw);
window.addEventListener("resize", resize);
comparison.addEventListener("click", (e) => {
	const b = e.target.closest("[data-action]");
	if (!b) return;
	const action = b.dataset.action,
		v = Number(b.closest("[data-v]").dataset.v),
		s = active();
	if (action.startsWith("why-") && s.kind === "setup") {
		const i = +action.slice(4);
		localOpen.set(
			v,
			(localOpen.has(v) ? localOpen.get(v) : s.open) === i ? undefined : i,
		);
		draw();
		return;
	}
	if (action.startsWith("app-pick-")) {
		const i = +action.slice(9),
			picks = appPicks.get(v) ?? new Set(s.appState === "empty" ? [] : [0, 1]);
		picks.has(i) ? picks.delete(i) : picks.add(i);
		appPicks.set(v, picks);
		draw();
		return;
	}
	if (action.startsWith("choice-")) {
		const i = +action.slice(7),
			picked = +b.dataset.i;
		choiceStore.set(`${v}-${i}`, picked);
		if (i === 1 && picked === 2) {
			go("permission-1-skipped");
			return;
		}
		draw();
		return;
	}
	if (action.startsWith("allow-")) {
		go(
			[
				"ios-notifications",
				"ios-bluetooth",
				"ios-location-first",
				"ios-microphone",
				"ios-health",
			][+action.slice(6)],
		);
		return;
	}
	go(action);
});
comparison.addEventListener("click", (e) => {
	if (e.target.closest("a")) e.preventDefault();
});
draw();
