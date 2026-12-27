import {boneRole,normalizeBone} from './bone-names.mjs';

const marker=/(twist|roll|ツイスト|ロール|[捩捻](?:り|れ)?|ねじ[りれ]?|ネジ[リレ]?|ひねり|ヒネリ|扭[转轉]?)/iu;
const sides=new Map([['左','left'],['left','left'],['l','left'],['右','right'],['right','right'],['r','right']]);
const segments=new Map([
  ['leftUpperArm','UpperArm'],['leftLowerArm','LowerArm'],['leftHand','LowerArm'],
  ['leftUpperLeg','UpperLeg'],['leftLowerLeg','LowerLeg']
]);

function segmentOf(label){
  // Biped abbreviates UpArmTwist and ForeTwist. MMD 手捩 twists the forearm.
  if(label==='uparm')return 'UpperArm';
  if(label==='fore')return 'LowerArm';
  // Supply a fixed side only to look up unsided limb names in the shared table.
  return segments.get(boneRole('左'+label))??null;
}

export function twistRole(name){
  if(typeof name!=='string')return null;
  const leaf=name.normalize('NFKC').split(/[|/]/).at(-1);
  const token=marker.exec(leaf);
  if(!token)return null;
  // Check before normalization drops namespaces or joins separate ordinals.
  const fields=leaf.toLowerCase().split(':').map(field=>field.trim());
  if(fields.some(field=>/^(ik|fk|ctrl|mch|org|helper|aux)$/.test(field)))return null;
  if(/\d\D+\d/u.test(leaf.slice(token.index)))return null;
  // Split before reading side tags so the last L in Roll stays part of the word.
  const parts=normalizeBone(leaf).split(marker);
  if(parts.length!==3)return null;
  let side=null,segment=null,number=null;
  for(let part of [parts[0],parts[2]]){
    // Twist01.L, forearm_twist.L.001, and Twist02_ForeArm.
    const digits=/^\d+|\d+$/.exec(part);
    if(digits){
      if(number!==null||!Number.isSafeInteger(Number(digits[0])))return null;
      number=Number(digits[0]);
      part=digits.index?part.slice(0,digits.index):part.slice(digits[0].length);
    }
    if(!part)continue;
    // Check the whole label first so that Leg and LowerArm remain unsided.
    let role=segmentOf(part);
    if(!role){
      const tag=/^(?:left|right|左|右|l(?!ower|eg)|r)|(?:left|right|左|右|l|r)$/.exec(part);
      if(!tag||side)return null;
      side=sides.get(tag[0]);
      part=tag.index?part.slice(0,tag.index):part.slice(tag[0].length);
      if(!part)continue;
      role=segmentOf(part);
    }
    if(!role||segment)return null;
    segment=role;
  }
  if(fields.some(field=>sides.has(field)&&sides.get(field)!==side))return null;
  // An unqualified Roll can be a camera or IK control.
  if(!segment&&/^(?:roll|ロール)$/.test(parts[1]))return null;
  return {side,segment,number};
}
