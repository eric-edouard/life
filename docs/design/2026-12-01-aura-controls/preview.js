// Proposal adapter for EdgeView's missing AuraSetting prop (library-vs-app, 30 Nov).
// Keep its ring geometry and layer markup; supply the schema's per-layer values locally.
// No variant-specific paint, persistent settings, network calls, or new palette.
import { render as EdgeView } from '../system/Edge/EdgeView.js';
import { colours } from './fixtures.js';

export const edge = mode => EdgeView({state:mode});
export function paint(phone, s) {
  const e=phone.querySelector('.edge');
  if(!e)return;
  e.hidden=!s.on;
  if(!s.on)return;
  const a=s.draft, now=a.states[s.mode], working=s.mode==='working';
  const ink = state => `color-mix(in srgb,var(--fg),var(--${colours[a.colour][1]}) ${state.colour*100}%)`;
  const calm=ink(working?a.states.rest:now), work=ink(a.states.working), pool=ink(now);
  const mix=(c,alpha)=>`color-mix(in srgb,${c} ${Math.min(1,alpha)*100}%,transparent)`;
  const motion=s.mode!=='still'&&now.speed>0&&!matchMedia('(prefers-reduced-motion: reduce)').matches;
  for(const layer of e.children){
    const glow=layer.classList.contains('gw');
    layer.style.filter=glow?`blur(${now.blur}px)`:'none';
    layer.style.opacity=glow?a.glowOpacity:a.line.opacity;
    for(const part of layer.children){
      const key=part.className;
      part.style.padding=`${glow?now.glow:a.line.width}px`;
      part.style.animation='none';
      part.style.opacity=0;
      if(key==='base'||key==='ai'){
        part.style.background=key==='base'?calm:work;
        part.style.opacity=key==='base'?(working?0:a.rings.calm*now.brightness):(working?a.rings.work:0);
      }
      if(['t1','t2','arc'].includes(key)){
        const isArc=key==='arc', index=key==='t1'?0:1, l=isArc?a.arc:a.lights[index], angle=isArc?'--a3':index===0?'--a1':'--a2', frames=isArc?'r3':index===0?'r1':'r2';
        part.style.background=`conic-gradient(from var(${angle}),transparent 0deg,${mix(isArc?work:calm,now.brightness*l.gain)} ${l.peak*360}deg,transparent ${l.end*360}deg,transparent 360deg)`;
        part.style.opacity=glow&&(isArc===working)?l.opacity*(isArc?1:now.lights):0;
        if(motion)part.style.animation=`${frames} ${l.seconds/now.speed}s linear infinite ${l.clockwise?'normal':'reverse'}`;
      }
      if(key==='pool'&&glow){
        part.style.mask='none';
        part.style.background=`radial-gradient(circle ${a.poolRadius}px at 50% 100%,${pool},transparent)`;
        part.style.opacity=now.pool;
      }
    }
  }
}
