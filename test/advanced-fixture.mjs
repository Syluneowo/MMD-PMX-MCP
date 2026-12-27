import {Vector3} from 'three';
import {parsePmx} from '../pmx-reader.mjs';
import {retargetFixture,segmentedSuits} from './retarget-fixture.mjs';

const byte=(...values)=>Buffer.from(values);
function int(value){const data=Buffer.alloc(4);data.writeInt32LE(value);return data;}
function floats(...values){
  const data=Buffer.alloc(values.length*4);
  values.forEach((x,i)=>data.writeFloatLE(x,i*4));
  return data;
}
function text(value){
  const data=Buffer.from(value,'utf16le');
  return Buffer.concat([int(data.length),data]);
}

// Only Scout's PMX 2.0 layout: four-byte indices, offset tails and no morphs.
function boneSection(bones){
  const records=[int(bones.length)];
  for(const {name,englishName,position,parent,layer,bits,tailOffset,grant,axis,ik} of bones){
    records.push(text(name),text(englishName),floats(...position),int(parent),int(layer),
      byte(bits&255,bits>>8),floats(...tailOffset));
    if(grant)records.push(int(grant.source),floats(grant.factor));
    if(axis)records.push(floats(...axis));
    if(ik){
      records.push(int(ik.target),int(ik.loops),floats(ik.angle),int(ik.links.length));
      for(const link of ik.links){
        records.push(int(link.id),byte(Number(!!link.min)));
        if(link.min)records.push(floats(...link.min,...link.max));
      }
    }
  }
  return Buffer.concat(records);
}

function display(name,englishName,ids){
  return Buffer.concat([text(name),text(englishName),byte(0),int(ids.length),
    ...ids.flatMap(id=>[byte(0),int(id)])]);
}

function leg(model,hip){
  const {bones,skin,positions,raw}=model,knee=hip+1,foot=hip+2;
  const top=bones[hip].position[1],middle=bones[knee].position[1],bottom=bones[foot].position[1];
  const split=top-3.45;
  bones[knee].position[1]=split;
  bones[hip].tailOffset[1]=-3.45;
  bones[knee].tailOffset[1]=-5.55;
  // Split by height, including the part of the knee bearing above its pivot.
  // Apply the inverse transpose of the piecewise Y scale to the normals.
  for(const [v,at] of skin.offsets.entries()){
    const id=skin.links[4*v],y=positions[3*v+1];
    if((id!==hip&&id!==knee)||y>=top||y<=bottom)continue;
    const scale=y>=middle?(top-split)/(top-middle):(split-bottom)/(middle-bottom);
    raw.writeFloatLE(split+(y-middle)*scale,at+4);
    const normal=new Vector3().fromArray(skin.normals,3*v);
    normal.y/=scale;
    floats(...normal.normalize()).copy(raw,at+12);
  }
}

function articulated(target,sleeves){
  const model=parsePmx(target,{deform:true,skeleton:true});
  const {bones,layout,skin,positions}=model;
  const original=boneSection(bones),start=layout.morphStart-original.length;
  if(!original.equals(target.subarray(start,layout.morphStart))||skin.kind.some(k=>k!==0))
    throw new Error('Unexpected Scout bone or skin layout');

  const twists=[],followers=[],controls=[],second=[],additional=[];
  for(const [side,en,arm,hip] of [['左','Left',8,11],['右','Right',16,19]]){
    leg(model,hip);
    for(const [id,label,alias] of [[arm,'腕捩','ArmTwist'],[arm+1,'手捩','ForeArmTwist']]){
      const base=bones[id],tip=bones[id+1],origin=new Vector3(...base.position);
      const delta=new Vector3(...tip.position).sub(origin),axis=delta.clone().normalize();
      const along=t=>origin.clone().addScaledVector(delta,t).toArray();
      const offset=t=>delta.clone().multiplyScalar(t).toArray();
      const twist=bones.length+twists.length,half=twist+4;
      const bands=sleeves?.get(id),pivot=bands?.[2].t??.7;
      const joint=(suffix,parent,t)=>({name:side+label+suffix,englishName:en+alias+suffix,
        parent,layer:base.layer,position:along(t)});
      const fixed={bits:0x41a,axis:axis.toArray()};
      const follow=source=>({bits:0x102,tailOffset:[0,0,0],grant:{source,factor:.5}});
      twists.push({...joint('',id,pivot),...fixed,tailOffset:offset(bands?bands[4].t-pivot:.3)});
      followers.push({...joint('1',id,bands?.[1].t??.5),...follow(twist)});
      base.tailOffset=offset(pivot);
      // The original elbow and wrist IDs precede their new parents. MMD
      // evaluates by deform layer first, then by index within each layer.
      tip.layer=base.layer+1;
      if(bands){
        // Relay keeps Atlas's 23..30 and both foot controls at 31..32.
        // A second half-speed rotor inherits the first rotor as its parent.
        const next=twist+10;
        second.push({...joint('2',twist,bands[4].t),...fixed,tailOffset:offset(1-bands[4].t)});
        additional.push({...joint('3',twist,bands[3].t),...follow(next)});
        tip.parent=next;
        const owners=[id,half,twist,next+4,next];
        for(const [i,{first,end}] of bands.entries())
          for(let v=first;v<end;v++)target.writeInt32LE(owners[i],skin.offsets[v]+33);
        continue;
      }
      tip.parent=twist;
      // Keep the rigid shoulder/elbow bearing on the base. Each sleeve
      // ring gets one BDEF1 owner according to its projection along the arm.
      for(const [v,at] of skin.offsets.entries()){
        if(skin.links[4*v]!==id)continue;
        const t=new Vector3().fromArray(positions,3*v).sub(origin).dot(delta)/delta.lengthSq();
        if(t>.25)target.writeInt32LE(t<.68?half:twist,at+33);
      }
    }
    controls.push({name:side+'足ＩＫ',englishName:en+'FootIK',position:bones[hip+2].position,
      parent:0,layer:1,bits:0x3e,tailOffset:[0,0,-1],
      ik:{target:hip+2,loops:32,angle:Math.PI/4,
        links:[{id:hip+1,min:[-2.6,0,0],max:[0,0,0]},{id:hip}]}});
  }

  // Keep the suit's original triangles, materials, display frames and physics.
  const rig=[...bones,...twists,...followers,...controls,...second,...additional];
  const twistIds=rig.flatMap((b,i)=>b.axis?[i]:[]);
  const ikIds=rig.flatMap((b,i)=>b.ik?[i]:[]);
  const header=17,name=sleeves?'Relay':'Atlas';
  return Buffer.concat([
    target.subarray(0,header),text(name),text(name),
    target.subarray(header+2*text(model.name).length,start),
    boneSection(rig),
    target.subarray(layout.morphStart,layout.nodeStart),int(layout.nodeCount+2),
    target.subarray(layout.nodeStart+4,layout.nodeEnd),
    display('捩','Twist',twistIds),display('足ＩＫ','Foot IK',ikIds),target.subarray(layout.nodeEnd)
  ]);
}

export function advancedFixture(){
  const {source,target,motion}=retargetFixture();
  return {source,target:articulated(target),motion};
}

export function serialFixture(){
  const {source,target,sleeves}=segmentedSuits();
  return {source,target:articulated(target,sleeves)};
}
