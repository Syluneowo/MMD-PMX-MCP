// Read skin and morph data only for deformation. Positions, rotations and indices
// stay in the PMX coordinate system. Texture paths are never opened.
export const maxModelBytes=256*1024*1024;

export function parsePmx(data,{deform=false,inspectNames=false,skeleton=false}={}){
  const readSkeleton=deform&&skeleton;
  let pos=0;
  function check(ok,what){
    if(!ok)throw new Error('PMX '+what+'（偏移 '+pos+'）。');
  }
  function take(size){
    check(Number.isSafeInteger(size)&&size>=0&&size<=data.length-pos,'数据截断或区块长度无效');
    const start=pos;pos+=size;return start;
  }
  const u8=()=>data.readUInt8(take(1)),u16=()=>data.readUInt16LE(take(2));
  const index=n=>data.readIntLE(take(n),n);
  function count(limit,what){
    const n=index(4);
    check(n>=0&&n<=limit,what+'数量无效或超限');
    return n;
  }
  function number(){
    const value=data.readFloatLE(take(4));
    check(Number.isFinite(value)&&Math.abs(value)<=1e8,'坐标或物理参数无效');
    return value;
  }
  const vec=()=>[number(),number(),number()];
  function flag(){
    const v=u8();check(v<2,'标志位异常');return v;
  }
  check(data.length<=maxModelBytes && data.toString('latin1',0,4)==='PMX ','文件头无效');
  take(4);
  const version=number();
  check((version===2 || version===Math.fround(2.1)) && u8()===8,'仅支持 2.0 和 2.1');
  const encoding=flag()?'utf8':'utf16le',uv=u8();
  const sizes=[u8(),u8(),u8(),u8(),u8(),u8()];
  check(uv<=4 && sizes.every(x=>[1,2,4].includes(x)),'索引宽度或追加 UV 数量无效');
  const [vertex,texture,material,bone,morph,body]=sizes;
  function text(keep=false,full=false,field){
    const n=field?count(64*1024,field+'字节（上限 64 KiB）'):count(16*1024*1024,'文本字节');
    check(encoding==='utf8'||n%2===0,'UTF-16 文本长度异常');
    const start=take(n);
    if(!keep)return;
    // Inspection and skeleton matching need whole labels. Playback and
    // reports keep their original short display strings.
    if(full)return data.toString(encoding,start,start+n);
    return data.toString(encoding,start,start+Math.min(n,512)).slice(0,120);
  }
  function trackNames(kind){
    if(readSkeleton)return {name:text(true,true,kind+'名称'),englishName:text(true,true,kind+'英文名称')};
    const name=text(deform,inspectNames);text();
    return {name};
  }
  const name=text(true);text();text();text();
  const vertexCount=count(2_000_000,'顶点');
  check(vertexCount*(37+bone+16*uv)<=data.length-pos,'顶点区截断');
  const positions=new Float32Array(vertexCount*3);
  const skin=deform?{
    offsets:new Uint32Array(vertexCount),normals:new Float32Array(positions.length),
    kind:new Uint8Array(vertexCount),links:new Int32Array(vertexCount*4).fill(-1),
    weights:new Float32Array(vertexCount*4),sdef:new Map()
  }:null;
  const weightBytes=[bone,2*bone+4,4*bone+16,2*bone+40,4*bone+16];
  for(let i=0;i<positions.length;i+=3){
    const v=i/3;
    if(deform)skin.offsets[v]=pos;
    positions[i]=number();positions[i+1]=number();positions[i+2]=number();
    if(deform)skin.normals.set(vec(),i);else take(12);
    take(8+16*uv);
    const kind=u8();
    check(kind<=(version===2?3:4),'未知权重类型');
    if(!deform){take(weightBytes[kind]+4);continue;}
    skin.kind[v]=kind;
    const n=[1,2,4,2,4][kind],base=4*v;
    for(let k=0;k<n;k++)skin.links[base+k]=index(bone);
    if(n===1)skin.weights[base]=1;
    if(n===2){
      const w=number();
      check(w>=0&&w<=1,'双骨权重越界');
      skin.weights[base]=w;skin.weights[base+1]=1-w;
      if(kind===3)skin.sdef.set(v,[vec(),vec(),vec()]);
    }
    if(n===4)for(let k=0;k<4;k++)skin.weights[base+k]=number();
    take(4);
  }
  const corners=count(12_000_000,'面索引');
  check(corners%3===0&&corners*vertex<=data.length-pos,'面索引区异常');
  const indices=new Uint32Array(corners);
  for(let i=0;i<corners;i++){
    const value=data.readUIntLE(take(vertex),vertex);
    check(value<vertexCount,'面顶点索引越界');
    indices[i]=value;
  }
  for(let n=count(100_000,'贴图');n>0;n--)text();
  const materials=[];
  let first=0;
  for(let n=count(4096,'材质');n>0;n--){
    const label=text(true,inspectNames);text();
    const color=vec(),alpha=number();
    take(28);
    const flags=u8();
    take(20+texture*2+1);
    take(flag()?1:texture);
    text();
    const size=count(corners,'材质面索引');
    check(size%3===0 && first+size/3<=corners/3,'材质面范围异常');
    materials.push({index:materials.length,name:label,color,alpha,flags,first,count:size/3});
    first+=size/3;
  }
  check(first===corners/3,'材质面数与总面数不一致');
  const bones=[],morphs=[],softMeshes=[];
  const boneCount=count(deform?32768:200_000,'骨骼');
  for(let n=boneCount;n>0;n--){
    const names=trackNames('骨骼');
    const position=vec(),parent=index(bone),layer=index(4);
    const bits=u16();
    const item={...names,position,parent,layer,bits};
    if(!readSkeleton)take(bits&1?bone:12);
    else if(bits&1)item.tailIndex=index(bone);
    else item.tailOffset=vec();
    if(bits&0x300)item.grant={source:index(bone),factor:number()};
    if(bits&0x400)item.axis=vec();
    if(bits&0x800){
      if(readSkeleton)item.localAxes={x:vec(),z:vec()};
      else take(24);
    }
    if(bits&0x2000)take(4);
    if(bits&0x20){
      const target=index(bone),loops=index(4),angle=number(),links=[];
      for(let m=count(deform?1024:200_000,'IK 链');m>0;m--){
        const id=index(bone),limited=flag();
        if(deform)links.push(limited?{id,min:vec(),max:vec()}:{id});
        else if(limited)take(24);
      }
      item.ik={target,loops,angle,links};
    }
    if(deform)bones.push(item);
  }
  const offsetBytes=[morph+4,vertex+12,bone+28,vertex+16,vertex+16,vertex+16,vertex+16,vertex+16,material+113,morph+4,body+25];
  const morphStart=pos;
  for(let n=count(100_000,'表情');n>0;n--){
    const names=trackNames('表情');take(1);
    const kind=u8();check(kind<=(version===2?8:10),'未知表情类型');
    const length=count(12_000_000,'表情偏移');
    const start=take(length*offsetBytes[kind]);
    if(deform)morphs.push({...names,kind,length,start});
  }
  const nodeStart=pos,nodeCount=count(100_000,'显示组');
  for(let n=nodeCount;n>0;n--){
    text();text();take(1);
    for(let k=count(1_000_000,'显示项');k>0;k--)take(flag()?morph:bone);
  }
  const nodeEnd=pos,bodies=[],joints=[];
  for(let n=count(16_384,'刚体');n>0;n--){
    const label=text(true);text();
    const b={index:bodies.length,name:label,bone:index(bone),group:u8(),mask:u16(),shape:u8(),
      size:vec(),position:vec(),rotation:vec(),mass:number(),linearDamping:number(),angularDamping:number(),
      restitution:number(),friction:number(),mode:u8()};
    check(b.group<=15&&b.shape<=2&&b.mode<=2,'刚体组、形状或模式异常');
    bodies.push(b);
  }
  for(let n=count(32_768,'关节');n>0;n--){
    const label=text(true);text();
    const j={index:joints.length,name:label,kind:u8(),a:index(body),b:index(body),position:vec(),rotation:vec(),
      minMove:vec(),maxMove:vec(),minAngle:vec(),maxAngle:vec(),linearSpring:vec(),angularSpring:vec()};
    check(j.kind<=(version===2?0:5),'未知关节类型');
    joints.push(j);
  }
  const softBodies=version===2?0:count(100_000,'软体');
  if(deform)for(let i=0;i<softBodies;i++){
    const label=text(true,inspectNames);text();
    const shape=u8(),mat=index(material),group=u8(),mask=u16(),flags=u8();
    take(8);
    const mass=number(),margin=number();take(4);
    const config=Array.from({length:12},number);
    take(24+16);const stiffness=vec();
    const anchors=[],pins=[];
    for(let n=count(200000,'软体锚点');n>0;n--)
      anchors.push({body:index(body),vertex:data.readUIntLE(take(vertex),vertex),near:flag()});
    for(let n=count(vertexCount,'软体固定点');n>0;n--)pins.push(data.readUIntLE(take(vertex),vertex));
    softMeshes.push({name:label,shape,material:mat,group,mask,flags,mass,margin,config,stiffness,anchors,pins});
  }
  const result={name,version:version===2?2:2.1,positions,indices,materials,bodies,joints,softBodies};
  if(deform)Object.assign(result,{skin,bones,morphs,softMeshes,raw:data,layout:{
    vertex,bone,morph,material,encoding,morphStart,nodeStart,nodeEnd,nodeCount
  }});
  return result;
}
