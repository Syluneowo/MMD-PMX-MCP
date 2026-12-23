import iconv from 'iconv-lite';
import {z} from 'zod';
import {writeFile} from 'node:fs/promises';

export const frame=z.int().min(0).max(999999);
const scalar=z.number().min(-1e6).max(1e6);
const xyz=z.array(scalar).length(3);
const name=z.string().trim().min(1).max(20);
const bone=z.strictObject({name,frame,position:xyz,quaternion:z.array(z.number().min(-1).max(1)).length(4)});
const morph=z.strictObject({name,frame,weight:z.number().min(0).max(1)});
const camera=z.strictObject({frame,distance:scalar,target:xyz,rotationDegrees:xyz,fov:z.int().min(1).max(135),perspective:z.boolean().default(true)});
export const vmdInput={
  modelName:name.optional(),bones:z.array(bone).max(3000).default([]),
  morphs:z.array(morph).max(3000).default([]),camera:z.array(camera).max(3000).default([])
};
function fixed(text,n){
  const bytes=iconv.encode(text,'cp932');
  if(text.includes('\0')||bytes.length>n||iconv.decode(bytes,'cp932')!==text)throw new Error('Name not representable within '+n+' Shift-JIS bytes: '+text);
  const buf=Buffer.alloc(n);bytes.copy(buf);return buf;
}
function u32(v){const b=Buffer.alloc(4);b.writeUInt32LE(v);return b;}
function floats(values){const b=Buffer.alloc(values.length*4);values.forEach((v,i)=>b.writeFloatLE(v,4*i));return b;}
function sorted(keys) {
  const unique=new Set();
  for (const k of keys) {
    const id=JSON.stringify([k.name,k.frame]);
    if(unique.has(id))throw new Error('Duplicate key at frame '+k.frame);
    unique.add(id);
  }
  return [...keys].sort((a,b)=>a.frame-b.frame);
}
export function makeVmd({modelName,bones,morphs,camera}){
  if(camera.length && (modelName||bones.length||morphs.length))throw new Error('Use a separate camera VMD');
  if(!camera.length && (!modelName||!bones.length&&!morphs.length))throw new Error('Supply camera keys or modelName and bone/morph keys');
  const out=[fixed('Vocaloid Motion Data 0002',30),fixed(camera.length?'カメラ・照明':modelName,20),u32(bones.length)];
  const linear=[20,20,20,20,20,20,20,20,107,107,107,107,107,107,107,107];
  const curves=Buffer.from([0,1,2,3].flatMap(offset=>linear.slice(offset).concat(Array(offset).fill(0))));
  for (const k of sorted(bones)) {
    const length=Math.hypot(...k.quaternion);
    if(length<0.00001) throw new Error('Zero quaternion');
    out.push(fixed(k.name,15),u32(k.frame),floats(k.position),floats(k.quaternion.map(v=>v/length)),curves);
  }
  out.push(u32(morphs.length));
  for(const k of sorted(morphs))out.push(fixed(k.name,15),u32(k.frame),floats([k.weight]));
  out.push(u32(camera.length));
  for(const k of sorted(camera))out.push(u32(k.frame),floats([k.distance,...k.target,...k.rotationDegrees.map(d=>d*Math.PI/180)]),
     Buffer.from(Array.from({length:6},()=>[20,107,20,107]).flat()),u32(k.fov),Buffer.from([k.perspective?0:1]));
  out.push(u32(0),u32(0),u32(0)); // Light, self-shadow, visibility/IK
  return Buffer.concat(out);
}
export async function saveVmd(path,options){
  const data=makeVmd(options);
  await writeFile(path,data,{flag:'wx'});
  return {path,bytes:data.length,boneKeys:options.bones.length,morphKeys:options.morphs.length,cameraKeys:options.camera.length};
}
