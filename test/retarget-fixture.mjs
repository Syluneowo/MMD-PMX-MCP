// Original texture-free flight suits. Scout has Pilot's hierarchy with
// different proportions and rest pose. Rover omits both root controls.
import {Euler,Quaternion} from 'three';
import {makeVmd} from '../vmd.mjs';

const rad=Math.PI/180;
const ball=[[1,0],[.866,.5],[.5,.866],[0,1],[-.5,.866],[-.866,.5],[-1,0]];
const shell=[[1,0],[.94,.62],[.72,.91],[.42,1],[-.5,.97],[-.8,.82],[-.96,.54],[-1,0]];
const rim=[[1,0],[1,.83],[.66,1],[-.66,1],[-1,.83],[-1,0]];

function suit(scout,compact=false,sleeves){
  const name=compact?'Rover':scout?'Scout':'Pilot',leg=scout?4.5:3,ankle=scout?1.05:.7,h=2*leg+ankle;
  const angle=(scout?38:0)*rad,upper=scout?2.45:2.15,lower=scout?2.2:1.95;
  const palette={
    Enamel:compact?[.38,.25,.82]:scout?[.025,.57,.51]:[.95,.26,.055],Porcelain:[.85,.91,.91],
    Joint:[.065,.10,.16],Alloy:[.22,.32,.41],Glass:[.009,.025,.055],
    Signal:scout?[1,.64,.12]:[.13,.96,1],Bezel:[.014,.032,.055],Amber:[1,.4,.018]
  };
  const bones=[],vertices=[],groups=new Map();
  function bone(en,jp,parent,p,tail){
    const b={id:bones.length,name:scout?jp:en,en,parent:parent?.id??-1,p,tail};
    bones.push(b);return b;
  }
  // Revolve a top-to-bottom profile around local Y. A single vertex at each
  // pole closes the surface without zero-area triangles or a duplicated seam.
  function part(b,mat,[x,y,z],[rx,ry,rz],profile=ball,turn=0,n=12,face=0){
    if(!groups.has(mat))groups.set(mat,[]);
    const triangles=groups.get(mat),c=Math.cos(turn),s=Math.sin(turn);
    const rotate=(a,b,d)=>{
      if(face)[b,d]=[-face*d,face*b]; // Turn local +Y toward the front or back.
      return [c*a-s*b,s*a+c*b,d];
    };
    let last;
    for(const [i,[v,r]] of profile.entries()){
      const [top,tr]=profile[i-1]??profile[i],[bottom,br]=profile[i+1]??profile[i];
      const ring=[];
      for(let j=0;j<(r?n:1);j++){
        const u=Math.cos(2*Math.PI*j/n),w=Math.sin(2*Math.PI*j/n);
        const [dx,dy,dz]=rotate(rx*r*u,ry*v,rz*r*w);
        const normal=r?rotate((top-bottom)*u/rx,(br-tr)/ry,(top-bottom)*w/rz):rotate(0,v,0);
        const len=Math.hypot(...normal);
        ring.push(vertices.length);
        vertices.push({bone:b.id,p:[x+dx,y+dy,z+dz],normal:normal.map(t=>t/len)});
      }
      if(last)for(let j=0;j<n;j++){
        const k=(j+1)%n,a=last[j]??last[0],d=ring[j]??ring[0];
        if(last.length>1)triangles.push(a,last[k],d);
        if(ring.length>1)triangles.push(last[k]??a,ring[k],d);
      }
      last=ring;
    }
  }
  // Limbs are rigid pieces separated by spherical bearings. Every vertex is
  // BDEF1, so the two rigs also give an exact check on transformed positions.
  function sleeve(b,mat,start,end,r,profile=shell,n=10){
    const [x,y,z]=b.p,[dx,dy]=b.tail,t=(start+end)/2;
    part(b,mat,[x+t*dx,y+t*dy,z],[r,Math.hypot(dx,dy)*(end-start)/2,r],
      profile,Math.atan2(dx,-dy),n);
  }
  function segmented(b,forearm){
    const [x,y,z]=b.p,[dx,dy]=b.tail,length=Math.hypot(dx,dy),turn=Math.atan2(dx,-dy);
    const start=forearm ? .26 : .44,end=length-(forearm ? .23 : .27),pitch=(end-start)/5;
    const radii=forearm?[.44,.46,.47,.45,.42]:[.49,.48,.47,.46,.45];
    const bevel=[[1,0],[1,.86],[.88,.96],[.66,1],[-.66,1],[-.88,.96],[-1,.86],[-1,0]];
    const bands=[];
    sleeves.set(b.id,bands);
    for(const [i,r] of radii.entries()){
      // Each closed collar, its lens and its reverse-side vents turn as one.
      // Narrow dark spacers occupy the gaps without bridging adjacent rings.
      const a=start+i*pitch,t=(a+pitch/2)/length,first=vertices.length;
      if(i)sleeve(b,'Joint',(a-.016)/length,(a+.016)/length,r-.04,rim,24);
      const cap=i===0||i===4;
      sleeve(b,cap!==forearm?'Enamel':'Porcelain',(a+.018)/length,(a+pitch-.018)/length,r,bevel,24);
      const center=(depth,u=t)=>[x+u*dx,y+u*dy,z+depth];
      part(b,'Bezel',center(-r+.018),[.204,.068,.125],bevel,turn,20,-1);
      part(b,'Amber',center(-r-.05),[.151,.035,.086],shell,turn,20,-1);
      for(const sign of [-1,1])
        part(b,'Joint',center(r-.012,t+sign*.055/length),[.159,.037,.031],rim,turn,14,1);
      bands.push({t,first,end:vertices.length});
    }
  }
  const root=compact?null:bone('Root','全ての親',null,[0,0,0],[0,.8,0]);
  const center=compact?null:bone('Center','センター',root,[0,h,0],[0,0,-1]);
  const hips=bone('Hips','下半身',center,[0,h+.35,0],[0,-.8,0]);
  const spine=bone('Spine','上半身',center??hips,[0,h+.62,0],[0,1.3,0]);
  const chest=bone('Spine1','上半身2',spine,[0,h+1.92,0],[0,2.2,0]);
  const neck=bone('Neck','首',chest,[0,h+4.12,0],[0,.56,0]);
  const head=bone('Head','頭',neck,[0,h+4.68,0],[0,1.88,0]);
  part(hips,'Joint',[0,h+.15,0],[1.32,.68,.74],shell);
  part(hips,'Enamel',[0,h+.42,0],[1.28,.32,.79],rim);
  part(spine,'Alloy',[0,h+1.32,0],[.93,1.04,.65],shell);
  part(spine,'Joint',[0,h+1.35,0],[.97,.16,.68],rim);
  part(chest,'Porcelain',[0,h+2.85,0],[1.49,1.31,.93],shell);
  part(chest,'Enamel',[0,h+3.16,-.22],[1.46,.92,.86],shell);
  part(chest,'Joint',[0,h+3.11,-1.035],[.46,.43,.115],ball,0,6);
  part(chest,'Signal',[0,h+3.11,-1.14],[.24,.23,.055],ball,0,6);
  part(neck,'Joint',[0,h+4.36,0],[.53,.58,.5],rim);
  part(neck,'Enamel',[0,h+4.31,0],[.8,.16,.74],rim);
  part(head,'Porcelain',[0,h+5.85,0],[1.39,1.31,1.15],shell,0,16);
  part(head,'Glass',[0,h+5.81,-.68],[1.32,.83,.71],shell,0,16);
  for(const side of [1,-1]){
    part(head,'Signal',[side*.45,h+5.83,-1.32],[.13,.33,.095],shell,0,8);
    part(head,'Joint',[side*1.35,h+5.8,0],[.59,.17,.59],rim,Math.PI/2);
    part(head,'Enamel',[side*1.52,h+5.8,0],[.44,.09,.44],rim,Math.PI/2);
    const en=side>0?'Left':'Right',jp=side>0?'左':'右';
    const limb=(name,label,parent,p,tail)=>bone(en+name,jp+label,parent,p,tail);
    const tip=b=>b.p.map((x,i)=>x+b.tail[i]);
    const armOffset=d=>[side*d*Math.cos(angle),-d*Math.sin(angle),0];
    const shoulder=limb('Shoulder','肩',chest,[side*.82,h+3.61,0],[side*.96,0,0]);
    const arm=limb('Arm','腕',shoulder,tip(shoulder),armOffset(upper));
    const fore=limb('ForeArm','ひじ',arm,tip(arm),armOffset(lower));
    const hand=limb('Hand','手首',fore,tip(fore),armOffset(1.08));
    sleeve(shoulder,'Alloy',.12,1,.38);
    part(arm,'Joint',arm.p,[.59,.59,.59]);
    if(sleeves)segmented(arm,false);
    else{
      sleeve(arm,'Porcelain',.12,.93,.47);
      sleeve(arm,'Enamel',.16,.44,.52,rim);
    }
    part(fore,'Joint',fore.p,[.39,.39,.39]);
    if(sleeves)segmented(fore,true);
    else{
      sleeve(fore,'Enamel',.10,.94,.45);
      sleeve(fore,'Porcelain',.67,.83,.47,rim);
    }
    part(hand,'Joint',hand.p,[.335,.335,.335]);
    sleeve(hand,'Alloy',.1,1.1,.41);
    const [tx,ty]=armOffset(.49);
    part(hand,'Porcelain',[hand.p[0]+tx,hand.p[1]+ty,-.33],[.24,.22,.19]);
    const thigh=limb('UpLeg','足',hips,[side*.82,h,0],[0,-leg,0]);
    const shin=limb('Leg','ひざ',thigh,tip(thigh),[0,-leg,0]);
    const foot=limb('Foot','足首',shin,tip(shin),[0,.35-ankle,-.81]);
    const toe=limb('ToeBase','つま先',foot,tip(foot),[0,0,-.62]);
    const x=foot.p[0];
    part(thigh,'Joint',thigh.p,[.54,.54,.54]);
    sleeve(thigh,'Porcelain',.08,.94,.595);
    sleeve(thigh,'Alloy',.64,.77,.606,rim);
    part(shin,'Joint',shin.p,[.515,.515,.515]);
    part(shin,'Enamel',[x,shin.p[1],-.415],[.37,.43,.19],shell);
    sleeve(shin,'Porcelain',.08,.93,.55);
    sleeve(shin,'Enamel',.26,.42,.57,rim);
    part(foot,'Joint',foot.p,[.47,.47,.47]);
    part(foot,'Enamel',[x,.44*ankle+.15,-.15],[.59,.48*ankle+.06,.79],shell);
    part(foot,'Joint',[x,.115,-.38],[.63,.115,1.04],rim);
    part(toe,'Alloy',[x,.365,-.9],[.59,.225,.52],shell);
  }
  return encodePmx(name,bones,vertices,groups,palette,compact);
}

function encodePmx(name,bones,vertices,groups,palette,compact){
  const count=[...groups.values()].reduce((n,g)=>n+g.length,0);
  const out=Buffer.alloc(vertices.length*41+count*4+8192);
  let at=0;
  const bytes=a=>{at+=a.copy(out,at);};
  const byte=(...v)=>bytes(Buffer.from(v));
  const int=x=>{at=out.writeInt32LE(x,at);};
  const f=(...v)=>v.forEach(x=>{at=out.writeFloatLE(x,at);});
  const text=s=>{const data=Buffer.from(s,'utf16le');int(data.length);bytes(data);};
  const label=(jp,en=jp)=>{text(jp);text(en);};
  bytes(Buffer.from('PMX '));f(2);byte(8,0,0,4,4,4,4,4,4);
  label(name);label('Original flight suit for motion retargeting');
  int(vertices.length);
  for(const v of vertices){f(...v.p,...v.normal,0,0);byte(0);int(v.bone);f(1);}
  int(count);for(const indices of groups.values())indices.forEach(int);
  int(0);int(groups.size);
  for(const [mat,indices] of groups){
    const color=palette[mat],shine=mat==='Glass'?.48:.13;
    const ambient=mat==='Signal'||mat==='Amber' ? .86 : .42;
    label(mat);f(...color,1,shine,shine,shine,28,...color.map(x=>x*ambient));
    byte(15);f(.02,.03,.05,1,.3);int(-1);int(-1);byte(0,1,0);text('');int(indices.length);
  }
  int(bones.length);
  for(const b of bones){
    label(b.name,compact?'':b.en);f(...b.p);int(b.parent);int(0);byte(b.id<(compact?1:2)?30:26,0);f(...b.tail);
  }
  int(0);int(5);
  function display(jp,en,special,list){
    label(jp,en);byte(special);int(list.length);
    for(const b of list){byte(0);int(b.id);}
  }
  display('Root','Root',1,[bones[0]]);display('表情','Exp',1,[]);
  const limbs=bones.length-16;
  display('体','Body',0,bones.slice(1,limbs));
  display('左','Left',0,bones.slice(limbs,limbs+8));display('右','Right',0,bones.slice(limbs+8));
  int(0);int(0);
  return out.subarray(0,at);
}

function wave(){
  const bones=[];
  const rotation=(x=0,y=0,z=0,order='XYZ')=>new Quaternion().setFromEuler(new Euler(x,y,z,order));
  for(let frame=0;frame<=60;frame++){
    const key=(name,q,position=[0,0,0])=>bones.push({name,frame,position,quaternion:q.toArray()});
    const t=frame*Math.PI/60,ease=Math.sin(Math.min(frame,60-frame,18)*Math.PI/36)**2;
    const wave=ease*Math.sin(6*t),turn=ease*Math.sin(t);
    const x=.62*turn,drop=ease*(.48+.16*Math.cos(4*t)),z=.33*ease;
    key('Center',rotation(),[x,-drop,z]);
    key('Spine',rotation(-.09*ease,-.21*turn,.055*ease));
    key('Spine1',rotation(0,-.18*turn,-.095*ease));
    key('Neck',rotation(0,.14*turn,.075*ease));
    key('Head',rotation(.065*ease,.18*turn,.045*wave));
    key('LeftShoulder',rotation(0,.07*ease,.18*ease));
    key('LeftArm',rotation(-.06*ease,.5*ease,-.56*ease));
    key('LeftForeArm',rotation(0,.12*ease,1.96*ease+.37*wave));
    key('LeftHand',rotation(0,0,.32*wave));
    key('RightShoulder',rotation(0,-.08*ease,.08*ease));
    key('RightArm',rotation(.08*ease,-.16*ease,1.06*ease));
    key('RightForeArm',rotation(0,-.46*ease,.15*ease));
    key('RightHand',rotation(0,.09*ease,-.12*ease));
    // The two 3-unit links meet halfway along the hip-to-ankle vector.
    // Cancel their net rotation at the ankle to keep both soles flat.
    const d=Math.hypot(x,6-drop),roll=-Math.atan2(x,6-drop),pitch=Math.atan2(z,d);
    const bend=Math.acos(Math.min(1,Math.hypot(d,z)/6));
    for(const side of ['Left','Right']){
      key(side+'UpLeg',rotation(pitch+bend,0,roll,'ZXY'));
      key(side+'Leg',rotation(-2*bend));
      key(side+'Foot',rotation(bend-pitch,0,-roll));
    }
  }
  return makeVmd({modelName:'Pilot',bones,morphs:[],camera:[]});
}

export function retargetFixture(){
  return {source:suit(false),target:suit(true),motion:wave()};
}

export function compactTarget(){
  return suit(true,true);
}

export function segmentedSuits(){
  const sleeves=new Map();
  return {source:suit(false),target:suit(true,false,sleeves),sleeves};
}
