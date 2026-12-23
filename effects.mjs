import {z} from 'zod';
import {fileURLToPath} from 'node:url';
import {join,dirname,extname,relative,basename} from 'node:path';
import {readFile,writeFile,mkdir,cp,lstat,realpath,rename} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {choose,desktop} from './ipc.mjs';

const root=fileURLToPath(new URL('./local/effects/',import.meta.url));
const presets={
  ray:{source:'ray-mmd-1.5.2',asset:'ray.x',config:'ray.conf',fields:{
    SUN_LIGHT_ENABLE:[0,2],SUN_SHADOW_QUALITY:[0,5],IBL_QUALITY:[1,2],FOG_ENABLE:[0,1],MULTI_LIGHT_ENABLE:[0,1],
    OUTLINE_QUALITY:[0,3],TOON_ENABLE:[0,2],SSDO_QUALITY:[0,6],SSR_QUALITY:[0,3],SSSS_QUALITY:[0,1],
    BOKEH_QUALITY:[0,1],HDR_EYE_ADAPTATION:[0,2],HDR_BLOOM_MODE:[0,4],HDR_FLARE_MODE:[0,3],
    HDR_STAR_MODE:[0,4],HDR_TONEMAP_OPERATOR:[0,6],AA_QUALITY:[0,5],POST_DISPERSION_MODE:[0,2]}},
  diffusion:{source:'mme/Diffusion7',asset:'Diffusion.x',config:'Diffusion.fx',fields:{Extent:[0,0.01],Strength:[0,1],MIX_TYPE:[0,1]}},
  luminous:{source:'mme/AutoLuminous4',asset:'AutoLuminous.x',config:'AutoLuminous.fx',fields:{AL_Extent:[0,0.2],GlarePower:[0,3],OverExposureRatio:[0,3]}}
};
const effect=z.enum(Object.keys(presets));
const profile=z.uuid();
const parameterNames=Object.keys(presets).flatMap(k=>Object.keys(presets[k].fields));
const values=z.strictObject(Object.fromEntries(parameterNames.map(k=>[k,z.number().optional()])));
const hash=b=>createHash('sha256').update(b).digest('hex');
const yes=z.boolean().optional();
export function configure(name,buffer,patch){
  const {fields}=presets[effect.parse(name)];
  const before={},after={};
  let src=buffer.toString('latin1'); // Preserve localized comments byte for byte.
  for(const key of Object.keys(patch))if(!Object.hasOwn(fields,key))throw new Error('不适用的参数 '+key);
  for(const [key,[min,max]] of Object.entries(fields)){
    const integer=name==='ray'||key==='MIX_TYPE';
    const prefix=integer?'^[ \\t]*#define[ \\t]+'+key+'[ \\t]+':'\\bfloat\\s+'+key+'\\s*<[^>]*>\\s*=\\s*'+(name==='diffusion'?'float\\(\\s*':'');
    const re=new RegExp('('+prefix+')([0-9]+(?:\\.[0-9]+)?)','gm');
    const hits=[...src.matchAll(re)];
    if(hits.length!==1)throw new Error('未识别配置格式 '+key);
    const current=Number(hits[0][2]);
    before[key]=current;
    const v=patch[key]??current;
    if(!Number.isFinite(v)||v<min||v>max||(integer&&!Number.isInteger(v)))throw new Error(key+' 的有效范围为 '+min+' 到 '+max);
    after[key]=v;
    if(v!==current)src=src.replace(re,(_match,label)=>label+(integer?String(v):v.toFixed(8)));
  }
  return {before,after,limits:fields,data:Buffer.from(src,'latin1')};
}
async function loadProfile(id){
  const dir=join(root,profile.parse(id));
  if((await realpath(dir)).toLowerCase()!==dir.toLowerCase())throw new Error('拒绝重定向的特效目录。');
  const name=effect.parse(JSON.parse(await readFile(join(dir,'profile.json'),'utf8')).effect);
  const spec=presets[name],asset=join(dir,spec.asset),config=join(dir,spec.config);
  for(const f of [asset,config]){
    const st=await lstat(f);
    if(!st.isFile()||st.nlink!==1||st.isSymbolicLink())throw new Error('特效文件无效。');
  }
  return {profile:id,dir,effect:name,asset,config};
}
export async function rayProfile(id){
  const item=await loadProfile(id);
  if(item.effect!=='ray')throw new Error('请传入 ray 类型的特效副本编号。');
  return item;
}
async function prepare({effect:name,values}){
  const settings=JSON.parse(await readFile(new URL('./settings.json',import.meta.url),'utf8'));
  const spec=presets[name],source=join(dirname(settings.mmd),spec.source);
  const patch=configure(name,await readFile(join(source,spec.config)),values);
  const id=randomUUID(),dir=join(root,id);
  await mkdir(root,{recursive:true});
  // cp creates the destination exclusively.
  await cp(source,dir,{recursive:true,force:false,errorOnExist:true,filter:async file=>{
    const st=await lstat(file);
    if(st.isSymbolicLink())throw new Error('特效目录包含软链接。');
    const rel=relative(source,file);
    if(st.isDirectory())return !rel || name==='ray' && !/^tools([\\/]|$)/i.test(rel);
    if(rel===spec.config)return false;
    return ['.conf','.fx','.fxsub','.png','.dds','.tga','.bmp','.hdr','.jpg','.txt','.md'].includes(extname(file).toLowerCase())
      || rel===spec.asset || (name==='ray' && (rel==='ray_controller.pmx'||rel===join('Skybox','Sky Hemisphere','Sky with box.pmx')));
  }});
  await writeFile(join(dir,spec.config),patch.data,{flag:'wx'});
  await writeFile(join(dir,'profile.json'),JSON.stringify({effect:name}),{flag:'wx'});
  const item=await loadProfile(id);
  return {...item,values:patch.after,limits:patch.limits,revision:hash(patch.data)};
}
async function parameters(a){
  const item=await loadProfile(a.profile);
  const current=await readFile(item.config),revision=hash(current);
  const {before,after,limits,data}=configure(item.effect,current,a.values);
  const plan={...item,before,after,limits,revision,applied:false};
  if(!a.apply)return plan;
  if(a.revision!==revision)throw new Error('特效副本已改变，请先预演检查 revision。');
  if(data.equals(current))return {...plan,applied:true,unchanged:true};
  const backup=item.config+'.'+randomUUID()+'.bak';
  await writeFile(backup,current,{flag:'wx'});
  const temp=backup+'.new';
  await writeFile(temp,data,{flag:'wx'});
  if(hash(await readFile(item.config))!==revision)throw new Error('特效文件已改变。');
  await rename(temp,item.config);
  const saved=await readFile(item.config);
  if(!saved.equals(data))throw new Error('写入校验失败。备份 '+backup);
  return {...plan,applied:true,revision:hash(saved),backup};
}

export function registerEffects({tool,pid,revision}){
  tool('mme_state','读取 MMEffect、MMD 抗锯齿、坐标轴和地面阴影的开关状态。null 表示不支持。附件列表需先切换至相机槽。',{pid},
    async a=>desktop({op:'effects',pid:await choose('mmd',a.pid)}),true);
  tool('mme_control','切换 MMEffect、自动更新、MMD 抗锯齿、坐标轴和地面阴影。refresh 要求 MMEffect 重载全部特效。仅在用户要求修改该窗口时使用。',
    {pid,enabled:yes,autoUpdate:yes,antialias:yes,axis:yes,groundShadow:yes,refresh:yes},
    async a=>desktop({...a,op:'setEffects',pid:await choose('mmd',a.pid)}));
  tool('mme_prepare','从 MMD 目录中已安装的可信 Ray-MMD 1.5.2、Diffusion7 或 AutoLuminous4 制作独立本地特效副本。可传数字参数。保留返回的 profile 供载入和调参。',
    {effect,values:values.default({})},prepare);
  tool('mme_parameters','读取或修改本服务创建的特效副本参数。默认预演，写入须传预演中的 revision 和 apply=true。更新原有副本会影响引用它的窗口，按需调用 mme_control 刷新。',
    {profile,values:values.default({}),apply:z.boolean().default(false),revision:revision.optional()},parameters);
  tool('mme_load','将可信特效副本作为附件加载至指定 MMD，会切到相机槽。需先启用 MMEffect，Ray 还需关闭 MMD 抗锯齿。仅确认附件槽位，着色效果需检查画面。',
    {pid,profile},async a=>{
      const item=await loadProfile(a.profile),id=await choose('mmd',a.pid);
      const flags=await desktop({op:'effects',pid:id});
      if(!flags.enabled || (item.effect==='ray'&&flags.antialias!==false))throw new Error('请先用 mme_control 启用 MMEffect，Ray 同时需要 antialias=false。');
      let state=await desktop({op:'effectLoad',pid:id,path:item.asset});
      for(let i=0;i<15&&!state.dialogs.length;i++){
        await new Promise(resolve=>setTimeout(resolve,200));
        state=await desktop({op:'state',pid:id,instance:state.instance});
        if(state.enabled && i>=2)break;
      }
      const loaded=state.accessories.some(s=>s.toLowerCase()===basename(item.asset).toLowerCase());
      return {profile:a.profile,result:state.dialogs.length||!state.enabled?'dialog_pending':loaded?'accessory_added':'sent_unverified',state};
    });
}
