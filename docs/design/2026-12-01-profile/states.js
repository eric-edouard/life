// Invented PersonNow readings; the same facts are used in all three directions.
const ask = (id,title,context,yes,line,other) => ({
  ref:id,state:"needs_you",line,card:{title,context,options:[{id:"yes",label:yes},...(other?[{id:"other",label:other}]:[])],recommended:"yes"}
});
const profile = {
  row:{party:{name:"Noa Alder",line:"Your friend · ceramicist",picture:"portrait.png"}},
  asks:[
    ask("lunch","Confirm Saturday lunch","Noa can meet at 12:30 at the Birch Café. You haven't confirmed yet.","Confirm","Saturday · 12:30"),
    ask("photo","Choose the photo to print","Noa needs to know whether to print the group photo or just the two of you.","Group photo","At the printer","Just us"),
  ],
  open:[
    {id:"matter_garden",name:"Garden project",needsYou:true,goal:{text:"Finish the raised beds before spring."},
      situation:[{heading:"Where things stand",markdown:"The timber arrives Friday. Noa can help on Sunday; you still need to choose a time."}],
      checks:[ask("time","Choose a time on Sunday","Noa offered 10:00 or 15:00; your calendar is clear at 10:00.","10:00","Sunday","15:00")]},
    {id:"matter_show",name:"Studio opening",needsYou:false,
      situation:[{heading:"Where things stand",markdown:"Noa is waiting for the printer to confirm delivery. Nothing is needed from you."}],checks:[]},
  ],
  situation:[
    {heading:"Where things stand",markdown:"Noa is settling into her new studio and taking fewer weekend orders."},
    {heading:"Coming up",markdown:"Her studio opens on 12 December."},
    {heading:"Last time",markdown:"On Tuesday you talked about the garden and agreed to meet for lunch."},
    {heading:"What she’s like",markdown:"She seems to prefer a quick message to a call.",inferred:true},
  ],
  details:[
    {kind:"birthday",text:"Birthday · 18 May"},
    {kind:"home",text:"Home · Brackenfield"},
    {kind:"work",text:"Work · Ceramics"},
    {kind:"family",text:"Family · Two sisters"},
  ],
  reach:[
    {network:"imessage",label:"Messages",accounts:[{handle:"mobile",title:"Mobile"}]},
    {network:"whatsapp",label:"WhatsApp",accounts:[{handle:"personal",title:"Personal"}]},
    {network:"gmail",label:"Mail",accounts:[{handle:"noa@example.test",title:"Studio email"}]},
  ],
};
const sparse = {row:{party:{name:"Ash Wren"}},asks:[],open:[],situation:[],details:[],reach:[]};
const org = {...profile,row:{party:{name:"Moss & Finch Studio",line:"The workshop making your shelves",isOrganization:true}},
  asks:[],open:[{...profile.open[1],name:"Hallway shelves",situation:[{heading:"Where things stand",markdown:"The workshop is cutting the wood this week."}]}],
  situation:[{heading:"Where things stand",markdown:"The workshop moved to a larger space in October."}],
  details:[{kind:"home",text:"Workshop · North Brackenfield"}],
  reach:[{network:"gmail",label:"Mail",accounts:[{handle:"orders@example.test",title:"Orders"},{handle:"studio@example.test",title:"Studio"}]}]};
const scene = (id,label,overrides={})=>({id,label,profile,...overrides});
export const scenes = [
  scene("full","Person · full profile"),
  scene("single","One ask · starts open",{profile:{...profile,asks:[profile.asks[0]]},askOpen:["lunch"]}),
  scene("ask-open","Several asks · one opened",{askOpen:["photo"]}),
  scene("answered","Ask answered in place",{answers:{lunch:"Confirmed"}}),
  scene("later","Ask parked in place",{answers:{lunch:"Later"}}),
  scene("answer-failed","Opened ask · answer didn't go",{askOpen:["lunch"],answerError:"lunch"}),
  scene("live-items","Live item changes · other row states",{profile:{...profile,asks:[
    {...profile.asks[0],state:"queued",card:{...profile.asks[0].card,context:"Your choice: confirm Saturday lunch. Life will check it again before applying it."}},
    {...profile.asks[1],state:"under_way",card:{...profile.asks[1].card,title:"Print the group photo",context:"Life is preparing the print order. No choice is needed now."}},
    {...ask("waiting","Wait for the studio’s quote","","",""),state:"waiting_on_someone"},
    {...ask("done","Pick up the clay","","",""),state:"settled"},
    {...ask("old","Choose the earlier delivery","","",""),state:"outdated"},
  ]},askOpen:["photo"]}),

  scene("matter-open","Matter · ready with an ask",{matter:"matter_garden",matterPhase:"loaded",askOpen:["time"]}),
  scene("matter-no-ask","Matter · just the reading",{matter:"matter_show",matterPhase:"loaded"}),
  scene("matter-cap","More matters · first three shown",{profile:{...profile,open:[...profile.open,
    {id:"matter_kiln",name:"Kiln repair",needsYou:false,checks:[],situation:[],goal:{text:"Get the kiln working before January."}},
    {id:"matter_delivery",name:"Clay delivery",needsYou:false,checks:[],situation:[],goal:{text:"Receive the order."}},
  ]}}),

  scene("matter-goal","Matter · goal before first overview",{profile:{...profile,open:[{...profile.open[0],situation:[],checks:[]},profile.open[1]]},matter:"matter_garden",matterPhase:"loaded"}),
  scene("matter-empty","Matter · no goal or overview yet",{profile:{...profile,open:[{...profile.open[0],situation:[],checks:[],goal:null},profile.open[1]]},matter:"matter_garden",matterPhase:"loaded"}),
  scene("matter-loading","Matter · opening",{matter:"matter_garden",matterPhase:"loading"}),
  scene("matter-failed","Matter · couldn't open",{matter:"matter_garden",matterPhase:"failed"}),
  scene("matter-offline","Matter · Mac unreachable",{matter:"matter_garden",matterPhase:"unreachable"}),
  scene("matter-stale","Matter · last reading, Mac away",{matter:"matter_garden",matterPhase:"stale"}),
  scene("matter-unpaired","Matter · pairing lost",{matter:"matter_garden",matterPhase:"notPaired"}),
  scene("quiet","Person · no open work",{profile:{...profile,asks:[],open:[]}}),
  scene("no-picture","Person · initial while photo absent",{profile:{...profile,row:{party:{...profile.row.party,picture:null}}}}),
  scene("no-reading","Person · no generated reading yet",{profile:{...profile,situation:[]}}),
  scene("no-reach","Person · no contact account",{profile:{...profile,reach:[]}}),
  scene("no-details","Person · no known details",{profile:{...profile,details:[]}}),
  scene("sparse","Person · name only",{profile:sparse}),
  scene("organization","Organization · initial and multiple accounts",{profile:org}),
  scene("organization-picture","Organization · its own picture",{profile:{...org,row:{party:{...org.row.party,picture:"studio.svg"}}}}),
  scene("many-accounts","Person · several accounts on one app",{profile:{...profile,reach:[...profile.reach,{network:"whatsapp",label:"WhatsApp",accounts:[{handle:"work",title:"Workshop"}]},{network:"phone",label:"Phone",accounts:[{handle:"home",title:"Home"}]}]}}),
  scene("long","Long name, details and generated reading",{profile:{...profile,row:{party:{name:"Noa Alexandra Willowcroft",line:"Your former colleague · now running a ceramics teaching workshop",picture:null}},details:[...profile.details,{kind:"handles",text:"Website · workshop.example.test"}]}}),
  scene("loading","Profile · opening",{phase:"loading"}),
  scene("failed","Profile · couldn't open",{phase:"failed"}),
  scene("unreachable","Profile · Mac unreachable",{phase:"unreachable"}),
  scene("unpaired","Profile · no pairing",{phase:"notPaired"}),
  scene("stale","Profile · last reading, read failed",{phase:"stale"}),
  scene("stale-offline","Profile · last reading, Mac away",{phase:"staleOffline"}),
  scene("refreshing","Profile · refreshing known facts",{phase:"refreshing"}),
  scene("tell-life","Opened ask · Tell Life armed",{askOpen:["lunch"],about:"lunch"}),
];
