// Fictional fixtures. Keys, ranges and defaults mirror Aura (core/settings.ts) and AuraSetting.standard.
export const colours = [["Life blue","ai"],["Cream","fg"],["Rose","aura-rose"],["Amber","aura-amber"],["Sand","aura-sand"],["Sage","aura-sage"],["Teal","aura-teal"],["Sky","aura-sky"],["Orchid","aura-orchid"],["Silver","aura-silver"]];
export const modes = [
  ["rest","Idle","A soft moving light"],
  ["speaking","You speak","Faster, with light by the field"],
  ["working","Working","A brighter coloured ring"],
  ["still","No Mac","Dim and still"],
];
const state = (speed,brightness,glow,blur,colour,lights,pool) => ({speed,brightness,glow,blur,colour,lights,pool});
const light = (clockwise,end,gain,opacity,peak,seconds) => ({clockwise,end,gain,opacity,peak,seconds});
export const standard = {
  colour:0, glowOpacity:.7, poolRadius:220, line:{width:1,opacity:1}, rings:{calm:.4,work:.5},
  states:{rest:state(1,.35,9.5,9.5,0,.9,0),speaking:state(1.825,.5,16,16,0,1,.2625),working:state(2,.93,22,22,1,0,0),still:state(0,.175,9.5,9.5,0,.9,0)},
  lights:[light(true,.33,2.8,.6,.15,18),light(false,.33,2.2,.6,.15,27)],arc:light(true,.38,1,.6,.17,5),
};
export const stateKnobs = [
  ["speed","Speed",0,4,"×"],["brightness","Brightness",0,1,""],["glow","Glow width",0,40," pt"],
  ["blur","Glow blur",0,40," pt"],["colour","Colour mix",0,1,""],["lights","Moving lights",0,1,""],["pool","Pool of light",0,1,""],
];
export const groups = [
  ["line","Border",[["width","Width",0,4," pt"],["opacity","Opacity",0,1,""]]],
  ["rings","Glow and rings",[["glowOpacity","Glow opacity",0,1,""],["rings.calm","Calm ring",0,1,""],["rings.work","Working ring",0,1,""],["poolRadius","Pool radius",40,600," pt"]]],
  ...[["lights.0","First light"],["lights.1","Second light"],["arc","Working arc"]].map(([key,label])=>[key,label,[["opacity","Opacity",0,1,""],["seconds","One turn",1,120," s"],["clockwise","Clockwise"],["peak","Bright part peaks",.01,.99,""],["end","Bright part ends",.02,1,""],["gain","Strength",0,5,"×"]]]),
];
// Each board state uses the same facts and draft in all three directions.
export const scenes = [
  ["off","Off · first use"], ["idle","On · idle"], ["speaking","Preview · you speak"], ["working","Preview · working"], ["still","Preview · no Mac"],
  ["colour","Editing · colour"], ["detail","Editing · light and colour mix"], ["line","Editing · border"], ["rings","Editing · glow and rings"], ["lights.0","Editing · first light"], ["lights.1","Editing · second light"], ["arc","Editing · working arc"],
  ["dirty","Editing · unsaved"], ["default","Default · preview only"], ["undo","Undo · last saved"], ["disabled","Off · unsaved draft hidden"],
  ["saving","Saving"], ["saved","Saved"], ["failed","Not saved · Mac unavailable"], ["refused","Not saved · no acknowledgment"],
  ["palette","Asked · which colours?"], ["teal","Asked · make it teal"], ["red","Asked · make it red"], ["step-red","Asked · more red"], ["hue-limit","Asked · colour at its limit"], ["green","Asked · make it green"], ["active","Asked · more active"], ["calmer","Asked · calmer"], ["limit","Asked · liveliest"], ["calm-limit","Asked · calmest"], ["spoken-saving","Asked · changing halo"], ["spoken-failed","Asked · change failed"], ["spoken-off","Asked · turn off halo"], ["spoken-on","Asked · turn on halo"],
];
export const copy = a => structuredClone(a);
export const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
export function get(a,path){return path.split('.').reduce((v,k)=>v[k],a);}
export function set(a,path,n){const keys=path.split('.');const last=keys.pop();(keys.length?get(a,keys.join('.')):a)[last]=n;}
export function sample(id){
  const s={id,on:id!=="off"&&id!=="disabled"&&id!=="spoken-off",mode:"rest",open:[],part:"",saved:copy(standard),draft:copy(standard),phase:"known",ask:"Show me my halo settings",answer:"Your halo",kind:"controls"};
  if(modes.some(([key])=>key===id)){s.mode=id;s.part="state";}
  if(id==="colour"){s.mode="working";s.draft.colour=6;s.part="colour";}
  if(id==="detail"){s.mode="speaking";s.open=["detail"];s.part="state";s.draft.states.speaking.colour=.25;}
  if(groups.some(([key])=>key===id)){s.open=[id];s.part=id;if(id==="arc")s.mode="working";}
  if(["dirty","saving","saved","failed","refused","disabled"].includes(id)){s.mode="working";s.part="colour";s.draft.colour=6;s.draft.states.working.glow=28;}
  if(["default","undo"].includes(id)){s.part="colour";s.mode="working";s.saved.colour=8;s.saved.states.rest.brightness=.45;if(id==="undo")s.draft=copy(s.saved);}
  if(["saving","saved","failed","refused"].includes(id)){s.phase=id;if(id==="saved")s.saved=copy(s.draft);}
  const spoken={
    palette:["What colours can the halo be?","Ten colours, one at a time.","palette"],
    teal:["Make the halo teal","Your halo is teal now.","colour",6],
    red:["Make the halo red","Rose is the closest. Red stays for what needs you.","colour",2],
    "step-red":["Make the halo more red","One step toward red: rose.","colour",2],
    "hue-limit":["Make it even redder","Rose is as red as the halo goes. Red stays for what needs you.","colour",2],
    green:["Make the halo green","Sage is the closest. Bright green stays for what worked.","colour",5],
    active:["Make idle more active","A little livelier at rest.","controls"],
    calmer:["Make idle calmer","A little calmer at rest.","controls"],
    limit:["Make idle even livelier","Idle is at its liveliest. Any more and it would look like I’m working.","controls"],
    "calm-limit":["Make idle even calmer","Idle is at its calmest now. That’s as far as it goes.","controls"],
    "spoken-saving":["Make the halo teal","Changing your halo…","work"],
    "spoken-failed":["Make the halo teal","I couldn’t save it. Your previous colour is still kept.","failure"],
    "spoken-off":["Turn off the halo","Your halo is off.","off"],
    "spoken-on":["Turn on the halo","Your halo is on.","controls"],
  }[id];
  if(spoken){[s.ask,s.answer,s.kind]=spoken;if(spoken[3]!==undefined){s.mode="working";s.part="colour";s.saved.colour=spoken[3];s.draft=copy(s.saved);}}
  if(id==="palette")s.part="colour";
  if(id==="spoken-saving")s.mode="working";
  if(["active","calmer","limit","calm-limit"].includes(id)){s.part="state";s.saved.states.rest.speed=id==="limit"?1.2:id==="active"?1.1:id==="calm-limit"?.4:.6;s.saved.states.rest.brightness=id==="limit"||id==="active"?.35:id==="calm-limit"?.1:.24;if(id==="limit")s.saved.states.rest.glow=13;s.draft=copy(s.saved);}
  return s;
}
