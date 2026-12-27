// Original four-second walk for the Pilot rig. Each plant includes both
// endpoints. The first and last swings are half strides to open and close.
import {Euler,Quaternion} from 'three';
import {makeVmd} from '../vmd.mjs';

const plants=[
  {side:'left', start:0,  end:6,  z:0},
  {side:'right',start:0,  end:22, z:0},
  {side:'left', start:18, end:38, z:-3},
  {side:'right',start:34, end:54, z:-6},
  {side:'left', start:50, end:70, z:-9},
  {side:'right',start:66, end:86, z:-12},
  {side:'left', start:82, end:102,z:-15},
  {side:'right',start:98, end:120,z:-18},
  {side:'left', start:114,end:120,z:-18}
];
export const stepContacts=plants.map(({side,start,end})=>({side,start,end}));

const smooth=t=>t*t*(3-2*t);
function footTarget(side,frame){
  const marks=plants.filter(p=>p.side===side),i=marks.findIndex(p=>frame<=p.end);
  const next=marks[i];
  if(frame>=next.start)return {z:next.z,lift:0};
  const prev=marks[i-1],u=(frame-prev.end)/(next.start-prev.end);
  return {z:prev.z+(next.z-prev.z)*smooth(u),lift:.6*Math.sin(Math.PI*u)**1.5};
}

// Accelerate over the opening step, then cover three units every 16 frames.
function travel(frame){
  if(frame>60)return 18-travel(120-frame);
  if(frame<20)return 1.5*(Math.max(0,frame-4)/16)**2;
  return 3*(frame-12)/16;
}

const rotation=(x=0,y=0,z=0,order='XYZ')=>new Quaternion().setFromEuler(new Euler(x,y,z,order));
export function stepMotion({rootTravel=false}={}){
  const bones=[];
  for(let frame=0;frame<=120;frame++){
    const key=(name,q,position=[0,0,0])=>bones.push({name,frame,position,quaternion:q.toArray()});
    const phase=Math.PI*(frame-12)/16,ease=smooth(Math.min(frame,120-frame,12)/12);
    const lead=ease*Math.sin(phase),sway=-ease*Math.cos(phase);
    const x=.27*sway,z=-travel(frame),drop=.06+.07*ease+.31*lead**2,yaw=.095*lead;
    // Putting travel on Root makes its numerical progress visible in
    // MMD's selected-bone display without changing the physical walk.
    if(rootTravel)key('Root',rotation(),[0,0,z]);
    key('Center',rotation(),[x,-drop,rootTravel?0:z]);
    key('Hips',rotation(0,yaw));
    key('Spine',rotation(-.045*ease,-.06*lead,-.025*sway));
    key('Spine1',rotation(0,-.045*lead));
    key('Neck',rotation(.035*ease,.08*lead,.02*sway));

    for(const sign of [1,-1]){
      const side=sign>0?'Left':'Right',swing=sign*lead;
      key(side+'Arm',rotation(-.09-.22*swing,0,-sign*1.43));
      // Pilot's forearm points along +/-X. Roll around that local axis
      // before applying the elbow flexion, with opposite phases per arm.
      key(side+'ForeArm',rotation(sign*(.28-.36*swing),sign*(.23-.08*swing),0,'YXZ'));
      key(side+'Hand',rotation(0,0,sign*.065*swing));

      const foot=footTarget(side.toLowerCase(),frame);
      const dx=sign*.82*(1-Math.cos(yaw))-x,dy=6-drop-foot.lift;
      const forward=z-sign*.82*Math.sin(yaw)-foot.z;
      // Pilot has equal three-unit links. Aim their bisector at the foot,
      // split the bend around it and undo the shin's world rotation there.
      const d=Math.hypot(dx,dy),roll=Math.atan2(dx,dy),pitch=Math.atan2(forward,d);
      const bend=Math.acos(Math.hypot(d,forward)/6);
      key(side+'UpLeg',rotation(pitch+bend,-yaw,roll,'YZX'));
      key(side+'Leg',rotation(-2*bend));
      key(side+'Foot',rotation(bend-pitch,0,-roll));
    }
  }
  return makeVmd({modelName:'Pilot',bones,morphs:[],camera:[]});
}
