import {z} from 'zod';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {join,dirname,extname} from 'node:path';
import {stat,writeFile,link,unlink,copyFile,constants} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {jobId,start,status,exists} from './jobs.mjs';
import {choose,desktop} from './ipc.mjs';

const run=promisify(execFile);
const command=(cmd,args)=>run(cmd,args,{windowsHide:true,timeout:600000,maxBuffer:1024*1024});
const ffmpeg=args=>command('ffmpeg.exe',['-nostdin','-hide_banner','-loglevel','error','-n',...args]);
const frame=z.int().min(0).max(999999);
export function registerVideo({tool,pid,dest,file,validatePath,getState}){
  tool('mmd_export_video','从当前 MMD 导出本地新 AVI 或 MP4，按 30 fps 时间线指定含首尾的帧号。MP4 可自动分段并配 WAV。导出期间不要操作该窗口。用 mmd_video_status 检查任务至 done。',
    {pid,path:dest,start:frame.default(0),end:frame,fps:z.union([z.literal(30),z.literal(60)]).default(30),
      audio:file.optional(),crf:z.int().min(0).max(35).default(18),
      chunkFrames:z.int().min(2).max(6000).default(6000).describe('单段最多时间线帧数，MP4 还会按分辨率自动缩小')},async a=>{
      if(a.start>=a.end)throw new Error('结束帧必须大于起始帧。');
      const path=await validatePath(a.path,['.avi','.mp4'],true);
      if(await exists(path))throw new Error('目标路径已存在。');
      if(dirname(path).length>199)throw new Error('请使用较短的输出目录。');
      const mp4=extname(path).toLowerCase()==='.mp4';
      if(a.audio&&!mp4)throw new Error('配音仅支持 MP4。');
      const audio=a.audio?await validatePath(a.audio,['.wav']):undefined;
      await command('ffprobe.exe',['-version']);
      if(mp4)await ffmpeg(['-version']);
      const selected=await choose('mmd',a.pid), current=await getState(selected);
      if(!current.enabled || current.playing || current.dialogs.length)throw new Error('请先停止播放并处理弹窗。');
      return start('video',{...a,path,audio,mp4,pid:selected,instance:current.instance,slots:current.slots});
    });
  tool('mmd_video_status','查看导出进度、帧数校验和结果。失败时保留中间文件。',{jobId},a=>status(a.jobId,'video'),true);
}
export function verifyStream(s,expectedFrames,fps){
  const [n,d]=String(s?.r_frame_rate).split('/').map(Number);
  if(!s?.width||!s?.height||Number(s.nb_frames)!==expectedFrames||!(Math.abs(n/d-fps)<0.01))
    throw new Error('导出帧数或帧率不匹配，期望 '+expectedFrames+' 帧 '+fps+' fps。');
  return {width:s.width,height:s.height,frames:expectedFrames,codec:s.codec_name,fps};
}
async function probe(path){
  const {stdout}=await command('ffprobe.exe',['-v','error','-show_entries','stream=codec_type,nb_frames,width,height,codec_name,r_frame_rate','-of','json',path]);
  return JSON.parse(stdout).streams;
}
const picture=streams=>streams.find(s=>s.codec_type==='video');
async function waitForAvi(path,info){
  const until=Date.now()+900000;
  let size=-1,still=0,reason;
  while(Date.now()<until){
    await sleep(550);
    const n=await stat(path).then(s=>s.size,e=>{if(e.code!=='ENOENT')throw e;return 0;});
    if(n && n===size){
      try{
        const stream=verifyStream(picture(await probe(path)),info.expectedFrames,info.fps);
        if(stream.width!==info.width||stream.height!==info.height)throw new Error('分辨率已改变。');
        return stream;
      }catch(e){reason=e.message;}
    }
    if(size!==n)still=0;
    else if(++still>120)break;
    size=n;
  }
  throw new Error(reason||'等待 AVI 超时，请检查 MMD 导出窗口。');
}
async function publishFile(temp,path){
  try{await link(temp,path);}
  catch(e){if(!['ENOTSUP','EPERM','ENOSYS','EXDEV'].includes(e.code))throw e;await copyFile(temp,path,constants.COPYFILE_EXCL);}
  await unlink(temp);
}
export async function video(a,{id,publish}){
  // MMD keeps its file dialog's directory open. Use exclusive names in the output directory.
  const dir=dirname(a.path),prefix='mcp-'+id.slice(0,12)+'-';
  const list=prefix+'parts.txt';
  const parts=[];
  const total=(a.end-a.start+1)*a.fps/30;
  let frames=0,temp,stream;
  for(let i=a.start;i<=a.end;){
    const state=await desktop({op:'state',pid:a.pid,instance:a.instance});
    if(JSON.stringify(a.slots)!==JSON.stringify(state.slots))throw new Error('MMD 模型列表已改变。');
    const name=prefix+parts.length,avi=join(dir,name+'.avi');
    await publish({state:'rendering',current:i,frames,total,temporaryPrefix:join(dir,prefix),path:a.path,pid:a.pid});
    const end=a.mp4?Math.min(i+a.chunkFrames-1,a.end):a.end;
    const info=await desktop({op:'exportAvi',instance:a.instance,pid:a.pid,path:avi,start:i,end,fps:a.fps,segment:a.mp4});
    stream=await waitForAvi(avi,info);
    frames+=stream.frames;
    if(!a.mp4){temp=avi;break;}
    const part=name+'.mp4';
    await publish({state:'encoding',frames});
    await ffmpeg(['-r',String(a.fps),'-i',avi,'-an','-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2','-c:v','libx264','-preset','fast','-pix_fmt','yuv420p','-crf',String(a.crf),'-video_track_timescale','30000',join(dir,part)]);
    verifyStream(picture(await probe(join(dir,part))),info.expectedFrames,a.fps);
    parts.push(part);
    await unlink(avi);
    i=info.end+1;
  }
  if(a.mp4){
    await publish({state:'muxing',frames});
    temp=join(dir,prefix+'result.mp4');
    await writeFile(join(dir,list),parts.map(p=>'file '+p+'\n').join(''),{flag:'wx'});
    const audio=a.audio?['-ss',String(a.start/30),'-i',a.audio,'-map','0:v:0','-map','1:a:0','-c:a','aac','-t',String(total/a.fps)]:['-an'];
    await ffmpeg(['-f','concat','-safe','1','-i',join(dir,list),...audio,'-c:v','copy','-movflags','+faststart',temp]);
    const streams=await probe(temp);
    stream=verifyStream(picture(streams),total,a.fps);
    if(a.audio&&!streams.some(s=>s.codec_type==='audio'))throw new Error('没有读到音轨。');
  }
  if(frames!==total)throw new Error('最终帧数不匹配。');
  await publishFile(temp,a.path);
  let retained;
  try{
    for(const file of a.mp4?[...parts,list]:[])await unlink(join(dir,file));
  }catch{retained=join(dir,prefix);}
  return {frames,stream,segments:parts.length||1,audio:!!a.audio,temporaryPrefix:retained,bytes:(await stat(a.path)).size};
}
