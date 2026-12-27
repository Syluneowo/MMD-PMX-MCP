import {canWriteVmdName} from './retarget-vmd.mjs';

const fold=name=>name&&!/[\0\uFFFD]/.test(name)?name.normalize('NFKC').trim().toLowerCase():'';

// null marks a collision. An ambiguous primary name must not fall through
// to a weaker alias, even when just one of the entries has a matching kind.
function index(morphs){
  const exact=new Map(),primary=new Map(),aliases=new Map();
  function add(map,key,item){
    if(key)map.set(key,map.has(key)?null:item);
  }
  for(const item of morphs){
    const key=fold(item.name),alias=fold(item.englishName);
    add(exact,item.name,item);
    add(primary,key,item);
    add(aliases,key,item);
    if(alias!==key)add(aliases,alias,item);
  }
  function find(name,englishName){
    const key=fold(name);
    if(!key)return;
    if(exact.has(name))return exact.get(name);
    if(primary.has(key))return primary.get(key);
    const a=aliases.get(key),b=aliases.get(fold(englishName));
    if(a!==undefined&&b!==undefined&&a!==b)return;
    const item=a===undefined?b:a;
    // A unique English alias cannot disambiguate a repeated VMD output name.
    if(item&&exact.get(item.name)===item)return item;
  }
  return {find,aliases};
}

// A parsed track is sorted. Keep the original frame numbers and hold the
// nearest weight when either boundary lies outside the track.
function appendTrack(out,name,keys,start,end){
  let i=0;
  while(keys[i]?.frame<start)i++;
  function at(frame){
    const a=keys[i-1],b=keys[i];
    if(!a||b?.frame===frame)return b.weight;
    if(!b)return a.weight;
    const t=(frame-a.frame)/(b.frame-a.frame);
    return a.weight+(b.weight-a.weight)*t;
  }
  out.push({name,frame:start,weight:at(start)});
  while(keys[i]?.frame<end){
    const {frame,weight}=keys[i++];
    if(frame>start)out.push({name,frame,weight});
  }
  if(end>start)out.push({name,frame:end,weight:at(end)});
}

export function retargetMorphs(source,target,motion,{morphMode='matched',start=0,end=motion.last}={}){
  const tracks=motion.morphs;
  if(morphMode!=='matched'&&morphMode!=='drop')throw new Error('morphMode 仅支持 matched 或 drop。');
  if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>0xffffffff)
    throw new Error('表情重定向帧区间无效。');
  if(!tracks.size||morphMode==='drop')return {morphs:[],matched:0,dropped:[...tracks.keys()],warnings:[]};
  const morphs=[],dropped=[],warnings=new Set();
  const src=index(source.morphs),dst=index(target.morphs),names=new Map(),used=new Map();
  for(const name of tracks.keys()){
    const from=src.find(name);
    const alias=from&&src.aliases.get(fold(from.englishName))===from?from.englishName:undefined;
    const to=from&&dst.find(from.name,alias);
    if(!to)warnings.add('部分表情在来源或目标模型中缺失、重名或别名不唯一，已跳过。');
    else if(from.kind!==to.kind)warnings.add('已跳过来源和目标类型不同的表情。');
    else if(!canWriteVmdName(to.name))warnings.add('已跳过无法在 15 个 CP932 字节内无损保存的目标表情名。');
    else{
      names.set(name,to.name);
      used.set(to.name,(used.get(to.name)??0)+1);
    }
  }
  // Resolve all claims before emitting any keys so track order cannot pick a winner.
  for(const [name,keys] of tracks){
    const output=names.get(name),conflict=used.get(output)>1;
    if(conflict)warnings.add('多条表情轨道指向同一目标，已跳过全部冲突轨道。');
    if(!output||conflict)dropped.push(name);
    else appendTrack(morphs,output,keys,start,end);
  }
  return {morphs,matched:tracks.size-dropped.length,dropped,warnings:[...warnings]};
}
