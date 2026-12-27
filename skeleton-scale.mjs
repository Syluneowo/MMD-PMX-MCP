import {boneRole,isAuxiliaryBone} from './bone-names.mjs';

const mainJoint=/^(?:hips|spine|chest|upperChest|neck|head|(?:left|right)(?:Shoulder|UpperArm|LowerArm|Hand|UpperLeg|LowerLeg|Foot))$/;
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const roleOf=b=>boneRole(b.name)??(b.englishName&&boneRole(b.englishName));

function secondary(bone,role){
  if(bone.grant||/(Thumb|Index|Middle|Ring|Little)/.test(role))return true;
  return [bone.name,bone.englishName].some(name=>name&&(/指|finger/i.test(name)||isAuxiliaryBone(name)));
}

function ratio(a,b,knee){
  if(!a||!b)return;
  // PMX joint positions are absolute. Splitting at the knee preserves
  // leg length even when one model has a slightly bent rest pose.
  const length=k=>knee?distance(a[k],knee[k])+distance(knee[k],b[k]):distance(a[k],b[k]);
  const from=length('from'),to=length('to');
  if(from>1e-8&&to>1e-8)return to/from;
}

// Collapse unmapped intermediate joints in a single pass per skeleton.
// Traversing from roots also keeps malformed parent cycles out of the sample.
function ancestors(bones,selected){
  const nearest=new Int32Array(bones.length).fill(-1);
  const children=bones.map(()=>[]),queue=[];
  bones.forEach(({parent},i)=>{
    if(children[parent])children[parent].push(i);
    else queue.push(i);
  });
  for(const i of queue)for(const child of children[i]){
    nearest[child]=selected.has(i)?i:nearest[i];
    queue.push(child);
  }
  return nearest;
}

function segments(source,target,pairs){
  if(pairs.length<2)return [];
  const bySource=new Map(pairs.map(p=>[p.source,p]));
  const left=ancestors(source.bones,bySource);
  const right=ancestors(target.bones,new Set(pairs.map(p=>p.target)));
  const values=[];
  for(const pair of pairs){
    const parent=bySource.get(left[pair.source]);
    if(!parent||parent.target!==right[pair.target])continue;
    const value=ratio(parent,pair);
    if(value)values.push(value);
  }
  return values;
}

export function estimateScale(source,target,pairs){
  const joints=new Map(),ordinary=[],all=[],warnings=[];
  for(const {source:i,target:j} of pairs){
    const a=source.bones[i],b=target.bones[j];
    if(!a||!b||a.ik||b.ik||a.bits&0x20||b.bits&0x20)continue;
    const pair={source:i,target:j,from:a.position,to:b.position};
    all.push(pair);
    const x=roleOf(a),y=roleOf(b),role=x||y;
    // An accessory may repeat a real joint's English label (e.g. 足首D).
    if(secondary(a,x)||secondary(b,y))continue;
    ordinary.push(pair);
    if(mainJoint.test(role)&&(!x||!y||x===y)){
      // Ambiguous aliases must not pick a joint according to input order.
      joints.set(role,joints.has(role)?null:pair);
    }
  }
  const legs=[];
  for(const side of ['left','right']){
    const foot=joints.get(side+'Foot');
    const leg=ratio(joints.get(side+'UpperLeg'),foot,joints.get(side+'LowerLeg'))??
      ratio(joints.get('hips'),foot);
    if(leg)legs.push(leg);
  }
  if(legs.length===2&&Math.max(...legs)>2*Math.min(...legs))
    warnings.push('左右腿比例中较大的值超过较小值的两倍，改用对应骨段估计。');
  else if(legs.length)
    return {scale:legs.reduce((a,b)=>a+b)/legs.length,method:'legLength',samples:legs.length,warnings};

  // Give the torso and major limbs priority over dense fingers, hair and
  // auxiliary chains. Custom rigs can still use their own paired segments.
  const sets=[[...joints.values()].filter(Boolean),ordinary];
  if(all.length>ordinary.length)sets.push(all);
  for(const set of sets){
    const values=segments(source,target,set).sort((a,b)=>a-b),n=values.length;
    if(!n)continue;
    if(set===all)warnings.push('估计比例需要使用辅助骨或指节，请核对位移幅度。');
    if(values[n-1]>2*values[0]){
      if(n===2){
        warnings.push('一个骨段的比例超过另一骨段的两倍，无法确定可靠比例，位移比例按 1 处理。');
        return {scale:1,method:'fallback',samples:0,warnings};
      }
      warnings.push('骨段比例最大值超过最小值的两倍，已取中位数，请核对位移幅度。');
    }
    const scale=(values[(n-1)>>1]+values[n>>1])/2;
    return {scale,method:'boneMedian',samples:n,warnings};
  }
  warnings.push('没有可比较的非零静止骨段，位移比例按 1 处理。');
  return {scale:1,method:'fallback',samples:0,warnings};
}
