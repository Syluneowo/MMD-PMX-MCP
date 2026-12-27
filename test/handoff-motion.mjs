import {animator,parseMotion} from '../motion.mjs';
import {retargetMotion} from '../retarget.mjs';
import {writeRetargetVmd} from '../retarget-vmd.mjs';
import {stepMotion} from './step-motion.mjs';

// A left plant spans both handoffs. Start with Pilot's walk on Relay,
// introducing a known slide so a silent no-op cannot pass the test.
export function handoffMotion(pilot,relay){
  const step=parseMotion(stepMotion({rootTravel:true}));
  const walk=parseMotion(retargetMotion(pilot,relay,step,{end:120,simplify:false}).vmd);
  const play=animator(relay,walk),bones=[];
  const left=relay.bones[31].name,right=relay.bones[32].name;
  const events=[0,16,25,32,41];
  const switches=new Map([[left,events.map((frame,i)=>({frame,enabled:i%2===1}))],
    [right,events.map(frame=>({frame,enabled:false}))]]);
  for(let frame=0;frame<=120;frame++){
    // Express the animated ankle in the control's parent space. Moving
    // the root afterwards displaces both FK and IK by the same amount.
    const s=play.updateSkeleton(frame),root=s[0];
    const goal=s[13].point.clone().sub(root.offset).applyQuaternion(root.world.clone().invert()).sub(s[31].pivot);
    bones.push({name:left,frame,position:goal.toArray(),quaternion:[0,0,0,1]});
    for(const [name,keys] of walk.bones){
      if(name===left||name===right)continue;
      const key=keys[frame],position=key.position.toArray();
      if(name===relay.bones[0].name&&frame>18&&frame<38)position[2]+=.27*Math.sin((frame-18)*Math.PI/20);
      bones.push({name,frame,position,quaternion:key.rotation.toArray()});
    }
  }
  return writeRetargetVmd(null,{modelName:'Relay',bones,switches});
}
