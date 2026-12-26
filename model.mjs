import {z} from 'zod';
import {channels,relativeTexture,scanTextures,texturePage,exportBundle} from './textures.mjs';

const index=z.int().min(0).max(2147483647);
const text=max=>z.string().max(max).regex(/^[^\0]*$/).optional();
const labels={name:text(180),nameEn:text(180)};
const unit=z.number().min(0).max(1);
const fields=shape=>z.strictObject(shape).refine(v=>Object.keys(v).length>0,'修改字段不能为空。');
const texture=text(240);
const edit=z.discriminatedUnion('section',[
  z.strictObject({section:z.literal('model'),changes:fields({...labels,comment:text(4000),commentEn:text(4000)})}),
  z.strictObject({section:z.literal('materials'),index,changes:fields({
    ...labels,diffuse:z.array(unit).length(4).optional(),alpha:unit.optional(),
    edge:z.boolean().optional(),doubleSided:z.boolean().optional(),texture,sphere:texture,toon:texture
  }).refine(v=>v.alpha===undefined || v.diffuse===undefined,'alpha 和 diffuse 只能选一个。')}),
  z.strictObject({section:z.literal('bones'),index,changes:fields({...labels,visible:z.boolean().optional()})}),
  z.strictObject({section:z.literal('morphs'),index,changes:fields(labels)})
]);

async function batch(args,activePmx){
  const seen=new Set(),materials=[];
  for(const {section,index,changes} of args.edits){
    const key=section+'/'+index;
    if(seen.has(key))throw new Error('同一目标只能出现一次，请合并修改字段。');
    seen.add(key);
    if(section==='materials' && channels.some(k=>changes[k])){
      for(const k of channels)if(changes[k])changes[k]=relativeTexture(changes[k]);
      materials.push({index,...changes});
    }
  }
  if(Buffer.byteLength(JSON.stringify(args))>64000)throw new Error('单次请求过长，请分批预演并使用最新 revision。');
  if(materials.length){
    const model=await activePmx({pid:args.pid},'summary');
    if(model.revision!==args.revision)throw new Error('模型已变化，请重新读取 revision。');
    const scan=await scanTextures({path:model.path,materials});
    const [issue]=texturePage(scan,{onlyProblems:true}).items;
    if(issue)throw new Error('替换贴图不可用：'+issue.reference+' '+(issue.reason||issue.status));
    args.pid=model.pid;
  }
  return activePmx(args,'batch');
}

export function registerModel({tool,pid,revision,activePmx}){
  const apply=z.boolean().default(false).describe('默认只预演，检查结果后以相同参数传 true 执行。');
  tool('pmx_audit','只读检查编辑器内存模型的尺寸、顶点权重、零面积面、骨骼层级、重名、关节和贴图引用。返回 revision 和问题索引示例。onlyProblems 只过滤贴图明细。',
    {pid,onlyProblems:z.boolean().default(false),offset:index.default(0),limit:z.int().min(1).max(100).default(25)},async a=>{
      const model=await activePmx({pid:a.pid,geometry:true},'audit');
      const textures=texturePage(await scanTextures(model),a);
      const {pid,path,revision,pmxVersion,counts,geometry}=model;
      return {pid,path,revision,pmxVersion,counts,geometry,textures};
    },true);
  tool('pmx_batch_edit','一次提交模型信息、材质、骨骼和表情修改。默认只预演，返回各项 before/after。材质 alpha 保留 RGB，texture、sphere、toon 传模型目录内已有贴图的相对路径，空字符串清除引用。一个目标只写一行。应用后以 model.undoAvailable 判断能否整批撤销。',
    {pid,revision,edits:z.array(edit).min(1).max(100),apply},a=>batch(a,activePmx));
  tool('pmx_export_bundle','将当前内存模型和引用的本地贴图打包到新目录，保留相对路径，默认只预演。要求源模型有路径，父目录已存在。缺图或引用模型目录外文件时拒绝写入。mmdCompatible 仅用于 PMX 2.0。',
    {pid,revision,directory:z.string().min(4).max(240).describe('尚不存在的本地绝对目录，父目录必须存在。'),
      mmdCompatible:z.boolean().default(false),apply},async a=>{
      const model=await activePmx({pid:a.pid,geometry:false},'audit');
      return exportBundle(model,a,options=>activePmx(options,'export'));
    });
}
