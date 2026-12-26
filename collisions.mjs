import {z} from 'zod';
import {Worker} from 'node:worker_threads';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {mkdir,mkdtemp,rmdir,unlink,writeFile} from 'node:fs/promises';
import {validatePath} from './paths.mjs';
import {exists} from './jobs.mjs';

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
async function compute(path,kind,options){
  const worker=new Worker(new URL('./collision-worker.mjs',import.meta.url),{
    workerData:{path,kind,options},execArgv:[],stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:512}
  });
  worker.stdout.resume();worker.stderr.resume();
  let timer;
  try{
    return await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(new Error('计算超过 40 秒，请缩小材质或帧数范围。')),40000);
      worker.once('error',reject);
      worker.once('exit',code=>reject(new Error('碰撞分析进程提前退出 '+code)));
      worker.once('message',msg=>msg.error?reject(new Error(msg.error)):resolve(msg));
    });
  }finally{clearTimeout(timer);await worker.terminate();}
}

async function diagnose(kind,a,activePmx){
  const {pid,revision,path,reportPath,...options}=a;
  if(path&&(pid!==undefined||revision!==undefined))throw new Error('读取磁盘副本时不能同时传 pid 或 revision。');
  const output=reportPath&&await validatePath(reportPath,['.html'],true);
  if(output && await exists(output))throw new Error('报告路径已存在，请使用新文件名。');
  let source,folder,snapshot,reply;
  try{
    if(path){
      source={path:await validatePath(path,['.pmx']),mode:'file'};
    }else{
      const info=await activePmx({pid},'summary');
      if(revision&&info.revision!==revision)throw new Error('模型已变化，请重新读取 revision。');
      source={pid:info.pid,revision:info.revision,mode:'editor'};
      await mkdir(root,{recursive:true});
      folder=await mkdtemp(join(root,'collision-snapshot-'));
      snapshot=await validatePath(join(folder,'snapshot.pmx'),['.pmx'],true);
      await activePmx({pid:info.pid,revision:info.revision,path:snapshot},'export');
    }
    reply=await compute(snapshot||source.path,kind,{...options,reportPath:!!output});
  }finally{
    if(snapshot)await unlink(snapshot).catch(e=>{if(e.code!=='ENOENT')throw e;});
    if(folder)await rmdir(folder);
  }
  if(output)await writeFile(output,reply.html,{flag:'wx'});
  return {source,...reply.result,reportPath:output};
}

export function registerCollisions({tool,pid,revision,file,dest,activePmx}){
  const common={
    pid,revision:revision.optional(),path:file.optional().describe('可选。只读本地 PMX 文件。省略时使用 PMXEditor 当前模型，不能与 pid、revision 混用。'),
    reportPath:dest.optional().describe('可选。新建离线 3D 报告 .html，内含模型几何或刚体轨迹，不能覆盖。'),
    limit:z.int().min(1).max(100).default(20)
  };
  tool('pmx_detect_clipping','自动检测静态 PMX 网格穿模，返回相交材质对、三角面、顶点索引和交线。默认含同材质自相交，排除透明材质和单纯接触。共面重叠可另计。支持可旋转的本地 3D 报告。',
    {...common,materials:ids(4096).describe('只检查涉及这些材质索引的面片。省略时自动扫描全部可用材质。'),
      against:ids(4096).describe('与 materials 对比的另一组材质索引，索引从 0 开始。'),includeSelf:z.boolean().default(true),
      includeHidden:z.boolean().default(false),includeCoplanar:z.boolean().default(false),
      epsilon:z.number().min(1e-8).max(0.1).default(1e-5)},a=>{
      if(a.against&&!a.materials)throw new Error('指定 against 时还需指定 materials。');
      return diagnose('clipping',a,activePmx);
    });
  tool('pmx_simulate_collisions','用 Bullet 从静止姿态模拟 PMX 刚体、碰撞组和关节，返回接触帧、穿透深度、冲量和轨迹。可给初速度、地面、静态碰撞材质或测试刚体。30 fps，可输出逐帧回放 HTML。不会修改模型或 MMD 场景。',
    {...common,frames:z.int().min(1).max(600).default(90),substeps:z.int().min(1).max(12).default(4),
      gravity:vector(1000).default([0,-98,0]),floorY:z.number().min(-100000).max(100000).optional(),
      colliderMaterials:ids(4096).describe('将指定材质的三角面作为第 0 组静态碰撞体。'),
      probes:z.array(probe).max(32).default([]).describe('临时动态刚体，编号从模型刚体数开始。模型没有动态刚体时请添加测试刚体。'),
      velocities:z.array(z.strictObject({body:index,velocity,angularVelocity:velocity.optional()})).max(128).default([]),
      trackBodies:ids(16),sampleEvery:z.int().min(1).max(600).default(15)},a=>{
      if(new Set(a.velocities.map(v=>v.body)).size!==a.velocities.length)throw new Error('同一刚体不能设置两次初速度。');
      return diagnose('simulation',a,activePmx);
    });
}
