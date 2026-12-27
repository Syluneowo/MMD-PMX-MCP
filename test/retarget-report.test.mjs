import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePmx} from '../pmx-reader.mjs';
import {animator,parseMotion} from '../motion.mjs';
import {makeVmd} from '../vmd.mjs';
import {retargetReport} from '../retarget-report.mjs';
import {garment} from './garment.mjs';

const {pmx,vmd}=garment();
const model=()=>parsePmx(pmx,{deform:true,skeleton:true});
const pair={source:0,target:0,method:'manual',confidence:1};
function action(name,scale){
  const bones=[0,20].map(frame=>({name,frame,position:[scale*frame,0,0],quaternion:[0,0,0,1]}));
  return parseMotion(makeVmd({modelName:'Action',camera:[],bones,morphs:[]}));
}
function payload(html){
  const match=html.match(/<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(match);
  assert(!match[1].includes('<'));
  return JSON.parse(match[1]);
}

test('the same absolute frames drive two independent world-space skeletons',async()=>{
  const source=model(),target=model();
  source.bones[1].parent=0;
  target.bones[0].name='Root';
  const a=action('Form',1),b=action('Root',2);
  const html=await retargetReport(source,target,a,b,{pairs:[pair],scale:2,start:7,end:9});
  const r=payload(html);
  assert(!Object.hasOwn(r,'diagnostics'));
  assert.deepEqual(r.frameNumbers,[7,8,9]);
  assert.deepEqual([r.start,r.end,r.step,r.scale],[7,9,1,2]);
  assert.deepEqual(r.source.bones[1],{index:1,name:'Rail',parent:0});
  assert.deepEqual(r.pairs,[pair]);
  for(const [i,f] of r.frameNumbers.entries()){
    assert.deepEqual(r.source.frames[i],[f,3,0,f,5.5,0]);
    assert.deepEqual(r.target.frames[i],[2*f,3,0,0,5.5,0]);
  }
  const single=payload(await retargetReport(source,target,a,b,{pairs:[pair],start:12,end:12}));
  assert.deepEqual(single.frameNumbers,[12]);assert.equal(single.step,1);
  assert.deepEqual(single.source.frames,[[12,3,0,12,5.5,0]]);
});

test('IK switches and mixed group morphs are evaluated without skinning vertices',async()=>{
  const source=model(),target=model(),a=action('Form',0);
  source.skin=target.skin=null;
  source.bones[0].position=[0,0,0];
  Object.assign(source.bones[1],{position:[1,0,0],parent:0});
  source.bones.push({name:'Goal',position:[0,1,0],layer:1,bits:32,parent:-1,
    ik:{target:1,loops:4,angle:Math.PI,links:[{id:0}]}});
  a.switches.set('Goal',[{frame:0,enabled:false},{frame:1,enabled:true}]);
  const raw=target.raw=Buffer.alloc(64);
  raw.writeFloatLE(50,4); // vertex 0
  raw.writeFloatLE(4,20);raw.writeFloatLE(1,44); // bone 0
  raw.writeFloatLE(1,52);raw.writeInt32LE(1,56);raw.writeFloatLE(.5,60);
  target.morphs=[['Vertex',1,0],['Bone',2,16],['Group',0,48]].map(([name,kind,start],i)=>
    ({name,kind,start,length:i===2?2:1}));
  const b=parseMotion(makeVmd({modelName:'Mixed',camera:[],bones:[],
    morphs:[{name:'Group',frame:0,weight:0},{name:'Group',frame:1,weight:.5}]}));
  const r=payload(await retargetReport(source,target,a,b,{pairs:[pair],end:1}));
  assert.deepEqual(r.source.frames.map(f=>f.slice(3,6)),[[1,0,0],[0,1,0]]);
  assert.deepEqual(r.target.frames.map(f=>f.slice(0,3)),[[0,3,0],[1,3,0]]);
});

test('each IK limit mode replays the corresponding animator pose on both sides',async()=>{
  const source=model(),target=model(),motion=action('Form',0);
  // The goal is 120 degrees around Y, beyond the hinge and the Euler pole.
  for(const [rig,max] of [[source,100],[target,110]]){
    rig.bones[0].position=[0,0,0];
    Object.assign(rig.bones[1],{position:[0,0,1],parent:0});
    rig.bones.push({name:'Goal',position:[Math.sqrt(3)/2,0,-.5],layer:1,bits:32,parent:-1,
      ik:{target:1,loops:1,angle:Math.PI,links:[{id:0,min:[0,0,0],max:[0,max*Math.PI/180,0]}]}});
  }
  for(const ikLimits of ['auto','legacy','off']){
    const r=payload(await retargetReport(source,target,motion,motion,{pairs:[pair],ikLimits,end:0}));
    for(const [rig,side] of [[source,r.source],[target,r.target]]){
      const expected=animator(rig,motion,{ikLimits}).updateSkeleton(0)[1].point.toArray();
      const actual=side.frames[0].slice(3,6);
      assert(actual.every((v,i)=>Math.abs(v-expected[i])<1e-6));
    }
  }
});

test('sampling limits both frame count and combined bone count while retaining the last frame',async()=>{
  const source=model(),target=model(),motion=parseMotion(vmd);
  for(const end of [0xffffffff,606]){
    if(end===606)for(let i=0;i<1000;i++)source.bones.push({...source.bones[0],name:'Extra'+i});
    const r=payload(await retargetReport(source,target,motion,motion,{pairs:[pair],start:7,end}));
    const frames=r.frameNumbers;
    assert.equal(frames[0],7);assert.equal(frames.at(-1),end);
    assert(frames.length<=600&&frames.length*(source.bones.length+target.bones.length)<=600000);
    assert(r.step>1);
    for(let i=1;i<frames.length;i++)assert.equal(frames[i],Math.min(end,frames[i-1]+r.step));
    for(const side of [r.source,r.target]){
      assert.equal(side.frames.length,frames.length);
      assert(side.frames.every(f=>f.length===side.bones.length*3));
    }
  }
});

test('payload escapes script terminators and replacement strings and omits paths and extra fields',async()=>{
  const source=model(),target=model(),motion=parseMotion(vmd);
  source.name="</script><i>$& $' $$";
  target.name='C:\\private-only\\output.pmx';
  source.bones[1].name='\\\\private-only\\share';
  source.bones.push({...source.bones[0],name:'骨'.repeat(119)+'🎞'});
  const html=await retargetReport(source,target,motion,motion,{pairs:[{...pair,path:'private-only'}],
    ambiguous:[1],unmatched:[2],combined:[{source:2,target:0,path:'private-only'}],start:0,end:0});
  const r=payload(html);
  assert.equal(r.source.name,source.name);
  assert(!html.includes('private-only'));
  assert.deepEqual(r.pairs,[pair]);
  assert.deepEqual(r.ambiguous,[1]);assert.deepEqual(r.unmatched,[2]);
  assert.deepEqual(r.combined,[{source:2,target:0}]);
  assert.deepEqual(Object.keys(r.source).sort(),['bones','frames','name']);
  assert.equal(r.source.bones[2].name,'骨'.repeat(119));
});

test('invalid ranges and out-of-bounds correspondences never produce an unusable replay',async()=>{
  const source=model(),target=model(),motion=parseMotion(vmd);
  const report=opts=>retargetReport(source,target,motion,motion,{pairs:[pair],...opts});
  for(const options of [{start:-1},{start:7,end:6},{end:.5},{end:2**32}])
    await assert.rejects(report(options),/起止帧/);
  await assert.rejects(report({pairs:[{...pair,target:2}]}),/索引/);
  await assert.rejects(report({combined:[{source:0,target:2}]}),/索引/);
  await assert.rejects(report({excluded:[-1]}),/索引/);
  await assert.rejects(report({ambiguous:[-1]}),/索引/);
  await assert.rejects(report({scale:NaN}),/比例/);
  await assert.rejects(report({ikLimits:'disabled'}),/IK 限位模式/);
});

const contact={side:'left',start:7,end:20,ankle:1,
  before:{peakDrift:.2,travel:.4,toeDrift:null,peakFrame:8},
  after:{peakDrift:.1,travel:.3,toeDrift:0,peakFrame:14}};

test('diagnostics only export whitelisted metrics and target bone indices',async()=>{
  const source=model(),target=model(),motion=parseMotion(vmd);
  target.bones.push({...target.bones[0],name:'Twist'});
  const twist={start:1,end:0,helpers:[2]};
  const extra={path:'private-only',peakStep:3,comment:'</script>'};
  const html=await retargetReport(source,target,motion,motion,{pairs:[pair],start:7,end:20,
    diagnostics:{...extra,limitedLinks:3,twists:[{...twist,...extra}],
      contacts:[{...contact,...extra,before:{...contact.before,...extra},after:{...contact.after,...extra}}]}});
  assert(!html.includes('private-only'));
  const r=payload(html);
  assert.deepEqual(r.diagnostics,{limitedLinks:3,contacts:[contact],twists:[twist]});
  assert.deepEqual(r.frameNumbers,Array.from({length:14},(_,i)=>7+i));
});

test('downsampling keeps absolute peaks for both poses even with a full regular grid',async()=>{
  const r=payload(await retargetReport(model(),model(),action('Form',1),action('Form',2),
    {pairs:[pair],start:7,end:1205,diagnostics:{contacts:[contact,{...contact,side:'right'}]}}));
  assert.equal(r.frameNumbers.length,600);
  assert.equal(r.frameNumbers[0],7);assert.equal(r.frameNumbers.at(-1),1205);
  assert(r.frameNumbers.every((f,i,a)=>!i||f>a[i-1]));
  for(const frame of [8,14]){
    const i=r.frameNumbers.indexOf(frame);
    assert(i>=0);
    assert.equal(r.source.frames[i][0],frame);
    assert.equal(r.target.frames[i][0],2*frame);
  }
});

test('the maximum diagnostic lists preserve endpoints and the largest peaks under budget',async()=>{
  const motion=parseMotion(vmd),source=model(),target=model();
  const helpers=Array.from({length:16},(_,i)=>i+2);
  for(const id of helpers)target.bones.push({...target.bones[0],name:'Twist'+id});
  for(let i=0;i<1000;i++)target.bones.push({...target.bones[0],name:'Extra'+i});
  const twists=Array(256).fill({start:0,end:1,helpers});
  const contacts=Array.from({length:512},(_,i)=>({...contact,start:3*i,end:3*i+2,
    before:{...contact.before,peakFrame:3*i+1,peakDrift:i+1,travel:i+1},
    after:{...contact.after,peakFrame:3*i+2}}));
  const r=payload(await retargetReport(source,target,motion,motion,
    {pairs:[pair],start:0,end:2000,diagnostics:{contacts,twists}}));
  assert.deepEqual(r.diagnostics,{contacts,twists,limitedLinks:0});
  const frames=r.frameNumbers;
  assert.equal(frames.length,Math.floor(600000/(source.bones.length+target.bones.length)));
  assert.equal(frames[0],0);assert.equal(frames.at(-1),2000);
  assert(frames.every((f,i)=>!i||f>frames[i-1]));
  assert(contacts.every(c=>frames.includes(c.before.peakFrame)));
});

test('invalid metrics, contact ranges, indices and overlong lists fail before replay',async()=>{
  const source=model(),target=model(),motion=parseMotion(vmd);
  source.bones.push({...source.bones[0],name:'OnlySource'});
  const report=diagnostics=>retargetReport(source,target,motion,motion,{pairs:[pair],start:7,end:20,diagnostics});
  const twist={start:0,end:1,helpers:[1]};
  for(const data of [null,[],{contacts:{}},{twists:'private-only'},{contacts:Array(1)},
    {contacts:Array(513).fill(contact)},{twists:Array(257).fill(twist)},
    {twists:[{...twist,helpers:Array(17).fill(1)}]}])await assert.rejects(report(data),/诊断|接触/);
  for(const limitedLinks of [-1,1.1,Infinity,NaN,'2',2**53])
    await assert.rejects(report({limitedLinks}),/限位数量/);
  for(const patch of [{side:'Left'},{start:6},{end:21},{start:10,end:9},{start:7.5},{end:NaN}])
    await assert.rejects(report({contacts:[{...contact,...patch}]}),/接触区间/);
  for(const field of ['before','after'])for(const patch of [
    {peakDrift:Infinity},{peakDrift:-1},{travel:NaN},{travel:'1'},{travel:-.001},
    {toeDrift:-1},{toeDrift:undefined},{toeDrift:Infinity},{peakFrame:6},{peakFrame:21},{peakFrame:8.5}
  ])await assert.rejects(report({contacts:[{...contact,[field]:{...contact[field],...patch}}]}),/接触指标/);
  for(const id of [-1,2,NaN,0.5,'0']){
    await assert.rejects(report({contacts:[{...contact,ankle:id}]}),/索引/);
    for(const patch of [{start:id},{end:id},{helpers:[id]}])
      await assert.rejects(report({twists:[{...twist,...patch}]}),/索引/);
  }
});

test('contact traces, twist shares and projected joint peaks are bounded and validated',async()=>{
  const source=model(),target=model(),motion=parseMotion(vmd);
  const report=diagnostics=>retargetReport(source,target,motion,motion,{pairs:[pair],start:7,end:20,diagnostics});
  const row={bone:1,frames:3,peakDegrees:24.5,peakFrame:9};
  const trace=Array.from({length:14},(_,i)=>[i*.02,i*.01,-1,0,2]);
  const twist={start:0,end:1,helpers:[1],weights:[.25]};
  const data=payload(await report({contacts:[{...contact,trace}],twists:[twist],projected:[{...row,path:'private'}]}));
  assert.deepEqual(data.diagnostics.projected,[row]);
  assert.deepEqual(data.diagnostics.contacts[0].trace,trace);
  assert.deepEqual(data.diagnostics.twists[0].weights,[.25]);
  const flags=Array.from({length:14},(_,i)=>i<3||i>=7);
  const driven=payload(await report({contacts:[{...contact,trace,ikEnabled:flags}]}));
  assert.deepEqual(driven.diagnostics.contacts[0].ikEnabled,flags);
  for(const ikEnabled of [[true],flags.with(0,1),flags.with(1,undefined),Array(14),null])
    await assert.rejects(report({contacts:[{...contact,trace,ikEnabled}]}),/开关/);
  await assert.rejects(report({contacts:[{...contact,ikEnabled:flags}]}),/开关/);
  for(const invalid of [[],trace.slice(1),Array(14),Array(14).fill([0,0,0,0,NaN]),
      Array(14).fill([-1,0,0,0,0]),Array(14).fill([0,0,0,0,0,'private'])])
    await assert.rejects(report({contacts:[{...contact,trace:invalid}]}),/曲线/);
  for(const patch of [{bone:2},{frames:0},{frames:15},{peakFrame:21},{peakDegrees:181},{peakDegrees:NaN}])
    await assert.rejects(report({projected:[{...row,...patch}]}),/限位|索引/);
  for(const weights of [[-1],[Infinity],[],[.25,.75],[1.1]])
    await assert.rejects(report({twists:[{...twist,weights}]}),/比例/);
});

test('turn traces preserve signed peaks during downsampling and reject invalid angle arrays',async()=>{
  const source=model(),target=model(),motion=parseMotion(vmd);
  const twist={start:0,end:1,helpers:[1],weights:[.6],peakDegrees:5,peakFrame:9};
  const report=angles=>retargetReport(source,target,motion,motion,{pairs:[pair],start:7,end:1806,
    diagnostics:{twists:[{...twist,angles}]}});
  const angles=Array(1800).fill(0);
  angles[112]=angles[113]=-245;angles[1777]=240;
  const data=payload(await report(angles));
  assert.ok(data.frameNumbers.includes(119));
  assert.equal(data.diagnostics.twists[0].peakDegrees,-245);
  assert.equal(data.diagnostics.twists[0].peakFrame,119);
  assert.deepEqual(data.diagnostics.twists[0].angles,angles);
  for(const invalid of [angles.slice(1),Array(1800),null,'bad',...['25',Infinity,NaN,1e8].map(a=>angles.with(2,a))])
    await assert.rejects(report(invalid),/扭转/);
});
