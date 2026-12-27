import {z} from 'zod';
import {frame} from './vmd.mjs';

const bone=z.int().min(0).max(32767);
const strength=z.number().min(0).max(1);
const degrees=z.array(z.number().min(-360).max(360)).length(3);
const helper=z.strictObject({
  bone:bone.describe('目标 PMX 的扭转辅助骨索引。'),
  weight:z.number().positive().max(1).describe('该骨分担的扭转比例，须大于 0，每条链合计不超过 1。')
});
const chain=z.strictObject({
  start:bone.describe('目标 PMX 的扭转链起点骨索引。'),
  end:bone.describe('目标 PMX 的扭转链终点骨索引。'),
  helpers:z.array(helper).min(1).max(16).describe('分担扭转的辅助骨。同一辅助骨只能指定一次。')
});
const override=z.strictObject({
  model:z.enum(['source','target']).describe('限位适用的源模型或目标模型。'),
  controller:bone.describe('该模型的 IK 控制骨索引。'),
  link:bone.describe('该控制骨的 IK 链中受限的骨骼索引。'),
  min:degrees.describe('XYZ 各轴的角度下限，单位为度。'),
  max:degrees.describe('XYZ 各轴的角度上限，单位为度。下限高于上限时跨越 ±180°。'),
  space:z.enum(['model','local']).default('model').describe('model 使用模型坐标轴，local 使用该骨的 PMX 局部轴。')
});
const contact=z.strictObject({
  side:z.enum(['left','right']).describe('接触地面的左脚或右脚。'),
  start:frame.describe('接触开始的绝对帧号，包含此帧。'),
  end:frame.describe('接触结束的绝对帧号，包含此帧。')
}).refine(c=>c.start<=c.end,{path:['end'],message:'接触结束帧不能早于开始帧。'});

function checkChains(chains,ctx){
  const used=new Set();
  for(const [i,{helpers}] of chains.entries()){
    let total=0;
    for(const [j,{bone,weight}] of helpers.entries()){
      if(used.has(bone))ctx.addIssue({code:'custom',path:[i,'helpers',j,'bone'],message:'扭转辅助骨索引不能重复。'});
      used.add(bone);
      total+=weight;
    }
    // Decimal weights summing to one can round up during addition.
    if(total>1+Number.EPSILON*helpers.length)
      ctx.addIssue({code:'custom',path:[i,'helpers'],message:'同一扭转链的辅助骨权重总和不能超过 1。'});
  }
}

function checkOverrides(rules,ctx){
  const seen=new Set();
  for(const [i,{model,controller,link}] of rules.entries()){
    const key=[model,controller,link].join('/');
    if(seen.has(key))ctx.addIssue({code:'custom',path:[i,'link'],message:'同一模型、IK 控制骨和链骨的限位不能重复。'});
    seen.add(key);
  }
}

function checkContacts(contacts,ctx){
  // Preserve rule order for the preview and report the original input index.
  const last={left:-1,right:-1};
  for(const [i,{side,start,end}] of [...contacts.entries()].sort((a,b)=>a[1].start-b[1].start)){
    if(start<=last[side])ctx.addIssue({code:'custom',path:[i,'start'],message:'同侧足部接触区间不能重叠，首尾帧均计入。'});
    last[side]=Math.max(last[side],end);
  }
}

export const motionOptions={
  twistMode:z.enum(['auto','off']).default('auto').describe('auto 为目标骨架分配扭转，off 关闭扭转分配。'),
  twistStrength:strength.default(1).describe('辅助骨分担扭转的整体强度，0 到 1。'),
  twistChains:z.array(chain).max(64).superRefine(checkChains).default([])
    .describe('手动指定目标模型的扭转链，仅在 twistMode 为 auto 时可用。'),
  ikLimits:z.enum(['auto','legacy','off']).default('auto').describe('IK 角度限位策略。auto 自动处理，legacy 沿用旧算法，off 关闭限位。'),
  ikOverrides:z.array(override).max(256).superRefine(checkOverrides).default([])
    .describe('按模型、控制骨和链骨覆盖角度限位，仅在 ikLimits 为 auto 时可用。'),
  footLock:z.enum(['auto','manual','off']).default('auto').describe('auto 自动检测足部接触，manual 使用指定区间，off 关闭锁脚。'),
  footContacts:z.array(contact).max(512).superRefine(checkContacts).default([])
    .describe('仅 footLock 为 manual 时填写，至少一个区间。同侧不能重叠，左右脚可同时接触。'),
  footBlend:z.int().min(0).max(30).default(3).describe('接触区间前后各自的锁脚过渡帧数，0 表示立即切换。'),
  footStrength:strength.default(1).describe('锁脚校正强度，0 到 1。'),
  footSpeed:z.number().min(0).max(.25).default(.015).describe('自动检测接触时，每帧足部移动距离上限占腿长的比例。'),
  footHeight:z.number().min(0).max(.5).default(.04).describe('自动检测接触时，脚踝相对着地高度的允许偏差占腿长的比例。'),
  footMinFrames:z.int().min(2).max(1800).default(3).describe('自动判定足部接触所需的最少连续帧数。'),
  maxRootShift:z.number().min(0).max(1000).optional().describe('锁脚时允许的最大根骨位移修正量，使用目标模型单位。')
};

// Callers pass the entire retarget request. Keep only this group of fields.
const schema=z.object(motionOptions).superRefine((a,ctx)=>{
  if(a.twistMode==='off'&&a.twistChains.length)
    ctx.addIssue({code:'custom',path:['twistChains'],message:'twistMode 为 off 时不能指定 twistChains。'});
  if(a.ikLimits!=='auto'&&a.ikOverrides.length)
    ctx.addIssue({code:'custom',path:['ikOverrides'],message:'ikOverrides 需要 ikLimits 为 auto。'});
  if(a.footLock==='manual'&&!a.footContacts.length)
    ctx.addIssue({code:'custom',path:['footContacts'],message:'footLock 为 manual 时需要至少一个 footContacts 接触区间。'});
  if(a.footLock!=='manual'&&a.footContacts.length)
    ctx.addIssue({code:'custom',path:['footContacts'],message:'footContacts 需要 footLock 为 manual。'});
});

export function normalizeMotionOptions(options={}){
  return schema.parse(options);
}
