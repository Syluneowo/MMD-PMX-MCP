import assert from 'node:assert/strict';
import {parsePmx} from '../pmx-reader.mjs';
import {makeVmd} from '../vmd.mjs';
import {fixture} from './fixture.mjs';
import {courierMotion} from './motion.mjs';

// Keep the original motion's Japanese names and give the larger rig English aliases.
function english(name){
  const labels={'センター':'Center','上半身':'UpperBody','頭':'Head'};
  return labels[name]??name.replace(/^左/,'Left').replace(/^右/,'Right');
}

export function courierPair(){
  const source=fixture(),scaled=Buffer.from(source);
  const {skin,bones,morphs,layout}=parsePmx(source,{deform:true,skeleton:true});
  function scaleVector(at){
    for(let i=at;i<at+12;i+=4)scaled.writeFloatLE(source.readFloatLE(i)*1.25,i);
  }
  for(const at of skin.offsets)scaleVector(at);
  for(const {kind,start,length} of morphs){
    assert.equal(kind,1); // Courier's Lift contains vertex offsets.
    for(let i=0;i<length;i++)scaleVector(start+i*(layout.vertex+12)+layout.vertex);
  }

  // Courier writes two UTF-8 labels, position, parent, layer, flags and tail offset.
  // Work backwards so replacing a label never changes a later source offset.
  let end=layout.morphStart;
  const parts=[scaled.subarray(end)];
  for(const {name,englishName,bits} of bones.toReversed()){
    assert.ok(bits===30||bits===26);
    const position=end-(12+layout.bone+4+2+12);
    scaleVector(position);
    scaleVector(end-12);
    const alias=Buffer.from(english(name)),size=Buffer.alloc(4);
    size.writeInt32LE(alias.length);
    const second=position-4-Buffer.byteLength(englishName);
    const start=second-4-Buffer.byteLength(name);
    parts.push(Buffer.concat([scaled.subarray(start,second),size,alias,scaled.subarray(position,end)]));
    end=start;
  }
  assert.equal(source.readInt32LE(end-4),bones.length);
  parts.push(scaled.subarray(0,end));
  const target=Buffer.concat(parts.reverse());
  const motion=makeVmd({...courierMotion().motion,morphs:[],camera:[]});
  return {source,target,motion};
}
