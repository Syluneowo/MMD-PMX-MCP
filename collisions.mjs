import {z} from 'zod';
import {Worker} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {mkdir,mkdtemp,rmdir,unlink} from 'node:fs/promises';
import {writeOutputs} from './output-files.mjs';
import {validatePath} from './paths.mjs';
import {exists} from './jobs.mjs';
import {frame} from './vmd.mjs';
import {frameTable} from './frame-table.mjs';
import {motionOptions,normalizeMotionOptions} from './motion-options.mjs';

const root=fileURLToPath(new URL('./local/',import.meta.url));
const index=z.int().min(0).max(16383);
const ids=max=>z.array(index).min(1).max(max).refine(a=>a.length===new Set(a).size,'索引不能重复。').optional();
const vector=max=>z.array(z.number().min(-max).max(max)).length(3);
const velocity=vector(1000);
const probe=z.strictObject({
  shape:z.enum(['sphere','box','capsule']).default('sphere'),
  position:vector(100000),size:vector(1000).describe('球 [半径,0,0]，盒 [半宽,半高,半深]，胶囊 [半径,直段长,0]'),
  rotation:vector(100).default([0,0,0]).describe('XYZ 欧拉角，弧度'),
  velocity:velocity.default([0,0,0]),mass:z.number().min(0.0001).max(100000).default(1),
  restitution:z.number().min(0).max(1).default(0.25),friction:z.number().min(0).max(5).default(0.5),
  group:z.int().min(0).max(15).default(0)
});

// Keep long scans and the entire Bullet heap off the MCP and editor UI threads.
// One worker per request also prevents a failed simulation from contaminating the next.
async function compute(path,kind,options,signal){
  signal?.throwIfAborted();
  const script=['match','retarget','rig'].includes(kind)?'./retarget-worker.mjs':'./collision-worker.mjs';
  const worker=new Worker(new URL(script,import.meta.url),{
    workerData:{path,kind,options},execArgv:[],stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:512}
  });
  worker.stdout.resume();worker.stderr.resume();
  let timer,cancel;
  try{
    return await new Promise((resolve,reject)=>{
      cancel=()=>reject(signal.reason);
      signal?.addEventListener('abort',cancel,{once:true});
      timer=setTimeout(()=>reject(new Error('计算超过 40 秒，请缩小材质或帧数范围。')),40000);
      worker.once('error',reject);
      worker.once('exit',code=>reject(new Error('模型分析进程提前退出 '+code)));
      worker.once('message',msg=>msg.error?reject(new Error(msg.error)):resolve(msg));
    });
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel);
    await worker.terminate();
  }
}

async function diagnose(kind,a,activePmx,signal){
  signal?.throwIfAborted();
  const {pid,revision,path,reportPath,outputPath,bakePath,csvPath,includeRows,...options}=a;
  if(path&&(pid!==undefined||revision!==undefined))throw new Error('读取磁盘副本时不能同时传 pid 或 revision。');
  const output=reportPath&&await validatePath(reportPath,['.html'],true);
  const csv=csvPath&&await validatePath(csvPath,['.csv'],true);
  const motionOnly=kind==='remap'||kind==='retarget',pmxTarget=motionOnly?undefined:outputPath||bakePath;
  const pmx=pmxTarget&&await validatePath(pmxTarget,['.pmx'],true);
  const motionTarget=motionOnly?outputPath:bakePath&&pmx.slice(0,-4)+'.vmd';
  const vmd=motionTarget&&await validatePath(motionTarget,['.vmd'],true);
  for(const target of [pmx,vmd,output,csv])if(target&&await exists(target))throw new Error('输出路径已存在，请使用新文件名。');
  if(options.motionPath)options.motionPath=await validatePath(options.motionPath,['.vmd']);
  if(options.sourcePath)options.sourcePath=await validatePath(options.sourcePath,['.pmx']);
  let source,folder,snapshot,reply;
  try{
    if(path){
      source={path:await validatePath(path,['.pmx']),mode:'file'};
    }else{
      signal?.throwIfAborted();
      const info=await activePmx({pid},'summary');
      if(revision&&info.revision!==revision)throw new Error('模型已变化，请重新读取 revision。');
      source={pid:info.pid,revision:info.revision,mode:'editor'};
      await mkdir(root,{recursive:true});
      folder=await mkdtemp(join(root,'collision-snapshot-'));
      snapshot=await validatePath(join(folder,'snapshot.pmx'),['.pmx'],true);
      signal?.throwIfAborted();
      await activePmx({pid:info.pid,revision:info.revision,path:snapshot},'export');
    }
    if(kind==='remap')options.source=source;
    if(kind==='retarget')options.targetSource=source;
    reply=await compute(snapshot||source.path,kind,{...options,reportPath:!!output,bakePath:!!bakePath},signal);
    signal?.throwIfAborted();
    if(snapshot&&(pmx||vmd)&&(await activePmx({pid:source.pid},'summary')).revision!==source.revision)
      throw new Error('编辑器模型已变化，请重新读取 revision。');
  }finally{
    if(snapshot)await unlink(snapshot).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(folder)await rmdir(folder);
  }
  signal?.throwIfAborted();
  const table=csv&&frameTable(kind,reply.result);
  await writeOutputs([[pmx,reply.output],[vmd,reply.vmd],[output,reply.html],[csv,table]].filter(([path])=>path),signal);
  if(includeRows===false){
    delete reply.result.rows;
    if(reply.result.before)delete reply.result.before.rows;
  }
  return {source,...reply.result,reportPath:output,csvPath:csv,outputPath:motionOnly?vmd:pmx,outputMotionPath:vmd};
}

export function registerCollisions({tool,pid,revision,file,dest,activePmx}){
  const source={pid,revision:revision.optional(),
    path:file.optional().describe('可选。只读本地 PMX 文件。省略时使用 PMXEditor 当前模型，不能与 pid、revision 混用。')};
  const common={...source,
    reportPath:dest.optional().describe('可选。新建离线 3D 报告 .html，内含模型几何或刚体轨迹，不能覆盖。'),
    limit:z.int().min(1).max(100).default(20)
  };
  const timing={start:frame.default(0),end:frame.optional().describe('含结束帧，默认到 VMD 最后一个模型关键帧。最多 1800 帧。'),
    csvPath:dest.optional().describe('新建 .csv 逐帧数据表，保留绝对帧号。'),
    includeRows:z.boolean().default(true).describe('关闭后缩短 MCP 响应。HTML 和 CSV 仍含完整逐帧记录。'),
    ik:z.boolean().default(true).describe('启用限次 CCD 近似 IK。')};
  const epsilon=z.number().min(1e-8).max(.1).default(1e-5);
  const comparison={materials:ids(4096).describe('只检查涉及这些材质索引的面片。省略时自动扫描全部可用材质。'),
    against:ids(4096).describe('与 materials 对比的另一组材质索引，索引从 0 开始。'),
    includeHidden:z.boolean().default(false),includeCoplanar:z.boolean().default(false),epsilon};
  const garment={...common,...timing,motionPath:file.optional().describe('可选的模型 VMD。省略时使用静止姿态。'),
    pins:z.array(z.int().min(0).max(1999999)).max(60000).optional().describe('要固定的 PMX 全局顶点索引。跨材质共享点始终固定。'),
    side:z.enum(['auto','normal','flip']).default('auto').describe('碰撞面外侧方向。auto 参考顶点法线，normal 使用面绕序，flip 反转面绕序。')};
  const perUnit=z.number().min(0).max(1);
  const pinWeight=z.number().positive().max(1).optional().describe('固定点权重阈值，范围 (0,1]，默认 0.9。');
  const selection=ids(4096).unwrap();
  const exportPlan={apply:z.boolean().default(false),planId:z.string().regex(/^[0-9a-f]{64}$/).optional(),outputPath:dest.optional()};
  function checkPlan(a){
    if(a.apply&&(!a.planId||!a.outputPath||(!a.path&&!a.revision)))throw new Error('导出需要预演的 planId、新 outputPath 和编辑器 revision 或原始 path。');
    if(!a.apply&&(a.outputPath||a.planId))throw new Error('预演时请省略 outputPath 和 planId。');
  }
  const boneIndex=z.int().min(0).max(32767);
  tool('pmx_inspect_rig','检查 PMX 的扭转辅助骨与追加旋转关系、IK 链节角度限制和可用腿部骨架。controller 和 link 均为模型骨骼索引，角度以度表示。',
    {...source,section:z.enum(['summary','twist','ik','legs']).default('summary'),
      offset:z.int().min(0).default(0),limit:z.int().min(1).max(100).default(50)},
    (a,signal)=>diagnose('rig',a,activePmx,signal),true);
  const skeleton={...source,sourcePath:file.describe('动作原本使用的源模型 PMX。path 或编辑器快照指定目标模型。'),
    overrides:z.array(z.strictObject({source:boneIndex,target:boneIndex})).max(4096).default([])
      .describe('优先采用的源、目标 PMX 骨骼索引对。索引从 0 开始，须一对一。'),
    exclude:z.array(boneIndex).max(32768).default([]).describe('排除的源骨骼索引。'),
    useGeometry:z.boolean().default(true).describe('名称匹配后，按已匹配父骨、子链结构、方向和长度推断其余唯一配对。')};
  tool('pmx_match_skeleton','自动匹配两个 PMX 骨架，按中日英名称、别名、人体关节及层级几何判断。列出配对依据、歧义和漏配，估算动作位移比例。sourcePath 为源模型，path 或编辑器为目标。',
    {...skeleton,section:z.enum(['pairs','ambiguous','unmatched','excluded','unusedTargets']).default('pairs'),
      offset:z.int().min(0).default(0),limit:z.int().min(1).max(100).default(50)},
    (a,signal)=>diagnose('match',a,activePmx,signal),true);
  tool('pmx_retarget_motion','把源 PMX 的 VMD 重定向到目标 PMX，自动处理扭转分配、IK 限位和脚底防滑。先预演并检查离线对照报告。用 planId、apply 和新 outputPath 导出 VMD。编辑器目标另需 revision。',
    {...skeleton,...exportPlan,...motionOptions,motionPath:file,start:frame.default(0),end:frame.optional().describe('包含末帧，默认到 VMD 的最后一个模型关键帧。最多 1800 帧。'),
      scale:z.number().positive().max(1000).optional().describe('位移倍率，省略时按腿长或对应骨段估算。'),
      rotationMode:z.enum(['pose','local']).default('pose').describe('pose 校正静止姿态与父骨层级，local 沿用局部旋转。'),
      ikMode:z.enum(['bake','transfer']).default('bake').describe('bake 解算源 IK 并关闭目标 IK，transfer 转换已匹配控制骨和开关。'),
      morphMode:z.enum(['matched','drop']).default('matched').describe('仅迁移唯一匹配且类型相同的表情，或忽略所有表情。'),
      visibilityMode:z.enum(['preserve','drop']).default('preserve').describe('默认保留模型显隐。目标没有 IK 且源含隐藏帧时，只有显式选择 drop 才会舍弃显隐并继续。'),
      simplify:z.boolean().default(true).describe('移除能用线性和球面插值复现的冗余骨骼关键帧。'),
      strict:z.boolean().default(false).describe('无法迁移源动作中使用的轨道时中止。'),
      reportPath:dest.optional().describe('新建 HTML 对照报告，内含两套骨架与运动坐标。')},(a,signal)=>{
        checkPlan(a);
        normalizeMotionOptions(a);
        return diagnose('retarget',a,activePmx,signal);
      });
  tool('pmx_inspect_motion','检查 PMX 与 VMD 的轨道匹配、动作区间和材质索引。可离线查询材质包围盒、共享顶点数、骨骼、选区权重、表情、IK 与软体。即使动作完全不匹配也能定位原因。',
    {...source,motionPath:file.optional().describe('本地模型动作 .vmd。省略时查询 PMX 本身。'),
      section:z.enum(['summary','materials','bones','morphs','ik','softBodies','weights']).default('summary'),
      materials:ids(4096).describe('weights 分区需要提供布料材质索引。'),pinWeight,
      offset:z.int().min(0).default(0),limit:z.int().min(1).max(100).default(50),
      filter:z.string().trim().max(120).default('').describe('按名称包含的文字筛选，不区分大小写。'),
      unmatchedOnly:z.boolean().default(false).describe('传入 motionPath 后，仅在 bones、morphs 或 ik 分区列出未匹配、重名或不驱动几何的轨道。')},(a,signal)=>{
      if(a.unmatchedOnly&&(!a.motionPath||!['bones','morphs','ik'].includes(a.section)))
        throw new Error('unmatchedOnly 需要 motionPath 和 bones、morphs 或 ik 分区。');
      if(a.section==='weights'&&!a.materials)throw new Error('weights 分区必须指定 materials。');
      if(a.section!=='weights'&&(a.materials||a.pinWeight!==undefined))throw new Error('materials 与 pinWeight 仅用于 weights 分区。');
      return diagnose('inspection',a,activePmx,signal);
    },true);
  const trackName=z.string().min(1).max(120).regex(/^[^\0\r\n]+$/);
  tool('pmx_remap_motion','按显式映射修正 VMD 骨骼、表情或 IK 开关的轨道名。建议先用 pmx_inspect_motion 检查。默认预演，凭 planId、apply 和新 outputPath 导出 VMD，保留插值、关键帧和其他区块。',
    {...source,motionPath:file,...exportPlan,mappings:z.array(z.strictObject({
      type:z.enum(['bone','morph','ik']),from:trackName,to:trackName
    })).min(1).max(500).describe('from 为 VMD 原轨道名，to 为 PMX 中唯一的对应名称。区分大小写，骨骼和表情限 15 个 CP932 字节，IK 限 20 个。')},(a,signal)=>{
      checkPlan(a);
      return diagnose('remap',a,activePmx,signal);
    });
  tool('pmx_detect_motion_clipping','读取模型 VMD，逐帧蒙皮后检测穿模，按材质对定位连续区间、峰值帧和交叉面，支持离线动画报告、CSV 及精简响应。默认只检查不同材质。',
    {...common,...comparison,...timing,motionPath:file,includeSelf:z.boolean().default(false)},(a,signal)=>{
      if(a.against&&!a.materials)throw new Error('指定 against 时还需指定 materials。');
      return diagnose('motion',a,activePmx,signal);
    });
  tool('pmx_repair_clipping','自动向外调整指定衣物材质的顶点，复查静态或整段动作。默认预演。仅在总交叉数减少且每帧均不增加时，凭 planId、apply 和 outputPath 新建 PMX，原文件和编辑器保持不变。',
    {...garment,materials:selection,against:selection,epsilon,margin:z.number().min(.00001).max(5).default(.04),
      maxDisplacement:z.number().min(.00001).max(50).default(.5),smoothing:perUnit.default(.35),
      passes:z.int().min(1).max(10).default(3),...exportPlan},(a,signal)=>{
      if(a.materials.some(i=>a.against.includes(i)))throw new Error('修复和碰撞材质不能重叠。');
      checkPlan(a);
      return diagnose('repair',a,activePmx,signal);
    });
  tool('pmx_simulate_cloth','用 XPBD 解算三角网格布料。指定 materials 或 PMX 2.1 的 softBody。支持 VMD 固定点、动态碰撞面、重力、风、自碰撞、预热和保留前段速度。可用 bakePath 新建成对 PMX 和 VMD。',
    {...garment,materials:ids(4096),softBody:z.int().min(0).max(99999).optional(),against:ids(4096),
      simulationStart:frame.optional().describe('从更早的动作帧开始解算，默认等于 start。仅输出 start 到 end。'),
      warmupFrames:z.int().min(0).max(300).default(0).describe('在解算起点保持姿势，先让布料稳定若干帧。'),
      pinBones:z.array(z.int().min(0).max(32767)).min(1).max(1024)
        .refine(a=>a.length===new Set(a).size,'固定骨骼索引不能重复。').optional()
        .describe('依据指定 PMX 骨骼的合计权重固定顶点。启用时不自动固定顶部。'),pinWeight,
      bakePath:dest.optional().describe('新 PMX 路径，同时新建同名 VMD。通过逐帧顶点表情回放布料。'),
      substeps:z.int().min(1).max(16).default(6),iterations:z.int().min(1).max(40).default(10),
      gravity:vector(1000).default([0,-98,0]),wind:vector(1000).default([0,0,0]).describe('恒定风加速度，PMX 单位每秒平方。'),
      floorY:z.number().min(-100000).max(100000).optional(),mass:z.number().positive().max(100000).optional(),
      thickness:z.number().positive().max(10).optional(),contactRange:z.number().min(0).max(10).default(.1),
      damping:perUnit.optional(),friction:perUnit.default(.2),selfCollision:z.boolean().default(false),
      stretchCompliance:z.number().min(0).max(100).optional(),bendCompliance:z.number().min(0).max(100).optional()},(a,signal)=>{
      if(!!a.materials===(a.softBody!==undefined))throw new Error('请指定 materials 或 softBody 中的一项。');
      if(a.simulationStart>a.start)throw new Error('simulationStart 不能晚于 start。');
      if(a.pinWeight!==undefined&&!a.pinBones)throw new Error('pinWeight 需要指定 pinBones。');
      return diagnose('cloth',a,activePmx,signal);
    });
  tool('pmx_detect_clipping','自动检测静态 PMX 网格穿模，返回相交材质对、三角面、顶点索引和交线。默认含同材质自相交，排除透明材质和单纯接触。共面重叠可另计。支持可旋转的本地 3D 报告。',
    {...common,...comparison,includeSelf:z.boolean().default(true)},(a,signal)=>{
      if(a.against&&!a.materials)throw new Error('指定 against 时还需指定 materials。');
      return diagnose('clipping',a,activePmx,signal);
    });
  tool('pmx_simulate_collisions','用 Bullet 从静止姿态模拟 PMX 刚体、碰撞组和关节，返回接触帧、穿透深度、冲量和轨迹。可给初速度、地面、静态碰撞材质或测试刚体。30 fps，可输出逐帧回放 HTML。不会修改模型或 MMD 场景。',
    {...common,frames:z.int().min(1).max(600).default(90),substeps:z.int().min(1).max(12).default(4),
      gravity:vector(1000).default([0,-98,0]),floorY:z.number().min(-100000).max(100000).optional(),
      colliderMaterials:ids(4096).describe('将指定材质的三角面作为第 0 组静态碰撞体。'),
      probes:z.array(probe).max(32).default([]).describe('临时动态刚体，编号从模型刚体数开始。模型没有动态刚体时请添加测试刚体。'),
      velocities:z.array(z.strictObject({body:index,velocity,angularVelocity:velocity.optional()})).max(128).default([]),
      trackBodies:ids(16),sampleEvery:z.int().min(1).max(600).default(15)},(a,signal)=>{
      if(new Set(a.velocities.map(v=>v.body)).size!==a.velocities.length)throw new Error('同一刚体不能设置两次初速度。');
      return diagnose('simulation',a,activePmx,signal);
    });
}
