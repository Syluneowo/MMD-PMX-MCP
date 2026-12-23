import {z} from 'zod';

const i=z.int().min(0), ids=z.array(i).min(1).max(4000);
const xyz=z.array(z.number().min(-100000).max(100000)).length(3);
const unit=z.number().min(0).max(1);
const influence=z.array(z.strictObject({bone:i,weight:z.number().positive().max(1e6)})).min(1).max(4);
const target={
 scope:z.enum(['indices','range','materials','selected','all']).optional(),
 indices:ids.optional(),start:i.optional(),count:i.positive().optional(),materials:ids.optional(),
 convertSpecial:z.boolean().default(false).describe('允许将目标 SDEF 和 QDEF 顶点转为 BDEF')
};
const body=z.strictObject({
 mass:z.number().min(0.00001).max(100000).optional(),linearDamping:unit.optional(),angularDamping:unit.optional(),
 restitution:unit.optional(),friction:unit.optional(),mode:z.enum(['static','dynamic','follow']).optional(),
 group:i.max(15).optional(),ignoreGroups:z.array(i.max(15)).max(16).optional()
});
const joint=z.strictObject({minDegrees:xyz.optional(),maxDegrees:xyz.optional(),minMove:xyz.optional(),maxMove:xyz.optional(),
 rotationSpring:xyz.optional(),positionSpring:xyz.optional()});
function validateScope(a) {
 const keys={all:[],selected:[],indices:['indices'],materials:['materials'],range:['start','count']};
 const allowed=keys[a.scope];
 if(!allowed || Object.values(keys).flat().some(k=>allowed.includes(k)!==(a[k]!==undefined)))
    throw new Error('请显式指定一个顶点范围和对应参数。');
}
export function registerRig({tool,pid,revision,activePmx}){
 const args={pid,revision,apply:z.boolean().default(false).describe('默认只预演，确认范围后用 true 改动内存，可撤销')};
 function run(a,op){
    if(Buffer.byteLength(JSON.stringify(a))>64000)throw new Error('单次请求过长，请分批操作并在每次提交后使用新 revision。');
    return activePmx(a,op);
 }
 tool('pmx_weights','按指定范围批量绑定一组权重，或用 rows 逐顶点指定。每顶点 1–4 个骨骼，自动归一化。默认预演。材质边界共享顶点也会受影响。',
   {...args,...target,influences:influence.optional(),rows:z.array(z.strictObject({index:i,influences:influence})).min(1).max(500).optional()},a=>{
     if(a.rows){
       if(['scope','indices','materials','start','count','influences'].some(k=>a[k]!==undefined))throw new Error('rows 不能和范围模式混用。');
     }else{validateScope(a);if(!a.influences)throw new Error('缺少 influences');}
     return run(a,'weights');
   });
 tool('pmx_auto_bind','按静止姿态到骨段距离平滑自动蒙皮。existing 使用显式骨骼索引，chain 在 from 和 to 间生成骨链，未指定端点时用选区包围盒垂直方向。建议分材质或选区预演。',
   {...args,...target,mode:z.enum(['existing','chain']),bones:ids.optional(),parent:i.optional(),prefix:z.string().min(1).max(30).optional(),
    segments:i.min(1).max(128).optional(),from:xyz.optional(),to:xyz.optional(),softness:z.number().min(0.0001).max(1e3).default(0.15),
    power:z.number().min(1).max(8).default(3),maxInfluences:i.min(1).max(4).default(2)},a=>{
     validateScope(a);
     if(a.mode==='existing' && (!a.bones||['prefix','segments','parent','from','to'].some(k=>a[k]!==undefined)))throw new Error('existing 模式只指定已存在的 bones。');
     if(a.mode==='chain' && (a.bones || Boolean(a.from)!==Boolean(a.to)))throw new Error('chain 使用成对的 from 和 to 或自动确定端点。');
     return run(a,'bind');
   });
 tool('pmx_rebuild_physics','按骨骼重建球体或胶囊刚体与父子弹簧关节。复用现有对象，根固定，子级动态，不移除无关连接。存在一骨多刚体或重复关节时拒绝。',
   {...args,bones:ids,radius:z.number().min(0.001).max(1000).default(0.15),bendDegrees:z.number().min(0).max(180).default(20),
    group:i.max(15).default(1),body:body.omit({group:true,mode:true}).optional(),joint:joint.optional()},a=>run(a,'rigid'));
 tool('pmx_batch_physics','批量调整刚体质量、阻尼、摩擦、弹性、碰撞等或关节上下限及弹簧强度，角度用度。bodies 搭配 body，joints 搭配 joint。',
   {...args,bodies:ids.optional(),body:body.optional(),joints:ids.optional(),joint:joint.optional()},a=>{
      if(!a.bodies&&!a.joints || Boolean(a.bodies)!==Boolean(a.body)||Boolean(a.joints)!==Boolean(a.joint)
        || a.body&&!Object.keys(a.body).length || a.joint&&!Object.keys(a.joint).length)throw new Error('请给出非空目标和对应修改参数。');
      return run(a,'physics');
   });
}
