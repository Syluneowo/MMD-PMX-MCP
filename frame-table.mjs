// Numeric cells only. Model names, paths and arbitrary material strings
// are never interpreted as spreadsheet cells. Preserve absolute VMD frames.
export function frameTable(kind,result){
  const lines=[];
  const sample=row=>[row.materials?.[0],row.materials?.[1],row.faces?.[0],row.faces?.[1]];
  const labels=['material_a','material_b','face_a','face_b'];
  const add=values=>lines.push(values.map(v=>Number.isFinite(v)?v:'').join(','));
  if(kind==='cloth'){
    lines.push('frame,contacts,self_contacts,crossing,max_strain,max_travel');
    for(const row of result.rows)add([row.frame,row.contacts,row.selfContacts,row.crossing,row.maxStrain,row.maxTravel]);
  }else if(kind==='repair'){
    lines.push(['frame','crossing_before','crossing_after','degenerate_before','degenerate_after',
      ...labels.map(k=>k+'_before'),...labels.map(k=>k+'_after')].join(','));
    for(const [i,row] of result.rows.entries()){
      const before=result.before.rows[i];
      add([row.frame,before.crossing,row.crossing,before.degenerate,row.degenerate,...sample(before),...sample(row)]);
    }
  }else if(kind==='motion'){
    lines.push(['frame','crossing','coplanar','degenerate',...labels].join(','));
    for(const row of result.rows)add([row.frame,row.crossing,row.coplanar,row.degenerate,...sample(row)]);
  }else throw new Error('不支持的逐帧数据类型。');
  return '\uFEFF'+lines.join('\r\n')+'\r\n';
}
