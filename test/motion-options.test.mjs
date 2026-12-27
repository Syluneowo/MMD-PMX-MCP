import test from 'node:test';
import assert from 'node:assert/strict';
import {z} from 'zod';
import {motionOptions,normalizeMotionOptions as normalize} from '../motion-options.mjs';

const chain={start:0,end:32767,helpers:[{bone:1,weight:.6},{bone:2,weight:.4}]};
const limit={model:'source',controller:32767,link:0,min:[170,-360,0],max:[-170,360,0]};
const left=(start,end)=>({side:'left',start,end});
const manual=(...footContacts)=>({footLock:'manual',footContacts});
function reject(input,path){
  assert.throws(()=>normalize(input),e=>e instanceof z.ZodError&&e.issues.some(issue=>issue.path.join('.')===path),path);
}

test('normalization supplies independent defaults and only returns motion fields',()=>{
  const defaults={
    twistMode:'auto',twistStrength:1,twistChains:[],ikLimits:'auto',ikOverrides:[],
    footLock:'auto',footContacts:[],footBlend:3,footStrength:1,footSpeed:.015,footHeight:.04,footMinFrames:3
  };
  const parsed=normalize({start:0,end:80,apply:true,reportPath:'report.html',unknown:true});
  assert.deepEqual(parsed,defaults);
  parsed.twistChains.push(chain);
  assert.deepEqual(normalize(),defaults);
  const disabled={twistMode:'off',ikLimits:'off',footLock:'off'};
  assert.deepEqual(normalize(disabled),{...defaults,...disabled});
  for(const key of ['twistMode','ikLimits','footLock'])reject({[key]:'invalid'},key);
});

test('the MCP input schema documents optional fields and enforces strict rule objects',()=>{
  const schema=z.strictObject({motionPath:z.string(),...motionOptions});
  const json=z.toJSONSchema(schema,{target:'draft-7',io:'input'});
  assert.deepEqual(json.required,['motionPath']);
  const {twistChains,ikOverrides,footContacts}=json.properties;
  for(const rule of [twistChains.items,twistChains.items.properties.helpers.items,ikOverrides.items,footContacts.items]){
    assert.equal(rule.additionalProperties,false);
    for(const field of Object.values(rule.properties))assert.match(field.description,/\p{Script=Han}/u);
  }
  for(const key of Object.keys(motionOptions))assert.match(json.properties[key].description,/\p{Script=Han}/u);
  assert.equal(ikOverrides.items.properties.space.default,'model');
  for(const input of [{twistChains:[{...chain,extra:true}]},
    {twistChains:[{...chain,helpers:[{bone:3,weight:1,extra:true}]}]},
    {ikOverrides:[{...limit,extra:true}]},manual({...left(0,0),extra:true})]){
    assert.throws(()=>schema.parse({motionPath:'input.vmd',...input}),/extra/);
    assert.throws(()=>normalize(input),/extra/);
  }
});

test('bounded numeric controls accept inclusive endpoints and reject coercion or nonfinite values',()=>{
  for(const [key,min,max] of [['twistStrength',0,1],['footStrength',0,1],['footBlend',0,30],
    ['footSpeed',0,.25],['footHeight',0,.5],['footMinFrames',2,1800],['maxRootShift',0,1000]]){
    for(const value of [min,max])assert.equal(normalize({[key]:value})[key],value);
    for(const value of [min-.001,max+.001,NaN,Infinity,String(max),null])reject({[key]:value},key);
  }
  for(const key of ['footBlend','footMinFrames'])reject({[key]:2.5},key);
});

test('twist helpers are unique across chains with a positive per-bone share and a per-chain budget',()=>{
  const rule=helpers=>({twistChains:[{...chain,helpers}]});
  assert.deepEqual(normalize({twistChains:[chain]}).twistChains,[chain]);
  reject({twistMode:'off',twistChains:[chain]},'twistChains');
  reject(rule([]),'twistChains.0.helpers');
  reject(rule([{bone:1,weight:.7},{bone:2,weight:.31}]),'twistChains.0.helpers');
  reject(rule([{bone:1,weight:.2},{bone:1,weight:.1}]),'twistChains.0.helpers.1.bone');
  reject({twistChains:[chain,{start:4,end:5,helpers:[{bone:2,weight:1}]}]},'twistChains.1.helpers.0.bone');
  for(const weight of [0,-.1,1.01])reject(rule([{bone:1,weight}]),'twistChains.0.helpers.0.weight');
  for(const bone of [-1,.5,32768]){
    reject(rule([{bone,weight:1}]),'twistChains.0.helpers.0.bone');
    for(const key of ['start','end'])reject({twistChains:[{...chain,[key]:bone}]},'twistChains.0.'+key);
  }
});

test('IK angles can cross 180 degrees and each model, controller and link selects one limit',()=>{
  const target={...limit,model:'target',space:'local'};
  const next={...limit,controller:2};
  const other={...limit,link:3};
  const rules=[limit,target,next,other];
  assert.deepEqual(normalize({ikOverrides:rules}).ikOverrides,rules.map(r=>({space:'model',...r})));
  assert.equal(normalize({ikLimits:'legacy'}).ikLimits,'legacy');
  for(const ikLimits of ['legacy','off'])reject({ikLimits,ikOverrides:[limit]},'ikOverrides');
  reject({ikOverrides:[limit,{...limit,space:'local'}]},'ikOverrides.1.link');
  for(const [key,value] of [['model','both'],['space','world'],['controller',-1],['link',32768],['min',[0,0]],['max',[0,0,0,0]]])
    reject({ikOverrides:[{...limit,[key]:value}]},'ikOverrides.0.'+key);
  for(const key of ['min','max'])for(const value of [-360.1,360.1,NaN])
    reject({ikOverrides:[{...limit,[key]:[0,0,value]}]},'ikOverrides.0.'+key+'.2');
});

test('manual contacts include both endpoints and keep unsorted input order, independent for each side',()=>{
  const right={side:'right',start:0,end:999999};
  const request=manual(left(4,5),right,left(0,3),left(999999,999999));
  const copy=structuredClone(request);
  assert.deepEqual(normalize(request).footContacts,copy.footContacts);
  assert.deepEqual(request,copy);
  reject(manual(left(3,4),right,left(0,3)),'footContacts.0.start');
  reject(manual(left(2,5),left(3,4)),'footContacts.1.start');
  reject(manual(right,right),'footContacts.1.start');
  reject(manual(left(1,0)),'footContacts.0.end');
  reject(manual(left(-1,0)),'footContacts.0.start');
  reject(manual(left(0,1000000)),'footContacts.0.end');
  reject(manual(left(.5,1)),'footContacts.0.start');
  reject(manual({...right,side:'both'}),'footContacts.0.side');
  reject(manual(),'footContacts');
  reject({footLock:'manual'},'footContacts');
  for(const footLock of ['off','auto'])reject({footLock,footContacts:[right]},'footContacts');
});

test('rule lists accept their maximum sizes and refuse one extra entry',()=>{
  const helpers=Array.from({length:17},(_,i)=>({bone:i+1,weight:.05}));
  const twistChains=Array.from({length:65},(_,i)=>({start:20*i,end:20*i+18,
    helpers:helpers.slice(0,16).map(h=>({...h,bone:h.bone+20*i}))}));
  const ikOverrides=Array.from({length:257},(_,link)=>({...limit,link}));
  const footContacts=Array.from({length:513},(_,i)=>left(i,i));
  const opts=normalize({twistChains:twistChains.slice(0,64),ikOverrides:ikOverrides.slice(0,256),
    footLock:'manual',footContacts:footContacts.slice(0,512)});
  assert.deepEqual([opts.twistChains.length,opts.twistChains[0].helpers.length,opts.ikOverrides.length,opts.footContacts.length],
    [64,16,256,512]);
  reject({twistChains:[{...chain,helpers}]},'twistChains.0.helpers');
  reject({twistChains},'twistChains');
  reject({ikOverrides},'ikOverrides');
  reject(manual(...footContacts),'footContacts');
});
