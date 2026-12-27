// Four seconds at 30 fps. Pilot's T-pose arm segments lie along the X axis.
import {makeVmd} from '../vmd.mjs';

// Quintic easing brings both angular velocity and acceleration to zero at
// the ends of a turn, including the transitions to and from the hold.
function ease(t){
  if(t<=0)return 0;
  if(t>=1)return 1;
  return t*t*t*(10+t*(-15+6*t));
}

export function rollMotion(){
  const bones=[];
  for(let frame=0;frame<=120;frame++){
    function key(name,degrees,axis){
      const half=degrees*Math.PI/360,quaternion=[0,0,0,Math.cos(half)];
      // Let w cross zero to keep adjacent quaternions continuous past 180°.
      quaternion[axis]=Math.sin(half);
      bones.push({name,frame,position:[0,0,0],quaternion});
    }
    for(const [side,sign,delay] of [['Left',1,0],['Right',-1,6]]){
      const t=frame-delay;
      const upper=ease(t/45)-ease((t-60)/(60-delay));
      // The elbow reaches its opposite peak while the upper arm is still.
      // Offset the return too, keeping the wrist within a quarter turn.
      const lower=ease((t-4)/50)-ease((t-54)/54);
      key(side+'Arm',sign*240*upper,0);
      key(side+'ForeArm',-sign*210*lower,0);
    }
    // Follow the left sleeve first, glance to the right, then face forward.
    const gaze=-ease(frame/30)+2*ease((frame-36)/48)-ease((frame-90)/30);
    key('Head',6*gaze,1);
  }
  return makeVmd({modelName:'Pilot',bones,morphs:[],camera:[]});
}
