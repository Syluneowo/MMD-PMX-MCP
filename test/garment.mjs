// Original pinned fabric swatch and a moving ellipsoid. The start and end
// poses are clear. Only interpolated frames around the middle intersect.
import {makeVmd} from '../vmd.mjs';

// A second rig uses different names for the same two channels. Keep all
// key data unchanged so byte equivalence is checkable after remapping.
export function alternateNames(vmd){
  const renamed=Buffer.from(vmd);
  const mappings=[{type:'bone',from:'Base',to:'Form'},{type:'bone',from:'Pole',to:'Rail'}];
  for(let i=0;i<vmd.readUInt32LE(50);i++){
    const at=54+i*111,name=vmd.toString('ascii',at,at+4);
    renamed.write(mappings.find(m=>m.to===name).from,at,4,'ascii');
  }
  return {renamed,mappings};
}

export function garment(soft=false){
  const verts=[],panel=[],trim=[],body=[],pins=[];
  const w=20,h=28,segments=40,rings=28;
  for(let j=0;j<=h;j++)for(let i=0;i<=w;i++){
    const u=i/w,v=j/h,id=verts.length;
    verts.push({p:[(u-.5)*(2.8+v*.38),5.5-v*4.6,-1.45+v*.055*Math.sin(8*Math.PI*u)],
      n:[0,0,-1],uv:[u,v],bone:1});
    if(!j)pins.push(id);
    if(!i||!j)continue;
    const dst=!soft&&(j===h||j===h-2||i===1||i===w||j===1)?trim:panel;
    dst.push(id-w-2,id-w-1,id,id-w-2,id,id-1);
  }
  const begin=verts.length;
  for(let y=0;y<=rings;y++)for(let x=0;x<segments;x++){
    const t=y*Math.PI/rings,a=x*2*Math.PI/segments;
    const d=[Math.cos(a)*Math.sin(t),Math.cos(t),Math.sin(a)*Math.sin(t)],r=[1.98,2,1.2];
    const n=d.map((s,i)=>s/r[i]),len=Math.hypot(...n);
    verts.push({p:d.map((s,i)=>s*r[i]+[0,3,0][i]),n:n.map(s=>s/len),uv:[x/segments,y/rings],bone:0});
    if(!y)continue;
    const j=begin+y*segments+x,k=begin+y*segments+(x+1)%segments;
    if(y>1)body.push(j-segments,k-segments,j);
    if(y<rings)body.push(k-segments,k,j);
  }
  const groups=[['Form',[.37,.16,.13],body],['Satin',[.018,.31,.36],panel]];
  if(!soft)groups.push(['Border',[.94,.56,.15],trim]);
  const out=Buffer.alloc(512*1024);let p=0;
  const bytes=a=>{p+=a.copy(out,p);};
  const int=n=>{p=out.writeInt32LE(n,p);};
  const f=(...values)=>values.forEach(n=>{p=out.writeFloatLE(n,p);});
  const byte=(...values)=>bytes(Buffer.from(values));
  const str=s=>{const data=Buffer.from(s,'utf16le');int(data.length);bytes(data);};
  const label=s=>{str(s);str(s);};
  bytes(Buffer.from('PMX '));f(soft?2.1:2);byte(8,0,0,4,4,4,4,4,4);
  label('Swatch');str('Original motion and cloth test');str('');
  int(verts.length);
  for(const v of verts){f(...v.p,...v.n,...v.uv);byte(0);int(v.bone);f(1);}
  int(body.length+trim.length+panel.length);
  for(const [,,faces] of groups)faces.forEach(int);
  int(0);int(groups.length);
  for(const [name,color,faces] of groups){
    label(name);f(...color,1,.2,.2,.2,12,...color.map(x=>x*.42));
    byte(15);f(0,0,0,1,.4);int(-1);int(-1);byte(0,1,0);str('');int(faces.length);
  }
  int(2);
  for(const name of ['Form','Rail']){
    label(name);f(0,name==='Form'?3:5.5,0);int(-1);int(0);byte(30,0);f(0,.5,0);
  }
  int(0);int(3);label('Root');byte(1);int(1);byte(0);int(0);
  str('表情');str('Exp');byte(1);int(0);
  label('Rail');byte(0);int(1);byte(0);int(1);int(0);int(0);
  if(soft){
    int(1);label('Fabric');byte(0);int(1);byte(0,0,0,0);
    int(1);int(1);f(.6,.045);int(0);
    f(1,.05,0,0,0,0,.3,0,1,.1,1,.7);f(1,1,1,.5,.5,.5);
    int(1);int(4);int(0);int(4);f(.95,.1,1);int(0);int(pins.length);pins.forEach(int);
  }
  const bones=[0,24,48].flatMap(frame=>['Form','Rail'].map(name=>({
    name,frame,position:frame!==24?[0,0,0]:name==='Form'?[.12,0,-.8]:[.26,0,0],quaternion:[0,0,0,1]
  })));
  return {pmx:out.subarray(0,p),vmd:makeVmd({modelName:'Swatch',bones,morphs:[],camera:[]}),pins};
}
