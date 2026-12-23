import {z} from 'zod';
import {join,dirname,parse} from 'node:path';
import {stat} from 'node:fs/promises';
import {applyAssignments} from './assignments.mjs';
import {randomUUID} from 'node:crypto';
import {choose} from './ipc.mjs';
import {rayProfile} from './effects.mjs';
import {exists} from './jobs.mjs';

const materials={
  default:'material_2.0.fx',skin:'Skin/material_skin.fx',hair:'Hair/material_hair.fx',
  metal:'Metallic/Flat ingot rough/material_rough_metal.fx',glass:'Transparent/material_glass.fx',
  cloth:'Cloth/material_cloth.fx',light:'Emissive/Fixed Color x1/material_albedo_x1.fx',
  amber:'Emissive/Fixed Color x2/material_orange_x2.fx',blue:'Emissive/Fixed Color x2/material_blue_x2.fx',
  white:'Emissive/Fixed Color x1/material_white_x1.fx',morphLight:'Emissive/material_lighting.fx'
};
const preset=z.enum(Object.keys(materials));
export function classify(m){
  const name=(m.name+' '+m.nameEn).normalize('NFKC').toLowerCase();
  if(/hair|髪|发丝|头发|頭髮|刘海|辫子|まゆ|前髪|ツインテール/.test(name))return 'hair';
  if(/emiss|luminous|glow|light|発光|发光|灯光|ライト/.test(name))return 'light';
  if(/glass|visor|lens|透明|玻璃|ガラス|镜片|レンズ/.test(name))return 'glass';
  if(/metal|armor|steel|chrome|金属|铠甲|金屬|金具|メタル/.test(name))return 'metal';
  if(/skin|face|肌|皮肤|顔|脸|臉/.test(name))return 'skin';
  if(/cloth|shirt|skirt|dress|ribbon|衣|服|裙|丝带|リボン|布/.test(name))return 'cloth';
  return 'default';
}
export function assignments(rows,overrides){
  const choices=new Map();
  for(const {index,preset} of overrides){
    if(index<0||index>=rows.length||choices.has(index))throw new Error('重复或越界的材质索引 '+index);
    choices.set(index,preset);
  }
  return rows.map((m,index)=>{
    if(m.index!==index)throw new Error('材质索引不连续。');
    return {index,name:m.name,preset:choices.get(index)??classify(m),override:choices.has(index)};
  });
}
const skyFile=join('Skybox','Sky Hemisphere','Sky with box.pmx');
async function scene(invoke,spec,controller){
  const {pid,instance}=await invoke('mmd_open',{newInstance:true});
  try{
    const cfg=await invoke('mme_control',{pid,enabled:true,antialias:false,axis:false,groundShadow:false});
    const load=await invoke('mme_load',{pid,profile:spec.profile});
    if(load.result!=='accessory_added')throw new Error('Ray 附件未确认。');
    let slot=0;
    for(const path of [spec.sky,controller,spec.path].filter(Boolean)){
      const r=await invoke('mmd_load',{pid,path,confirmModel:true,expectedSlot:slot});
      if(r.result!=='model_added'||r.state.instance!==instance||r.state.slots.length!==slot+2||!r.state.enabled || r.state.dialogs.length)
        throw new Error('MMD 未确认模型载入。'+path);
      slot++;
    }
    const assignments=await applyAssignments(pid,instance,cfg.codePage,spec);
    const state=await invoke('mmd_state',{pid});
    return {pid,slot,slots:state.slots,assignments};
  }catch(e){throw new Error('新建场景 PID '+pid+'，已保留副本 '+spec.path+'。'+e.message);}
}
export function registerRay({tool,pid,revision,dest,activePmx,validatePath,invoke}){
  tool('pmx_ray_materials','读取 PMXEditor 模型并按材质名自动匹配 Ray 预设。先用 mme_prepare 创建 ray 副本。默认预演，apply=true 会生成同目录兼容副本并打开独立 MMD 场景，配置光照、材质并读回验证。不会替换原工程。',
    {pid,revision,profile:z.uuid(),path:dest.optional(),apply:z.boolean().default(false),environment:z.boolean().default(true),controller:z.boolean().default(false),
      overrides:z.array(z.strictObject({index:z.int().min(0),preset})).max(4096).default([])},async a=>{
      const id=await choose('pmx',a.pid);
      const {dir}=await rayProfile(a.profile);
      const source=await activePmx({pid:id},'summary');
      if(source.revision!==a.revision||source.pmxVersion!==2 || !source.path)
        throw new Error('要求最新 revision 和有路径的 PMX 2.0。');
      const target=a.path||join(dirname(source.path),parse(source.path).name+'.ray-'+randomUUID().slice(0,8)+'.pmx');
      const path=await validatePath(target,['.pmx'],true),emd=await validatePath(path.slice(0,-4)+'.emd',['.emd'],true);
      if(dirname(path).toLowerCase()!==dirname(source.path).toLowerCase())throw new Error('请与原模型保存在相同目录以便引用贴图。');
      for(const file of [path,emd,path.slice(0,-4)+'.fx'])if(await exists(file))throw new Error('已存在同名文件 '+file);
      const rows=[];
      if(source.counts.materials>4096)throw new Error('超过材质数上限。');
      for(let i=0;i<source.counts.materials;i+=100){
        const page=await activePmx({pid:id,section:'materials',offset:i,limit:100},'list');
        if(page.revision!==a.revision)throw new Error('材质已变化。');
        rows.push(...page.items);
      }
      const plan=assignments(rows,a.overrides);
      const spec={profile:a.profile,path,ray:join(dir,'ray.x'),main:join(dir,'Main','main.fx'),
        base:join(dir,'Materials',materials.default),materials:plan.map(m=>join(dir,'Materials',materials[m.preset])),
        sky:a.environment?join(dir,skyFile):undefined,lighting:a.environment?join(dir,'Skybox','Sky Hemisphere','Sky with lighting.fx'):undefined};
      const controller=a.controller?join(dir,'ray_controller.pmx'):undefined;
      for(const file of new Set([spec.ray,spec.main,spec.base,...spec.materials,spec.sky,spec.lighting,controller].filter(Boolean)))
        if(!(await stat(file)).isFile())throw new Error('缺少 Ray 组件 '+file);
      const result={applied:a.apply,profile:a.profile,path,plan,environment:a.environment,controller:a.controller};
      if(!a.apply)return result;
      await activePmx({pid:id,revision:a.revision,path,mmdCompatible:true},'export');
      return {...result,scene:await scene(invoke,spec,controller)};
    });
}
