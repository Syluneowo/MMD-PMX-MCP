import {readFile} from 'node:fs/promises';

const encode=array=>Buffer.from(array.buffer,array.byteOffset,array.byteLength).toString('base64');
const uri=code=>'data:text/javascript;base64,'+Buffer.from(code).toString('base64');

// Remap just the visible triangles. Hidden and unrelated vertex buffers,
// comments, local paths, textures and the PMX itself stay out of the HTML.
function packMesh(model,visible){
  const {positions,indices}=model;
  const parts=visible.map(i=>model.materials[i]);
  const count=parts.reduce((sum,m)=>sum+m.count,0);
  if(count>800000)throw new Error('3D 报告最多嵌入 80 万个三角面，请缩小范围或省略 reportPath。');
  const mapping=new Int32Array(positions.length/3).fill(-1);
  const points=new Float32Array(Math.min(positions.length,count*9));
  const faces=new Uint32Array(count*3);
  let n=0,p=0;
  for(const m of parts){
    for(let i=m.first*3;i<(m.first+m.count)*3;i++){
      const old=indices[i];
      if(mapping[old]===-1){
        mapping[old]=n++;
        points.set(positions.subarray(3*old,3*old+3),3*mapping[old]);
      }
      faces[p++]=mapping[old];
    }
  }
  return {parts,points:encode(points.subarray(0,n*3)),faces:encode(faces)};
}

export async function report(model,kind,data,options){
  const base=new URL(import.meta.resolve('three'));
  const [template,license,core,webgl]=await Promise.all([
    readFile(new URL('./src/CollisionReport.html',import.meta.url),'utf8'),
    readFile(new URL('../LICENSE',base),'utf8'),readFile(new URL('three.core.js',base),'utf8'),readFile(base,'utf8')
  ]);
  const modules={'three-core':uri(core),three:uri(webgl.replaceAll("'./three.core.js'","'three-core'"))};
  const payload={kind,name:model.name,summary:data.result,mesh:packMesh(model,data.visible)};
  if(data.sequence){
    for(const key of ['sequence','previous'])if(data[key])
      payload[key]={...data[key],coords:encode(data[key].coords)};
    payload.floorY=options.floorY;
  }else if(kind==='clipping'){
    payload.segments=encode(Float32Array.from(data.lines));payload.ranges=data.ranges;
  }else{
    payload.poses=encode(data.poses);payload.bodies=data.bodies;payload.marks=data.marks;
    payload.floorY=options.floorY;
  }
  const replacements={LICENSE:license,MODULES:JSON.stringify({imports:modules}),
    PAYLOAD:JSON.stringify(payload).replaceAll('<','\\u003c')};
  return template.replace(/@@(LICENSE|MODULES|PAYLOAD)@@/g,(_,name)=>replacements[name]);
}
