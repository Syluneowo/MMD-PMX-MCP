// Original mechanical courier. No external mesh, textures or copyrighted models.
import {writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

export function fixture() {
  const segments=40,rings=24;
  const bones=[],vertices=[],groups=new Map();
  const palettes={metal:[0.20,0.32,0.49],cloth:[0.14,0.58,0.59],skin:[1,0.79,0.51],
    hair:[0.21,0.14,0.24],visor:[0.02,0.06,0.11],light:[0.92,0.74,0.33],ribbon:[0.84,0.28,0.15]};
  const bone=(name,parent,p,offset)=>bones.push({name,parent,p,offset})-1;
  const center=bone('センター',-1,[0,9,0],[0,1,0]);
  const spine=bone('上半身',center,[0,10,0],[0,4,0]);
  const head=bone('頭',spine,[0,15,0],[0,3,0]);
  function ball(mat,b,c,r) {
    if(!groups.has(mat))groups.set(mat,[]);
    const faces=groups.get(mat),first=vertices.length;
    for(let y=0;y<=rings;y++){
      for(let x=0;x<segments;x++){
        const a=x*2*Math.PI/segments,t=y*Math.PI/rings;
        const n=[Math.cos(a)*Math.sin(t),Math.cos(t),Math.sin(a)*Math.sin(t)];
        const normal=n.map((v,i)=>v/r[i]),len=Math.hypot(...normal);
        vertices.push({p:n.map((v,i)=>v*r[i]+c[i]),n:normal.map(v=>v/len),uv:[x/segments,y/rings],b});
        if(y===0)continue;
        const j=first+y*segments+x,k=first+y*segments+(x+1)%segments;
        if(y>1)faces.push(j-segments,k-segments,j);
        if(y<rings)faces.push(k-segments,k,j);
      }
    }
  }
  ball('cloth',spine,[0,12,0],[2.65,3.6,1.65]);
  ball('metal',center,[0,9,0],[2.45,1.25,1.5]);
  ball('skin',head,[0,16.7,0],[2.8,2.7,2.4]);
  ball('hair',head,[0,18,0.4],[2.9,1.65,2.4]);
  ball('visor',head,[0,16.7,-1.55],[2.55,1.25,1.2]);
  ball('metal',spine,[0,12.5,1.5],[2.3,2.75,1.15]);
  for(const side of [-1,1]){
    const s=side>0?'左':'右';
    ball('light',head,[side*0.95,16.7,-2.7],[0.34,0.64,0.18]);
    ball('metal',head,[side*2.76,16.7,0],[0.42,0.92,0.93]);
    let parent=spine;
    for(let i=0;i<7;i++){
      const x=side*(2.1+i*0.82),y=13.45-i*0.47;
      parent=bone(s+'Arm'+i,parent,[x,y,0],[side*0.82,-0.47,0]);
      ball(i%2?'metal':'cloth',parent,[x,y,0],[0.74,0.77,0.76]);
    }
    parent=center;
    for(let i=0;i<9;i++){
      const y=8.85-i;
      parent=bone(s+'Leg'+i,parent,[side*1.25,y,0],[0,-1,0]);
      ball(i%2?'metal':'cloth',parent,[side*1.25,y,0],[0.94,0.95,0.97]);
    }
    ball('metal',parent,[side*1.25,0.75,-0.55],[1.14,0.74,1.72]);
    parent=head;
    for(let i=0;i<16;i++){
      const v=[side*(3.12+0.18*Math.sin(i/3)),16-i*0.65,1.5+i*0.13];
      parent=bone(s+'Braid'+i,parent,v,[0,-0.65,0.13]);
      ball('hair',parent,v,[0.38,0.55,0.45]);
    }
    for(let i=0;i<6;i++)ball('ribbon',head,[side*0.38,14-i*0.63,-1.7],[0.4,0.63,0.21]);
  }
  const out=Buffer.alloc(16*1024*1024);let o=0;
  const bytes=x=>{x.copy(out,o);o+=x.length;};
  const int=x=>{o=out.writeInt32LE(x,o);};
  const f=(...xs)=>xs.forEach(v=>{o=out.writeFloatLE(v,o);});
  const u8=(...xs)=>xs.forEach(x=>{o=out.writeUInt8(x,o);});
  const str=x=>{const b=Buffer.from(x,'utf8');int(b.length);bytes(b);};
  bytes(Buffer.from('PMX '));f(2);u8(8,1,0,4,4,4,4,4,4);
  str('Courier');str('Courier');str('Original MCP test model');str('');
  int(vertices.length);
  for(const {p,n,uv,b} of vertices){f(...p,...n,...uv);u8(0);int(b);f(1);}
  int([...groups.values()].reduce((a,g)=>a+g.length,0));
  for(const g of groups.values())for(const j of g)int(j);
  int(0);int(groups.size);
  for(const [name,idx] of groups){
    str(name);str(name);f(...palettes[name],1,0.3,0.3,0.3,20,...palettes[name].map(x=>x*0.45));
    u8(0x1f);f(0.05,0.08,0.1,1,0.4);int(-1);int(-1);u8(0,1,0);str('');int(idx.length);
  }
  int(bones.length);
  for(const b of bones){str(b.name);str(b.name);f(...b.p);int(b.parent);int(0);u8(b.parent<0?30:26,0);f(...b.offset);}
  int(1);str('Lift');str('Lift');u8(4,1);int(1000);
  for(let i=0;i<1000;i++){int(i);f(0,0.4,0);}
  int(3);str('Root');str('Root');u8(1);int(1);u8(0);int(0);
  str('表情');str('Exp');u8(1);int(1);u8(1);int(0);
  str('Rig');str('Rig');u8(0);int(bones.length-1);
  for(let i=1;i<bones.length;i++){u8(0);int(i);}
  int(0);int(0);
  return out.subarray(0,o);
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 await writeFile(process.argv[2]||'Courier.pmx',fixture(),{flag:'wx'});
}
