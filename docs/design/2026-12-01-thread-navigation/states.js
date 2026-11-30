// Fictional presentation data; items resolve to library ItemRow and AskCard props, never a real connector.
export const items = [
  {ref:"fix",state:"needs_you",card:{title:"Reconnect your calendar",head:{name:"Calendar"},context:"The calendar stopped updating yesterday. I can’t see new appointments.",options:[{id:"fix",label:"Reconnect"}],recommended:"fix"}},
  {ref:"parcel",state:"needs_you",card:{title:"Choose a delivery time",head:{name:"Parcel service"},context:"The courier is offering two times tomorrow. The later one fits your calendar.",options:[{id:"pm",label:"3–5 pm"},{id:"am",label:"9–11 am"}],recommended:"pm"}},
  {ref:"book",state:"needs_you",card:{title:"Renew library books",head:{name:"Library"},context:"Two books are due tomorrow. Both can be renewed.",options:[{id:"yes",label:"Renew books"}],recommended:"yes"}},
  {ref:"visit",state:"needs_you",card:{title:"Confirm the workshop",head:{name:"Pottery studio"},context:"The studio needs to know if you can make the Saturday class.",options:[{id:"yes",label:"Confirm"}],recommended:"yes"}},
  {ref:"ticket",state:"needs_you",card:{title:"Choose your train",head:{name:"Rail service"},context:"The 10:20 train has seats and gets you there before lunch.",options:[{id:"yes",label:"10:20"},{id:"later",label:"12:40"}],recommended:"yes"}},
  {ref:"plant",state:"needs_you",card:{title:"Confirm plant delivery",head:{name:"Garden shop"},context:"The shop can deliver on Friday.",options:[{id:"yes",label:"Confirm"}],recommended:"yes"}}
];
export const history = [
 {date:"Yesterday, 17:15",words:"When is the pottery class?",headline:"Saturday at 10.",body:"The class lasts two hours. You have nothing else booked that morning."},
 {date:"Today, 8:25",words:"Did the courier reply?",headline:"Tomorrow, not today.",body:"They offered two slots. The later one fits your calendar.",item:"parcel"},
 {date:"Today, 9:12",words:"What’s on this afternoon?",headline:"A quiet afternoon.",body:"Your only appointment is at 4 pm. You have time before it."}
];
export const longAnswer = {
 words:"What’s on tomorrow?",headline:"Tomorrow is fairly full.",date:"Today, 9:41",body:"You have time between each of them.",
 events:[["8 am","Take the parcel to the post office","Before the morning rush"],["9 am","Breakfast with a friend","Corner café"],["11 am","Eye appointment","Bring your glasses"],["1 pm","Lunch at home","No travel time"],["3 pm","Parcel delivery","Time not confirmed"],["5 pm","Pick up library books","Library closes at 6"],["7 pm","Pottery studio","Open evening, optional"],["8 pm","Call the workshop","Confirm Saturday’s class"]],
 item:"parcel"
};
export const scenes = [
 ["quiet","Opening · nothing needs you","No invented all-clear. With no history or asks, just the greeting and field."],
 ["opening","Opening · fixes and asks","All broken things first, three blocking asks, then a pill for the remaining two. Earlier turn is reachable."],
 ["more","Opening · all remaining asks","The pill unfolds the same list in place; no new turn."],
 ["opened","Opening · one item unfolded","A row unfolds without covering the thread. Other rows remain reachable."],
 ["count","Count tapped · full list","One local question and its immediate answer. All open asks, not just the opening’s three."],
 ["empty-count","Count · nothing left","When all are settled, the count disappears. Asking remains possible."],
 ["urgent","Duo · important asks","The important count opens only the important items, as another local turn."],
 ["working","New words · working","In the pager the words rise to a title; the other modes place the new turn in their own layout. One quiet step line."],
 ["slow","New words · slow","A quiet work line and editable field, not a wall of traces."],
 ["short","Answer · one idea","The page lets the answer breathe; thread keeps surrounding context; mix lets its latest answer stand alone."],
 ["long","Answer · taller than screen","The answer scrolls; in pager, the question is a fixed caption above it. Content is identical."],
 ["long-bottom","Answer · end, with decision","A long answer’s end and its controls are reachable above the field."],
 ["history","Earlier turns · latest","Pull or tap opens earlier turns; in threaded and mix they are already above. No overlay."],
 ["older","Earlier turns · older day","Read the older answer in place. A page snaps near its top; threaded history grows above without moving the anchor."],
 ["older-long","Earlier turns · long answer","Even an earlier tall answer can scroll to its end before snapping to another turn."],
 ["arrival","Earlier turns · new arrival","Nothing jumps while reading; a down pill returns to the latest turn."],
 ["brought","Life starts a turn","Why it matters, then the card. No invented question from you."],
 ["focused","Notification · focused item","An item opened from a notification unfolds in the thread, not a separate page."],
 ["decided","Decision · settled in place","The same item and turn show the confirmed result; no duplicate user turn."],
 ["late","Late reply · linked to its origin","The original item changes where it is. One short outcome lands at the bottom; tap to revisit the origin."],
 ["local","Local words · thread layout","A focused setting is one normal turn, even without the Mac. The picker acts in place."],
 ["offline","Out of reach","A notice in the thread and the fixed coral count. No tap on the notice."],
 ["back","Back online","The notice settles in the thread. The count returns to its real value."],
 ["failed","Ask failed","The original words remain; retry is an explicit tap, not an automatic resend."],
 ["resume","Back within five minutes","Keep the current reading position and turn, without another greeting."],
 ["return","Back after five minutes","A fresh opening. Earlier words stay reachable; unfinished asks stay live."]
];
