// Every public reading is independent. The absent upload sample is not an empty queue.
const base = {life:'Works', server:'Works', pendant:true, uploads:'Fine', audio:'None'};
const state = (id,label,changes={}) => ({id,label,...base,...changes});
export const scenarios = [
  ['healthyRecording','Healthy recording'],
  ['offlineBacklog','Offline backlog'],
  ['paused','Paused'],
  ['busyElsewhere','Busy elsewhere'],
  ['bluetoothOff','Bluetooth off'],
  ['corruptPage','Corrupt page'],
  ['disconnectMidDrain','Disconnected during sync'],
  ['neverSetUp','Never set up'],
  ['outOfRange','Out of range'],
  ['lowBattery','Low battery'],
  ['full','Storage full'],
  ['omi','Omi transport']
];
export const scenes = [
  state('failing','Uploads failing',{uploads:'Failing',audio:'12 min'}),
  state('healthy','All readings healthy'),
  state('waiting','Audio still waiting',{audio:'12 min'}),
  state('no-uploads','Upload reading unavailable',{uploads:null,audio:null}),
  state('life-unreachable','Life did not answer',{life:'No answer'}),
  state('server-unreachable','Pendant server did not answer',{server:'No answer',audio:'12 min'}),
  state('offline','Neither connection answers',{life:'No answer',server:'No answer',uploads:null,audio:null}),
  state('life-unpaired','Life not paired',{life:'Not paired'}),
  state('server-unpaired','Pendant server not paired',{server:'Not paired',uploads:null,audio:null}),
  state('both-unpaired','Neither connection paired',{life:'Not paired',server:'Not paired',pendant:false,uploads:null,audio:null}),
  state('pendant-disconnected','Pendant not connected',{pendant:false}),
  state('initial-checking','Connection readings pending',{life:'Checking',server:'Checking',uploads:null,audio:null}),
  state('mixed-checking','One connection still checking',{server:'Checking'}),
  state('checking','Run all checks in progress',{life:'Checking',server:'Checking',checking:true,uploads:'Failing',audio:'12 min'}),
  state('recovered','Fresh healthy reading',{completed:true}),
  state('still-failing','Check finishes, upload still fails',{completed:true,uploads:'Failing',audio:'12 min'}),
  state('copied','Report copied',{copied:true,uploads:'Failing',audio:'12 min'}),
  state('debug-entry','Developer build only',{debug:true}),
  state('dump-real','Capture dump · real transport example',{debug:true,dump:true,scenario:null}),
  state('dump-wakes-empty','Capture dump · no wakes yet',{debug:true,dump:true,scenario:null,emptyWakes:true}),
  ...scenarios.map(([id,label])=>state('dump-'+id,'Capture dump · '+label,{debug:true,dump:true,scenario:id})),
  state('dump-relaunch','Capture dump · return to real pendant',{debug:true,dump:true,scenario:'healthyRecording',relaunch:true}),
  state('dump-intent','Capture dump · simulated intent feedback',{debug:true,dump:true,scenario:'healthyRecording',feedback:'Press once scheduled in this example.'}),
];
export const byId = id => structuredClone(scenes.find(s=>s.id===id));
