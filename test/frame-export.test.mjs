import test from 'node:test';
import assert from 'node:assert/strict';
import {access,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {invoke} from '../tools.mjs';
import {garment} from './garment.mjs';

async function workspace(t){
  const dir=await mkdtemp(join(await realpath(tmpdir()),'pmx-frames-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const file=name=>join(dir,name);
  const {pmx,vmd,pins}=garment(),path=file('source.pmx'),motionPath=file('source.vmd');
  await writeFile(path,pmx);await writeFile(motionPath,vmd);
  return {file,input:{path,motionPath,materials:[1,2]},pins,pmx,vmd};
}

async function table(path,header){
  const csv=await readFile(path,'utf8');
  assert.equal(csv.charCodeAt(0),0xfeff);
  assert(csv.endsWith('\r\n'));
  const [first,...lines]=csv.slice(1,-2).split('\r\n');
  assert.equal(first,header);
  return lines.map(line=>{
    const cells=line.split(',');
    assert.equal(cells.length,header.split(',').length);
    return cells.map(cell=>{
      if(cell==='')return null;
      assert(Number.isFinite(Number(cell)));
      return Number(cell);
    });
  });
}
async function report(path){
  const html=await readFile(path,'utf8');
  const payload=html.match(/<script[^>]*\bid="data"[^>]*>([\s\S]*?)<\/script>/);
  assert(payload);
  return JSON.parse(payload[1]).summary;
}
const sample=row=>row.materials?[...row.materials,...row.faces]:[null,null,null,null];
const absent=path=>assert.rejects(access(path),{code:'ENOENT'});

test('motion export preserves absolute frames, zero counts and blank samples in compact mode',async t=>{
  const {file,input}=await workspace(t);
  const csvPath=file('区间.csv'),reportPath=file('scan.html');
  const scan=opts=>invoke('pmx_detect_motion_clipping',{...input,against:[0],start:6,end:8,...opts});
  const compact=await scan({csvPath,reportPath,includeRows:false});
  assert.equal(compact.csvPath,csvPath);
  assert.equal(Object.hasOwn(compact,'rows'),false);
  const full=await scan({});
  assert.deepEqual(full.rows.map(r=>r.frame),[6,7,8]);
  assert.equal(full.firstContact,7);
  assert.deepEqual(compact.events,full.events);
  assert.deepEqual((await report(reportPath)).rows,full.rows);
  const rows=await table(csvPath,'frame,crossing,coplanar,degenerate,material_a,material_b,face_a,face_b');
  assert.deepEqual(rows,full.rows.map(r=>[r.frame,r.crossing,r.coplanar,r.degenerate,...sample(r)]));
  assert.deepEqual(rows[0].slice(4),[null,null,null,null]);
  assert.equal(rows[1][4],0);
  await assert.rejects(scan({csvPath:file('wrong.txt')}),/csv/);
  await absent(file('wrong.txt'));
});

test('repair CSV and HTML retain both scans, compact preview authorizes full apply, conflicts leave no PMX',async t=>{
  const {file,input,pins,pmx,vmd}=await workspace(t);
  const csvPath=file('compare.csv'),reportPath=file('compare.html'),outputPath=file('fixed.pmx');
  const repair=opts=>invoke('pmx_repair_clipping',{...input,against:[0],pins,start:22,end:26,
    margin:.05,maxDisplacement:.8,...opts});
  const preview=await repair({csvPath,reportPath,includeRows:false});
  assert(!preview.applied&&preview.improved);
  assert(!Object.hasOwn(preview,'rows')&&!Object.hasOwn(preview.before,'rows'));
  const apply={apply:true,planId:preview.planId,outputPath};
  const reserved=await readFile(csvPath);
  await assert.rejects(repair({...apply,csvPath}),/存在/);
  await absent(outputPath);
  assert.deepEqual(await readFile(csvPath),reserved);
  const result=await repair({...apply,includeRows:true});
  assert(result.applied&&result.fullyCleared);
  assert.equal(result.planId,preview.planId);
  assert.deepEqual(result.rows.map(r=>r.frame),[22,23,24,25,26]);
  const html=await report(reportPath);
  assert.deepEqual(html.before.rows,result.before.rows);
  assert.deepEqual(html.rows,result.rows);
  const rows=await table(csvPath,'frame,crossing_before,crossing_after,degenerate_before,degenerate_after,'+
    'material_a_before,material_b_before,face_a_before,face_b_before,material_a_after,material_b_after,face_a_after,face_b_after');
  assert.deepEqual(rows,result.rows.map((r,i)=>{
    const old=result.before.rows[i];
    return [r.frame,old.crossing,r.crossing,old.degenerate,r.degenerate,...sample(old),...sample(r)];
  }));
  assert.deepEqual(rows[2].slice(0,3),[24,201,0]);
  assert.notDeepEqual(await readFile(outputPath),pmx);
  assert.deepEqual(await readFile(input.path),pmx);
  assert.deepEqual(await readFile(input.motionPath),vmd);
});

const clothHeader='frame,contacts,self_contacts,crossing,max_strain,max_travel';
test('cloth CSV leaves untested crossings blank and excludes warmup and preroll frames',async t=>{
  const {file,input,pins}=await workspace(t);
  const csvPath=file('cloth.csv'),reportPath=file('cloth.html');
  const compact=await invoke('pmx_simulate_cloth',{...input,pins,start:5,end:7,simulationStart:3,warmupFrames:1,
    iterations:3,substeps:2,csvPath,reportPath,includeRows:false});
  assert(!Object.hasOwn(compact,'rows'));
  assert.equal(compact.affectedFrames,null);
  const html=await report(reportPath),rows=await table(csvPath,clothHeader);
  assert.deepEqual(rows.map(r=>r[0]),[5,6,7]);
  assert.deepEqual(rows.map(r=>r[3]),[null,null,null]);
  assert.deepEqual(rows,html.rows.map(r=>[r.frame,r.contacts,r.selfContacts,r.crossing,r.maxStrain,r.maxTravel]));
});

test('two cloth bakes reserving one CSV leave only the winning PMX, VMD and report',async t=>{
  const {file,input,pins}=await workspace(t);
  const csvPath=file('shared.csv');
  const bake=start=>invoke('pmx_simulate_cloth',{...input,pins,start,end:start+1,iterations:2,substeps:2,
    csvPath,bakePath:file(start+'.pmx'),reportPath:file(start+'.html')});
  const starts=[10,20],outcomes=await Promise.allSettled(starts.map(bake));
  const win=outcomes.findIndex(r=>r.status==='fulfilled');
  assert.notEqual(win,-1);
  const loss=outcomes[1-win];
  assert.equal(loss.status,'rejected');
  assert.match(loss.reason.message,/存在|EEXIST/);
  for(const ext of ['.pmx','.vmd','.html']){
    assert((await readFile(file(starts[win]+ext))).length>0);
    await absent(file(starts[1-win]+ext));
  }
  const rows=await table(csvPath,clothHeader);
  assert.deepEqual(rows.map(r=>r[0]),[starts[win],starts[win]+1]);
  const reserved=await readFile(csvPath);
  await assert.rejects(bake(30),/存在/);
  for(const ext of ['.pmx','.vmd','.html'])await absent(file('30'+ext));
  assert.deepEqual(await readFile(csvPath),reserved);
});
