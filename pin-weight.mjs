// Positive PMX slots are each rounded to float32 before JS sums them in
// double precision. Their combined rounding error is bounded by the same
// relative half-ulp (2^-24) as the individual weights.
const unitRoundoff=2**-24;

// Reuse the map, but keep each entry independent so inspection can retain
// the maximum for a bone. Even unselected, nonzero slots must be valid.
export function vertexWeights(model,v,sums){
  sums.clear();
  const {links,weights,kind}=model.skin,base=4*v;
  for(let k=base;k<base+4;k++){
    const index=links[k],weight=weights[k];
    if(weight===0)continue;
    if(!model.bones[index]||weight<0||!Number.isFinite(weight))
      throw new Error('顶点权重或骨骼引用无效，索引 '+v);
    let entry=sums.get(index);
    if(!entry)sums.set(index,entry={sum:0,slots:0});
    entry.sum+=weight;entry.slots++;
    // BDEF2 and SDEF store only the first weight in the PMX.
    if(k===base+1&&(kind?.[v]===1||kind?.[v]===3))entry.first=weights[base];
  }
  return sums;
}

export function pinThreshold(threshold){
  if(!Number.isFinite(threshold)||threshold<=0||threshold>1)
    throw new Error('pinWeight 必须大于 0 且不超过 1。');
  const target=Math.fround(threshold),lower=threshold*(1-unitRoundoff),other=Math.fround(1-threshold);
  // Subtraction can lose several ulps, e.g. 1 - float32(0.99). Also
  // compare in the stored first slot's precision for a lone complement.
  return ({sum,slots,first})=>sum>0&&(Math.fround(sum)>=target||
    (slots>1?sum>=lower:first!==undefined&&first<=other));
}

export function displayWeight({sum,slots,first}){
  if(slots===1&&first!==undefined){
    // Prefer the shortest decimal complement that round-trips to the
    // stored first weight, including small values such as 0.01.
    for(let digits=1;digits<=7;digits++){
      const value=Number(sum.toPrecision(digits));
      if(Math.fround(1-value)===first)return value;
    }
  }
  const short=Number(sum.toPrecision(7));
  if(Math.fround(short)===Math.fround(sum)||(slots>1&&Math.abs(short-sum)<=short*unitRoundoff))return short;
  return sum;
}
