// Match whole bone names. A suffix can identify a different bone in the
// same chain (腕 vs 腕捩, 足 vs 足首 vs 足ＩＫ) and must survive normalization.
function aliases(groups){
  const result=new Map();
  for(const [role,labels] of Object.entries(groups))
    for(const label of labels.split(' '))result.set(label,role);
  return result;
}
const central=aliases({
  root:'root rootbone motherbone 全ての親 すべての親 全親 全亲 全父 全父骨 根骨 根骨骼 ルート',
  center:'center centre センター センタ 中心 中心骨 中心点',
  groove:'groove グルーブ グルーヴ',
  hips:'hips hip pelvis lowerbody 下半身 下身 骨盤 骨盆 臀部',
  spine:'spine spine01 upperbody upperbody1 上半身 上半身1 上身 脊柱 脊椎',
  chest:'chest spine1 spine02 upperbody2 上半身2 上身2 胸 胸部 胸椎',
  upperChest:'upperchest spine2 spine03 upperbody3 上半身3 上身3 上胸 上胸部',
  neck:'neck neck01 首 頸 頸部 颈 颈部 脖子',
  head:'head 頭 頭部 头 头部',
  eyes:'eyes botheyes 両目 両眼 两目 双眼 雙眼',
  jaw:'jaw lowerjaw 顎 あご 下顎 下颌 下巴'
});
const sided=aliases({
  Eye:'eye eyeball 目 眼 眼睛 眼球',
  Shoulder:'shoulder clavicle collar collarbone 肩 肩膀 鎖骨 锁骨',
  UpperArm:'upperarm arm 上腕 腕 上臂 大臂 手臂 臂',
  LowerArm:'lowerarm forearm elbow 前腕 ひじ ヒジ 肘 小臂 前臂 手肘',
  Hand:'hand wrist 手首 手 手腕',
  UpperLeg:'upperleg upleg thigh 足 太もも もも 腿 大腿 上腿',
  LowerLeg:'lowerleg leg knee calf shin ひざ ヒザ 膝 膝盖 膝蓋 小腿',
  Foot:'foot ankle 足首 脚 腳 脚踝 腳踝 足踝 踝',
  Toes:'toes toe toebase ball つま先 つまさき 爪先 脚趾 腳趾 足趾 脚尖 腳尖'
});

// MMD thumbs are numbered 0..2. Mixamo, Blender and the other MMD fingers
// use 1..3. Use the VRM 1.0 thumb joint names to keep all three distinct.
const bipedOnly=new Map([['toe0','Toes']]);
for(const [digit,finger,english,cjk] of [
  [0,'Thumb','thumb','親指 拇指 大拇指'],
  [1,'Index','index findex','人指 人差指 人差し指 人指し指 食指'],
  [2,'Middle','middle fmiddle','中指'],
  [3,'Ring','ring fring','薬指 无名指 無名指'],
  [4,'Little','little pinky fpinky flittle','小指']
]){
  const joints=digit===0?['Metacarpal','Proximal','Distal']:['Proximal','Intermediate','Distal'];
  joints.forEach((joint,i)=>{
    const role=finger+joint;
    for(const base of english.split(' ')){
      sided.set(base+joint.toLowerCase(),role);
      for(const number of [String(i+1),'0'+(i+1)]){
        sided.set(base+number,role);
        sided.set('hand'+base+number,role);
      }
    }
    for(const base of cjk.split(' '))sided.set(base+(digit===0?i:i+1),role);
    bipedOnly.set('finger'+digit+(i||''),role);
  });
}

const sides=new Map([['左','left'],['l','left'],['left','left'],['右','right'],['r','right'],['right','right']]);

function parse(name){
  const text=typeof name==='string'?name.normalize('NFKC').trim():'';
  // Maya paths and namespaces, Mixamo, 3ds Max Biped, VRoid and Blender.
  let leaf=text.slice(Math.max(text.lastIndexOf('|'),text.lastIndexOf('/'))+1);
  if(leaf.includes(':')){
    const path=leaf.split(':');
    leaf=path.pop();
    if(sides.has(leaf.toLowerCase()))leaf=path.pop()+' '+leaf;
    // Keep functional markers even when a colon doubles as a separator.
    const marker=path.at(-1)?.toLowerCase();
    if(sides.has(marker)||/^(ik|fk|twist|helper|ctrl|aux|mch|org)$/.test(marker))leaf=marker+' '+leaf;
  }
  leaf=leaf.replace(/[\s_.\-()[\]]+/gu,' ').trim();
  const biped=/^(?:valvebiped )?bip\d+/i.test(leaf);
  const label=leaf.replace(/^(?:mixamorig\d*|(?:valvebiped )?bip\d+|j bip (?:c )?|def |armature )/i,'').trim();
  const compact=label.toLowerCase().replaceAll(' ','');
  let prefix=/^(左|右|left|right|l|r)/.exec(compact)?.[0];
  let suffix=/(左|右|left|right|l|r)$/.exec(compact)?.[0];
  // Do not turn "root", "lowerarm" or "shoulder" into sided bones.
  if(prefix==='l'||prefix==='r'){
    if(!/^[lrLR](?: |[A-Z][a-z]|[^\x00-\x7f])/.test(label)&&!sided.has(compact.slice(1)))prefix=null;
  }
  if(suffix&&suffix!=='左'&&suffix!=='右'){
    if(label.at(-suffix.length-1)!==' '&&!/[a-z0-9\u0080-\uFFFF](?:Left|Right|L|R)$/.test(label)
      &&!sided.has(compact.slice(0,-suffix.length)))suffix=null;
  }
  // Blender duplicates (arm.L.001) and controls (IK_R_foot) keep the
  // extra tokens. Only move an unambiguous, delimited side marker.
  if(!prefix&&!suffix&&label.includes(' ')){
    const parts=label.toLowerCase().split(' '),markers=parts.filter(p=>sides.has(p));
    if(markers.length===1){
      const [tag]=markers;
      return {core:parts.filter(p=>p!==tag).join(''),side:sides.get(tag),biped};
    }
  }
  // Retain conflicting tags verbatim so an ambiguous name cannot acquire a role.
  if(!!prefix===!!suffix||sides.has(compact))return {core:compact,side:null,biped};
  const core=prefix?compact.slice(prefix.length):compact.slice(0,-suffix.length);
  return {core,side:sides.get(prefix||suffix),biped};
}

export function normalizeBone(name){
  const {core,side}=parse(name);
  return (side??'')+core;
}

export function boneSide(name){
  return parse(name).side;
}

export function boneRole(name){
  const {core,side,biped}=parse(name);
  if(!side)return central.get(core)??null;
  const role=sided.get(core)??(biped?bipedOnly.get(core):null);
  return role?side+role:null;
}

export function isAuxiliaryBone(name){
  const {core}=parse(name);
  return /捩|捻|ねじ|ネジ|扭|補助|補正|辅助|輔助|キャンセル|末端|先端|ダミー/.test(core)
    ||/twist|helper|dummy|auxiliary|control|offset|cancel|adjust|pole|effector/.test(core)
    ||/^(?:ik|fk|mch|jadj|ctrl|aux)|(?:ik|fk|ctrl|aux|roll|target|tip|endsite)\d*$/.test(core)
    ||/^(?:肩[pc]|(?:足|足首|ひざ|膝|leg|knee|ankle|foot)d|足先ex|.*ik(?:親|parent))$/.test(core)
    ||/^hand(?:thumb|index|middle|ring|pinky|little)4$/.test(core)
    ||(core.endsWith('先')&&!sided.has(core))
    ||(core.endsWith('end')&&(central.has(core.slice(0,-3))||sided.has(core.slice(0,-3))))
    ||(typeof name==='string'&&/(?:^|[ _.:|-])(?:org|end)(?:$|[ _.-])/i.test(name));
}
