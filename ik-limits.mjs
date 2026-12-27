import {Euler,Quaternion} from 'three';

const pi=Math.PI,turn=2*pi,eps=1e-12,zero=[0,0,0];
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
function wrap(a){
  const x=a%turn;
  return x>pi?x-turn:x< -pi?x+turn:x;
}
function check(v){
  if(v?.length!==3||!Number.isFinite(v[0])||!Number.isFinite(v[1])||!Number.isFinite(v[2]))
    throw new Error('IK 限位及参考角必须是三个有限弧度值。');
}

export function hingeAxis(min,max){
  if(min===undefined&&max===undefined)return -1;
  check(min);check(max);
  let axis=-1;
  for(let i=0;i<3;i++){
    if(min[i]===0&&max[i]===0)continue;
    const {lo,hi}=arc(min[i],max[i],0);
    if(lo===hi||axis!==-1)return -1;
    axis=i;
  }
  return axis;
}

// One moving XYZ channel can have a nonzero, fixed rotation before or
// after it. Such a joint is not a pure rotation about its local origin.
export function variableAxis(min,max){
  check(min);check(max);
  let index=-1;
  for(let i=0;i<3;i++){
    const {lo,hi}=arc(min[i],max[i],0);
    if(lo===hi)continue;
    if(index!==-1)return -1;
    index=i;
  }
  return index;
}

// Use a single continuous arc internally, including for [min,π] ∪ [-π,max].
// For multi-turn limits keep the complete turn closest to the previous pose.
function arc(lo,hi,ref){
  // PMX stores π as a float32 slightly larger than Math.PI.
  if(lo===Math.fround(pi)&&hi===-Math.fround(pi))hi=lo;
  if(lo>hi){
    lo=wrap(lo);hi=wrap(hi);
    if(hi<lo)hi+=turn;
  }
  if(hi-lo>turn){
    const center=clamp(ref,lo+pi,hi-pi);
    lo=Math.max(lo,center-pi);hi=Math.min(hi,center+pi);
  }
  return {lo,hi,mid:lo+(hi-lo)/2,ref};
}

// Closed circular intervals can share just an endpoint. Split at zero
// for the sweep, then join the two ends of the circle again. A single
// XYZ limit cannot encode a genuinely disconnected intersection.
export function intersectArcs(bounds){
  const events=[];
  function interval(start,end){events.push([start,1],[end,-1]);}
  for(const [a,b] of bounds){
    const {lo,hi}=arc(a,b,0);
    const width=hi-lo;
    if(width>=turn-eps){interval(0,turn);continue;}
    const principal=wrap(lo),start=principal<0?principal+turn:principal;
    const end=Math.abs(start+width-turn)<=eps?turn:start+width;
    interval(start,Math.min(end,turn));
    if(end>=turn)interval(0,end-turn);
  }
  events.sort((a,b)=>a[0]-b[0]||b[1]-a[1]);
  const pieces=[];
  let depth=0;
  for(const [x,change] of events){
    if(depth===bounds.length)pieces.at(-1)[1]=x;
    depth+=change;
    if(depth===bounds.length)pieces.push([x,x]);
  }
  if(pieces.length>1&&pieces[0][0]===0&&pieces.at(-1)[1]===turn){
    const [lo]=pieces.pop();
    pieces[0][0]=lo-turn;
  }
  if(pieces.length!==1)return null;
  const [lo,hi]=pieces[0];
  if(hi-lo>=turn-eps)return [-pi,pi];
  const first=wrap(lo);
  return [first,first+(hi-lo)];
}
function project(angle,{lo,hi,mid,ref}){
  if(lo===hi)return lo;
  const d=wrap(angle-mid);
  if(Math.abs(d)>=pi-eps){
    // At the midpoint of the excluded gap both ends are equally close.
    const tie=Math.abs(wrap(lo-ref))-Math.abs(wrap(hi-ref));
    return tie< -eps||(Math.abs(tie)<=eps&&ref<mid)?lo:hi;
  }
  return clamp(mid+d,lo,hi);
}

// With two locked axes q(t)=cos(t/2) q(0)+sin(t/2) q(π). This also works
// for nonzero locks, where extracting a raw quaternion component would fail.
function singleAxis(q,axes,i){
  const angles=axes.map(a=>a.lo);
  let s=[q.x,q.y,q.z][i],c=q.w;
  angles[i]=0;
  if(angles.some(x=>x!==0)){
    const basis=new Quaternion(),euler=new Euler(...angles,'XYZ');
    c=q.dot(basis.setFromEuler(euler));
    angles[i]=pi;
    s=q.dot(basis.setFromEuler(euler.set(...angles,'XYZ')));
  }
  // A perpendicular 180° swing has no preferred twist.
  angles[i]=project(Math.hypot(s,c)<eps?axes[i].ref:2*Math.atan2(s,c),axes[i]);
  return angles;
}

// At y=±π/2 only x±z is observable. Intersect those lines with the XZ
// rectangle and project the reference onto each feasible segment. Each arc
// spans at most one turn, so the central line and its two neighbours suffice.
function atPole([x,,z],sign,sum,y,consider){
  const lo=sign>0?z.lo:-z.hi,hi=sign>0?z.hi:-z.lo;
  const mid=x.mid+sign*z.mid,center=mid+wrap(sum-mid);
  const rx=wrap(x.ref),rz=wrap(z.ref);
  for(let k=-1;k<=1;k++){
    const line=clamp(center+k*turn,x.lo+lo,x.hi+hi);
    const left=Math.max(x.lo,line-hi),right=Math.min(x.hi,line-lo);
    const target=rx+wrap(line-rx-sign*rz)/2;
    const root=x.mid+wrap(target-x.mid);
    for(let j=-1;j<=1;j++){
      const a=clamp(root+j*pi,left,right);
      consider([clamp(a,x.lo,x.hi),y,clamp(sign*(line-a),z.lo,z.hi)]);
    }
  }
}

function multiAxis(q,axes,ref){
  const candidate=new Quaternion(),euler=new Euler();
  let best,error=Infinity,travel=Infinity;
  function consider(angles){
    candidate.setFromEuler(euler.set(...angles,'XYZ'));
    // Chord distance preserves resolution for very small errors at a pole.
    const s=candidate.dot(q)<0?-1:1;
    const d=Math.hypot(candidate.x-s*q.x,candidate.y-s*q.y,candidate.z-s*q.z,candidate.w-s*q.w);
    const cost=angles.reduce((n,a,i)=>n+wrap(a-ref[i])**2,0);
    if(d<error-eps||(Math.abs(d-error)<=eps&&cost<travel-eps)){
      best=angles;error=d;travel=cost;
    }
  }

  // The two pairs encode (x+z)/2 and (x-z)/2 with scale cos(y/2)±sin(y/2).
  // Unlike asin, atan2 keeps the useful digits on either side of ±π/2.
  const plus=Math.hypot(q.x+q.z,q.w+q.y),minus=Math.hypot(q.x-q.z,q.w-q.y);
  const a=Math.atan2(q.x+q.z,q.w+q.y),b=Math.atan2(q.x-q.z,q.w-q.y);
  const x=a+b,y=2*Math.atan2(plus,minus)-pi/2,z=a-b;
  const near=Math.min(plus,minus);
  for(const [u,v,w] of [[x,y,z],[x+pi,pi-y,z+pi]]){
    const pitch=project(v,axes[1]);
    if(near>eps)consider([project(u,axes[0]),pitch,project(w,axes[2])]);
    if(near<1e-3)atPole(axes,plus>minus?1:-1,2*(plus>minus?a:b),pitch,consider);
  }
  return best;
}

// Apply PMX XYZ limits in radians and return a branch hint for the next step.
export function constrainRotation(q,min,max,reference=zero){
  check(min);check(max);check(reference);
  const lengthSq=q?.isQuaternion?q.lengthSq():0;
  if(!Number.isFinite(lengthSq)||lengthSq===0)
    throw new Error('IK 旋转四元数无效。');
  const input=q.clone().normalize();
  const axes=zero.map((_,i)=>arc(min[i],max[i],reference[i]));
  const free=axes.filter(a=>a.lo!==a.hi);
  let angles;
  if(!free.length)angles=axes.map(a=>a.lo);
  else if(free.length===1)angles=singleAxis(input,axes,axes.indexOf(free[0]));
  else angles=multiAxis(input,axes,reference);
  for(let i=0;i<3;i++)if(min[i]>max[i]){
    // Preserve exact endpoints instead of subtracting a turn and rounding
    // a few ulps into the excluded gap.
    const a=angles[i];
    angles[i]=a===axes[i].lo?min[i]:a===axes[i].hi?max[i]:wrap(a);
    if(Math.abs(angles[i])===pi&&min[i]<=pi&&max[i]>=-pi)
      angles[i]=reference[i]<0?-pi:pi;
  }else if(max[i]-min[i]>=turn){
    // Pole solutions may land on either equivalent end of a complete turn.
    angles[i]=project(angles[i],axes[i]);
  }
  q.setFromEuler(new Euler(...angles,'XYZ')).normalize();
  return angles;
}
