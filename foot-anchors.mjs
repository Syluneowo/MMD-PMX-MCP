import {contactWeight} from './foot-contacts.mjs';

const validFrame=f=>Number.isInteger(f)&&f>=0&&f<=0xffffffff;
const validPoint=p=>Array.isArray(p)&&p.length===3&&
  Number.isFinite(p[0])&&Number.isFinite(p[1])&&Number.isFinite(p[2]);

// One leg, with absolute frame numbers on both the target samples and contacts.
export function contactSchedule(samples,contacts,{blend=0,strength=1}={}){
  if(!Number.isSafeInteger(blend)||blend<0)throw new RangeError('blend 必须为非负整数。');
  if(!Number.isFinite(strength)||strength<0||strength>1)throw new RangeError('strength 必须在 0 到 1 之间。');
  const first=samples[0]?.frame,last=first+samples.length-1;
  for(const [i,s] of samples.entries()){
    if(!validFrame(s?.frame)||s.frame!==first+i)throw new RangeError('足部采样帧号无效或不连续。');
    if(!validPoint(s.ankle)||s.toe!=null&&!validPoint(s.toe))
      throw new RangeError('足部采样坐标无效，帧 '+s.frame+'。');
  }
  for(const [i,c] of contacts.entries()){
    if(!samples.length||!validFrame(c?.start)||!validFrame(c.end)||c.start<first||c.end>last||c.start>c.end)
      throw new RangeError('足部接触区间无效或超出采样范围。');
    if(i&&c.start<=contacts[i-1].end)throw new RangeError('同侧足部接触区间须按帧号递增且不能重叠。');
  }

  const schedule=Array(samples.length).fill(null);
  if(!strength)return schedule;
  for(const [contact,{start,end}] of contacts.entries()){
    const anchor=samples[start-first].ankle;
    // Shorten only the two fades facing each other. Smoothstep reaches zero
    // at the middle swing frame (both middle frames for an even swing count).
    // Adjacent contacts without a swing frame each retain their own anchor.
    const prev=contacts[contact-1],next=contacts[contact+1];
    const before=prev?Math.min(blend,Math.floor((start-prev.end)/2)):blend;
    const after=next?Math.min(blend,Math.floor((next.start-end)/2)):blend;
    const from=Math.max(first,start-before),to=Math.min(last,end+after);
    for(let frame=from;frame<=to;frame++){
      const weight=strength*contactWeight(frame,start,end,frame<start?before:after);
      if(weight>0)schedule[frame-first]={goal:anchor.slice(),weight,contact};
    }
  }
  return schedule;
}
