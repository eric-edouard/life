// The same fixtures in all three directions. Dictation problems match ServerAPI/Dictation.swift.
const text = "When does the library close?";
const long = "When does the library close on Saturday? I want to return the books before meeting my friend for lunch. Is there a drop box if I arrive too late?";
const tell = "I moved it to Thursday at 10.";
const item = "Bike service, Tuesday 1 Dec";
export const groups = [
  { label: "Compose", scenes: [
    { id: "empty", title: "Empty", note: "No rotating suggestions. Tap the field or hold the microphone." },
    { id: "focus", title: "Keyboard · empty", keyboard: true, note: "The field rises above the keyboard; the thread stays above it." },
    { id: "typed", title: "Keyboard · words", keyboard: true, text, note: "Send lights when there are words. The keyboard closes on send." },
    { id: "long", title: "Multiline", text: long, keyboard: true, note: "Grows upward to five lines, then scrolls within the field." },
    { id: "edited", title: "Draft after keyboard dismissal", text, note: "Words remain editable; no request has been sent." },
  ]},
  { label: "Dictate", scenes: [
    { id: "starting", title: "Opening microphone", phase: "starting", note: "No timer or live bars until speech is heard." },
    { id: "listen", title: "Listening · silence", phase: "listening", note: "You can cancel, pause, or send. No moving bars during silence." },
    { id: "speech", title: "Listening · words inking in", phase: "listening", heard: "When does the library close", speaking: true, note: "Live words appear above the meter. No timer or caret." },
    { id: "insert", title: "Dictating at the caret", phase: "listening", text: "When does the library close?", heard: "on Saturday", insert: true, speaking: true, note: "Speech lands at the saved caret, preserving existing words." },
    { id: "held", title: "Holding to talk", phase: "listening", heard: "When does the library close", speaking: true, held: true, note: "Release to pause. Slide up to send; accessible Send is always available." },
    { id: "armed", title: "Slide up · armed to send", phase: "listening", heard: text, speaking: true, armed: true, note: "Release sends after words land; slide back to disarm." },
    { id: "landing", title: "Paused · final words arriving", phase: "writing", heard: text, note: "Bars stop. A quiet activity mark replaces the mic; no Writing label." },
    { id: "send-landing", title: "Send · final words arriving", phase: "writing", heard: text, sending: true, note: "The send control shows activity; no double send while words land." },
    { id: "landed", title: "Dictation landed", text, note: "Words are editable before Send. Keyboard stays dismissed." },
    { id: "cancel", title: "Dictation cancelled", text: "When does the library", note: "Only the current run is dropped. Previously typed words remain." },
    { id: "nothing", title: "Nothing heard", note: "Returns to the empty field; nothing sent." },
  ]},
  { label: "Dictation recovery", scenes: [
    { id: "mac", title: "Mac did not answer", problem: "Your Mac did not answer.", fix: "Try again", note: "The same recording can be retried. Typed words remain." },
    { id: "not-written", title: "Words not written", problem: "Not written. Please say it again.", fix: "Speak again", text: "When does the library", note: "A fresh run, not a silent resend." },
    { id: "refused", title: "Microphone permission refused", problem: "Life cannot use the microphone.", fix: "Open Settings", refused: true, note: "Type instead, or use the Settings destination." },
    { id: "busy-mic", title: "Microphone busy", problem: "The microphone is busy. Try again after your call.", note: "No false retry in progress. Type instead." },
    { id: "start-fail", title: "Microphone could not start", problem: "Dictation could not start. Try again.", note: "Try the microphone again, or type." },
  ]},
  { label: "Ask and answer", scenes: [
    { id: "working", title: "Working · empty field", turn: "working", note: "Stop replaces both keys only while the draft is empty. Tap the text area to start another ask." },
    { id: "working-typed", title: "Working · another draft", turn: "working", text: "Can I return books after closing?", keyboard: true, note: "The field is editable while Life works. With words present, the usual keys return." },
    { id: "slow", title: "Working · slow read", turn: "slow", note: "One quiet line; no tool trace or invented estimate." },
    { id: "stopped", title: "Stopped", turn: "stopped", note: "The original words stay. The field is ready again." },
    { id: "offline", title: "Offline · queued ask", turn: "offline", note: "Words stay in their own turn while the Mac is out of reach." },
    { id: "failed", title: "Ask failed", turn: "failed", note: "The original ask and reason stay. Retry the ask, or type another." },
    { id: "answer", title: "Answer · useful follow-ups", turn: "answer", note: "Only the latest answer shows two or three useful follow-ups. They send as words, not decisions." },
    { id: "suggestion", title: "Follow-up sent", turn: "followup", note: "The chosen words head a new turn. The previous follow-ups belong to the previous answer." },
  ]},
  { label: "Words in context", scenes: [
    { id: "word-choice", title: "Own words · question", turn: "own-words", text: "Around 4 pm", keyboard: true, note: "A worded option starts an editable sentence in the field; sending creates a turn." },
    { id: "voice-name", title: "Name a voice", turn: "name-voice", keyboard: true, note: "The opened voice item asks for a name. The ordinary field takes those words." },
    { id: "voice-name-typed", title: "Name a voice · match", turn: "name-voice", keyboard: true, text: "Morgan", note: "Existing name matches appear on the item, not in a floating panel. A choice updates the item in place." },
    { id: "voice-named", title: "Voice named", turn: "named", note: "The name updates the item, with no extra turn or blocking step." },
  ]},
  { label: "Tell Life about an opened item", scenes: [
    { id: "item", title: "Opened item", turn: "item", note: "Tell Life belongs to the opened item, not the folded row." },
    { id: "tell-empty", title: "Armed · joined capsule", turn: "item", telling: item, note: "The pill is selected; one joined capsule names the item and has an explicit cancel." },
    { id: "tell-typed", title: "Armed · typing", turn: "item", telling: item, text: tell, keyboard: true, note: "The named context stays visible while typing." },
    { id: "tell-voice", title: "Armed · dictating", turn: "item", telling: item, phase: "listening", heard: tell, speaking: true, note: "Speech remains about the named item. Cancel the run independently of the context." },
    { id: "tell-cancel", title: "Context cancelled", turn: "item", text: tell, note: "The context is removed; unsent text stays in the ordinary field." },
    { id: "tell-working", title: "Sent · stays on item", turn: "telling", note: "Processing appears only on the item's pill; the thread does not jump." },
    { id: "tell-answer", title: "Tell Life · answer", turn: "told", note: "Life answers in a normal turn headed by the exact prefixed words." },
  ]},
];
export const scenes = groups.flatMap(g => g.scenes);
export const example = { text, long, tell, item };
