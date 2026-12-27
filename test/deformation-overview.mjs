import pkg from '../package.json' with {type:'json'};

// This page accompanies only the generated Swatch fixture. All paths are
// relative, so the demo works offline and can be copied as one directory.
export function overview({scan,fixed,cloth,segment,inspection,aligned}){
  const f=n=>n.toLocaleString('en-US');
  const events=scan.events.map((e,i)=>`<a class="run" href="motion.html#event=${i+1}">
    <b>${i===0?'衣片':'包边'} <small>#${e.a} × #${e.b}</small></b>
    <span class="track"><i style="left:${100*(e.start-scan.start)/scan.frames}%;width:${100*e.frames/scan.frames}%">
    <em style="left:${100*(e.peakFrame-e.start+.5)/e.frames}%"></em></i></span>
    <span>F ${e.start}–${e.end}</span><span>峰值 F ${e.peakFrame} ↗</span></a>`).join('');
  const bars=scan.rows.map(r=>`<a href="motion.html#frame=${r.frame}" aria-label="第 ${r.frame} 帧，${r.crossing} 对交叉" title="F ${r.frame} · ${r.crossing} 对交叉"><i style="height:${100*r.crossing/(scan.peak||1)}%"></i></a>`).join('');
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';base-uri 'none';form-action 'none'">
<title>衣片运动检查 · MMD-PMX-MCP ${pkg.version}</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#101720;color:#eff6fa;font:15px/1.65 "Segoe UI","Microsoft YaHei",sans-serif}
main{width:min(1120px,91%);margin:30px auto 48px}
header,.line,footer{display:flex;gap:12px;justify-content:space-between;align-items:center;flex-wrap:wrap}
header,footer{color:#acbccd;font-size:14px;padding:12px 0}
header{border-bottom:1px solid #344252}
header b{font:700 17px Consolas,monospace;letter-spacing:.05em;color:#78e2c9}
h1,h2,p{margin:0}h1{font-size:clamp(26px,4vw,38px);font-weight:600;margin:21px 0 10px}h2{font-size:17px;letter-spacing:.03em}
p,small{color:#a9b9ca}small{font:13px Consolas,monospace;white-space:nowrap}
a{color:#79e7cc;text-decoration:none}a:hover{text-decoration:underline}a:focus-visible{outline:2px solid #79e7cc}
section,article{border:1px solid #324151;border-radius:12px;background:#18222e;padding:18px 22px}
section{margin-top:20px}.group{display:grid;grid-template-columns:repeat(3,1fr);gap:15px;margin-top:15px}
article{display:flex;flex-direction:column;gap:8px}article>p{flex:1;font-size:14px}
strong{font:600 27px Consolas,monospace;color:#78e2c9}article:first-child strong{color:#ffac84}
.graph,.run{display:grid;grid-template-columns:134px 1fr 92px 112px;gap:16px;align-items:center}
.graph{margin:16px 0 10px}.bars{display:flex;align-items:flex-end;gap:2px;height:72px}
.bars a{flex:1;height:100%;display:flex;align-items:flex-end}.bars i{width:100%;min-height:3px;background:#ed9777;border-radius:2px 2px 0 0}
.bars a:hover i,.bars a:focus i{background:#fff}
.run{padding:10px 0;border-top:1px solid #30404d}.run b{font-weight:600;color:#eff6fa}.run>span:last-child{text-align:right}
.track{position:relative;height:10px;background:#344554;border-radius:2px}
.track i{background:#6ad9c2;height:100%;position:absolute;border-radius:2px}
.track em{background:#fff;height:18px;width:2px;position:absolute;top:-4px}
.run:hover .track i{background:#b0ffed}
.assets p{margin-top:9px}footer a{margin-left:5px}nav{display:flex;flex-wrap:wrap;gap:6px 15px}
@media(max-width:800px){
 main{margin:10px auto 28px}.group{grid-template-columns:1fr}.graph,.run{grid-template-columns:1fr 1fr;gap:8px}
 .graph .bars,.run .track{grid-column:1/-1}.run>span:last-child{grid-column:2;grid-row:1}.run>span:nth-child(3){grid-column:2;grid-row:2;text-align:right}
 .run .track{grid-row:3}.graph .line{grid-column:1/-1}.graph>small{display:none}article,section{padding:14px 16px}
}
</style>
<main>
<header><b>MMD-PMX-MCP · ${pkg.version}</b><span>原创样例 &nbsp; / &nbsp; Swatch &nbsp; / &nbsp; 30 fps</span></header>
<h1>衣片运动检查</h1>
<p>移动椭球先穿过衣片，再退回起始位置。首尾两帧都没有交叉。点击色柱查看单帧，或选择材质对跳到峰值，再按播放循环查看该段。</p>
<section>
<div class="line"><h2>穿模发生在第 ${scan.firstContact} 至 ${scan.rows.findLast(r=>r.crossing).frame} 帧</h2><a href="motion.html">完整 3D 回放 ↗</a></div>
<div class="graph"><small>F ${scan.start} — ${scan.end}</small><div class="bars">${bars}</div><small>${scan.affectedFrames} / ${scan.frames} 帧</small><a href="motion.html#frame=${scan.worstFrame}">峰值 ${scan.peak} 对 ↗</a></div>
${events}
</section>
<div class="group">
<article><h2>衣片自动修复</h2><strong>${f(scan.total)} → ${fixed.total}</strong><p>累计交叉面片对。保护 ${fixed.protectedVertices} 个固定点，调整 ${fixed.changedVertices} 个顶点，修复后按原动作复查。</p>
<nav><a href="repair.html#event=1">同帧对比 ↗</a><a href="repair.csv" download>逐帧 CSV</a></nav></article>
<article><h2>布料柔体解算</h2><strong>${cloth.affectedFrames} 帧残留交叉</strong><p>从原始衣片独立解算 ${cloth.particles} 个粒子。${cloth.contactFrames} 帧有碰撞接触，橙点表示参与接触的顶点。</p>
<nav><a href="cloth.html#frame=24">查看布料 ↗</a><a href="cloth.csv" download>逐帧 CSV</a></nav></article>
<article><h2>保留前段运动</h2><strong>F ${segment.start}–${segment.end}</strong><p>先计算前 ${segment.prerollFrames} 帧，再输出 ${segment.frames} 帧。与完整解算的对应区间逐帧核对，所有统计一致。</p>
<nav><a href="segment.html">查看片段 ↗</a><a href="segment.csv" download>逐帧 CSV</a></nav></article>
</div>
<section class="assets">
<h2>在 MMD 中复查</h2>
<p>先加载 <a download href="Swatch.pmx">原始 PMX</a> 或 <a download href="Swatch-fixed.pmx">修复 PMX</a>，选中该模型再载入 <a download href="Swatch.vmd">原始 VMD</a>。查看柔体请配对使用 <a download href="Swatch-baked.pmx">烘焙 PMX</a> 与 <a download href="Swatch-baked.vmd">烘焙 VMD</a>。</p>
<p>轨道改名验证使用 <a download href="Alternate.vmd">失配动作</a>，将 Base 改为 Form，将 Pole 改为 Rail。共改 ${aligned.renamedKeys} 处，<a download href="Matched.vmd">修正动作</a> 的 ${inspection.motion.bones.matched} 条轨道都已匹配，文件与原始 VMD 逐字节一致。</p>
</section>
<footer><span>结果限于本样例的指定材质和帧区间。</span><nav><a href="motion.csv" download>检测 CSV</a><a href="results.json">计算记录</a></nav></footer>
</main></html>`;
}
