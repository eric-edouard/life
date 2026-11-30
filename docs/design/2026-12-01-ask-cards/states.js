// Fictional Ask payloads. UI-only lifecycle, receipt and source samples are separate from the card contract.
const deadline = "2026-12-01T18:00:00+07:00";
const option = (id, label, acts = {}) => ({ id, label, ...acts });
const ask = (title, context, options, extra = {}) => ({
  title, ask: title, question: title.endsWith("?") ? title : title + "?", context, options, recommended: options[0].id,
  follow: [], deadline, links: [], onSilence: null, ...extra,
});
const yes = [option("yes", "Yes"), option("no", "No")];
const done = [option("done", "Mark as done"), option("drop", "Drop it")];
const send = [option("send", "Send", { outgoing: true }), option("drop", "Don't send")];
const paid = [option("paid", "I've paid", { looks: true }), option("drop", "Drop it")];
const draft = { to: "Mira Vale", channel: "whatsapp", text: "Saturday at 10 works. I’ll bring the sketches." };
const messages = [
  { sender: { ref: "mira" }, text: "Could we meet Saturday at 10 to go over the sketches?", at: "09:12" },
  { sender: { ref: "me" }, text: "Let me check.", at: "09:24" },
];
const amount = { kind: "amount", value: 85, currency: "EUR" };
const account = { kind: "account", holder: "Juniper Studio", bank: "Example Bank", number: "FICTIONAL-0000", scheme: "other" };
const reference = { kind: "text", label: "Reference", text: "JS-104", copy: true };
const booking = ask("Choose a pottery class", "Both have places on Saturday. The earlier class leaves your afternoon free.", [option("early", "Choose early"), option("late", "Choose late")], {
  needs: [{kind:"place", name:"Cedar Clay", address:"12 Fictional Lane"}],
});
const payment = ask("Pay the studio deposit", "Juniper Studio needs the deposit to hold your place for Saturday.", paid, {
  needs: [account, amount, reference, {kind:"app", name:"Example Bank"}], doneSeenBy:"payment",
});
const message = ask("Reply about Saturday", "Your calendar is free at 10.", send, {draft, edits:["Warmer","Shorter"], follow:["What’s left for Saturday?","Show my calendar"]});
const fix = ask("Allow Life to see photos", "Your Mac stopped sharing photos. Life can’t include them in your memory.", [option("mac","I'm at my Mac",{looks:true}),option("no","Not now")], {
  needs:[{kind:"access",steps:[{check:"photos",text:"Allow Life to see your photos"},{check:"disk_free",freeGb:10,text:"Free 10 GB for photo originals"}]}],doneSeenBy:"access",
});
const task = ask("Sign the workshop form", "Only you can sign the form. The studio needs it before Saturday.", done, { needs:[{kind:"link",vendor:"Workshop form",url:"https://studio.example/form"}] });
const date = ask("Add the studio visit", "Mira confirmed Saturday’s visit. It is not in your calendar.", [option("add","Add to calendar",{adds:true}),option("no","Don't add")], {
  needs:[{kind:"event",title:"Studio visit",start:"2026-12-05T10:00:00+07:00",end:"2026-12-05T11:30:00+07:00",place:"Juniper Studio",reminders:[30,1440]}],
});
const search = ask("Find nearby pottery classes", "A paid search can find 20 classes with prices and opening times. The estimate is based on 20 results.", [option("run","Run search",{runs:true}),option("no","Don't run")], {
  needs:[{kind:"apify",actor:"example/places",input:{query:"pottery classes",limit:20},what:"20 pottery classes",estimateUsd:0.12,maxUsd:0.5}],
});
const closing = ask("Close the studio visit", "The sketches were delivered, the invoice was paid and Mira confirmed everything is complete.", [option("end","Close it",{ends:"matter"}),option("no","Keep open")]);
const voice = ask("Name this voice", "At the studio, Saturday morning.", [option("yes","Yes"),option("other","Someone else",{takes:"note"})]);
const person = ask("Which Rowan?", "Two people named Rowan are in your contacts.", yes);
const paymentQr = ask("Pay the workshop fee", "The workshop sent a code for its reservation fee.", paid, {
  needs:[account,amount,{kind:"qr",source:"Juniper Studio’s message on Monday"}],doneSeenBy:"payment"
});
const call = ask("Call the workshop", "They can only confirm wheelchair access by phone.", done, {
  needs:[{kind:"text",label:"Number",text:"000 000 0000",copy:true},{kind:"text",label:"What to say",text:"Is the entrance step-free, and is there an accessible restroom?"}]
});
const plan = ask("Arrange the studio visit", "Mira is free Saturday. The workshop can hold the room until tonight.", [option("yes","Approve plan"),option("no","Not now")], {
  plan:[{by:"agent",text:"Prepare reservation",when:"Today"},{by:"owner",text:"Pay the deposit",when:"When the invoice arrives",channel:"payment"},{by:"agent",text:"Prepare the invitation",when:"After payment"}],
  gathered:{text:"Mira’s reply and the workshop quote"},onSilence:"Leave the room unreserved."
});
const fixtures = {
  fix:{card:fix,mark:"doc",due:"today"}, payment:{card:payment,who:"Juniper Studio",mark:"card",due:"tonight"},
  message:{card:message,who:draft.to,mark:"bubble",recent:messages,due:"today"}, task:{card:task,mark:"doc",due:"Fri",outside:true},
  event:{card:date,mark:"cal",due:"Thu"}, search:{card:search,mark:"pin",due:"Fri"}, plan:{card:plan,mark:"cal",due:"tonight"},
  qr:{card:paymentQr,who:"Juniper Studio",mark:"card",due:"today"}, call:{card:call,mark:"speak",due:"Thu",outside:true},
  choice:{card:booking,mark:"pin",due:"today",choices:[{text:"Cedar Clay, 9 am",sub:"85 EUR · 2 hours",best:true},{text:"Birch Ceramics, 2 pm",sub:"90 EUR · 2 hours"}]},
  link:{card:ask("Reserve the workshop online","The studio only takes reservations on its website.",done,{needs:[{kind:"link",url:"https://studio.example/reserve",vendor:"Juniper Studio"}]}),mark:"open",due:"Fri",outside:true},
  ending:{card:closing,mark:"check",due:"Fri",binary:true},
  newmatter:{card:ask("Keep track of the exhibition", "Mira asked you to prepare three sketches for the spring exhibition.", yes),mark:"doc",binary:true},
  name:{card:ask("Name this matter","A few conversations are about preparing an exhibition, but Life has no name for it yet.",[option("save","Save",{takes:"note"}),option("drop","Drop it")]),mark:"doc",words:""},
  voice:{card:voice,mark:"speak",clip:"If we bring the sketches, I can hang them in the studio before lunch.",guess:"Rowan Reed",binary:true},
  voiceYou:{card:voice,mark:"speak",clip:"I’ll bring the pencil sketches on Saturday.",guess:"You",binary:true},
  voiceUnknown:{card:ask("Who is speaking?", "At the workshop, Monday afternoon.",[option("save","Save",{takes:"note"}),option("drop","Skip")]),mark:"speak",clip:"I can bring the clay next week.",words:""},
  guessed:{card:person,mark:"person",people:[{name:"Rowan Reed",line:"Pottery instructor"},{name:"Rowan Finch",line:"Met at the library"}]},
  contact:{card:ask("Is this Rowan Reed?", "A Contacts entry matches a name you met at the studio.",yes),mark:"person",people:[{name:"Rowan Reed",line:"Pottery instructor"}],binary:true},
  same:{card:ask("Are these the same person?", "Both contacts mention the Saturday workshop.",yes),mark:"person",people:[{name:"Rowan Reed",line:"Messages · workshop"},{name:"Rowan R.",line:"Mail · sketches"}],binary:true},
  organization:{card:ask("Does Mira work at Juniper Studio?", "Her email signature names the studio.",yes),mark:"person",people:[{name:"Mira Vale",line:"Designer"},{name:"Juniper Studio",line:"Organization"}],binary:true},
  clip:{card:ask("Follow up on the sketches", "Mira asked for these before the exhibition.",done),mark:"speak",clip:"Could you send me the three pencil sketches by Friday?",outside:true},
  batch:{card:ask("Send the workshop invitations","Both people asked for the time and place.",[option("send","Send both",{outgoing:true}),option("drop","Don't send")],{drafts:[draft,{to:"Rowan Reed",channel:"imessage",text:"Saturday at 10, Juniper Studio. Bring your sketchbook."}]}),mark:"bubble"},
  mail:{card:ask("Send the signed form","The workshop needs a copy by Friday.",send,{draft:{to:"Juniper Studio",channel:"mail",from:"owner@example.test",subject:"Workshop form",cc:"studio@example.test",text:"Here is the signed workshop form.",file:"/fictional/form.pdf"}}),mark:"bubble"},
  reply:{card:ask("Reply in the studio group","Mira asked who will bring the supplies.",send,{draft:{to:"Studio group",channel:"whatsapp",text:"@Mira I’ll bring the pencils.",onMessage:"sample-message",mentions:[{name:"Mira",sender:"mira"}]}}),mark:"bubble",recent:messages},
  reaction:{card:ask("React to Mira’s message","Mira confirmed the delivery.",send,{draft:{to:"Mira Vale",channel:"whatsapp",onMessage:"sample-message",reaction:"👍"}}),mark:"bubble",recent:[{sender:{ref:"mira"},text:"The sketches arrived, thank you!",at:"14:42"}]},
  cap:{card:ask("Raise the search limit","Life has used 4 EUR of your 5 EUR search limit. Another search may need 2 EUR.",[option("yes","Allow 2 EUR"),option("no","Stop here")]),mark:"card"},
};
export { fixtures };
const scene = (id, label, key, state="open", extra={}) => ({id,label,key,state,...extra});
export const scenes = [
  scene("arrival","Arrival · exact draft","message","open",{arrival:true}),
  scene("opening","Opening · broken things and three asks","fix","opening"),
  scene("empty","Opening · nothing waiting","message","empty"),
  scene("count","Count · full vertical list","message","list"),
  scene("multi","List · two open at once","message","multi"),
  scene("long","List · long titles and many asks","message","long"),
  scene("list-empty","Count · no asks","message","empty-list"),
  ...Object.keys(fixtures).map(key=>scene("card-"+key,"Card · "+({qr:"Payment code (source only)",name:"Name a matter",voiceYou:"Voice may be you",voiceUnknown:"Voice without a guess",same:"Same person",contact:"Contacts guess",cap:"Spending limit",task:"Your move",mail:"Mail with file and CC",reply:"Reply and mention",reaction:"Reaction",ending:"Closing check",newmatter:"New matter"}[key]??key),key)),
  scene("fix-progress","Fix · steps checked by Life","fix","fix-progress"),
  scene("qr-ready","Payment code · saved code","qr","qr-ready"),
  scene("note","Name · words typed","name","note"),
  scene("voice-named","Voice · name typed","voiceUnknown","note"),
  scene("draft-editing","Draft · quick edit in progress","message","editing"),
  scene("draft-edited","Draft · earlier draft kept","message","edited"),
  scene("tell","Tell Life · armed on the opened item","task","tell"),
  scene("telling","Tell Life · processing on pill","task","telling"),
  scene("told","Tell Life · answer in a new turn","task","told"),
  scene("busy","Answer · working on control","event","busy"),
  scene("held","Send · short hold, can cancel","message","held"),
  scene("cancelled","Send · cancelled before leaving","message","cancelled"),
  scene("sending","Send · committed, awaiting proof","message","sending"),
  scene("sent","Send · delivered confirmation","message","sent"),
  scene("sent-final","Send · no deletion capability","mail","sent-final"),
  scene("delete","Send · confirm deletion for both","message","delete"),
  scene("deleting","Send · deletion requested","message","deleting"),
  scene("deleted","Send · confirmed deleted for both","message","deleted"),
  scene("delete-failed","Send · could not delete","message","delete-failed"),
  scene("send-failed","Send · definitely failed, new tap","message","failed"),
  scene("send-uncertain","Send · uncertain, do not retry","message","uncertain"),
  scene("stale","Send · new message invalidates draft","message","stale"),
  scene("contested","Send · held behind another draft","message","contested"),
  scene("batch-sent","Batch · all sent, no Undo","batch","batch-sent"),
  scene("batch-partial","Batch · partial outcome, no Undo","batch","partial"),
  scene("later","Item · Later","task","later"),
  scene("skip","Item · skipped and folded","message","skipped"),
  scene("queued","Item · offline, queued","message","queued"),
  scene("queue-conflict","Item · queued action dropped on recheck","message","queue-conflict"),
  scene("underway","Item · under way, estimate","search","underway"),
  scene("stalled","Item · stalled work needs you","search","stalled"),
  scene("stopped","Item · stopped","search","stopped"),
  scene("waiting","Item · waiting on someone","task","waiting"),
  scene("outdated","Item · replaced","event","outdated"),
  scene("settled","Item · settled","ending","settled"),
  scene("calendar-done","Calendar · event added","event","calendar-done"),
  scene("calendar-fail","Calendar · not added","event","action-failed"),
  scene("search-fail","Search · did not start","search","action-failed"),
  scene("looking","Payment · checking bank","payment","looking"),
  scene("not-found","Payment · not seen yet","payment","not-found"),
  scene("seen","Payment · confirmed in bank","payment","seen"),
  scene("rating","Feedback · optional rating","message","rating"),
  scene("rated","Feedback · rating accepted","message","rated"),
  scene("notice","Notice · no action possible","fix","notice"),
  scene("held-arrival","Arrival · held while busy","message","arrival-held"),
  scene("scrolled","Arrival · down pill while reading","message","scrolled"),
  scene("notification","Notification · OS-owned, two answers","message","notification"),
  scene("notification-open","Notification · open exact ask","message","open",{arrival:true}),
  scene("notification-answer","Away answer · original copy updates","message","away"),
  scene("already","Away answer · already answered","message","already"),
];
