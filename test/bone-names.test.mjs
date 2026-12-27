import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeBone,boneRole,boneSide,isAuxiliaryBone} from '../bone-names.mjs';

test('strip rig namespaces and normalize case, width, separators and side tags',()=>{
  for(const name of [
    '  Ｍｉｘａｍｏｒｉｇ：Ｌｅｆｔ　Ｕｐｐｅｒ　Ａｒｍ ',
    'Armature|Hero:mixamorig1:LeftUpperArm','mixamorigLeftUpperArm','Bip001 L UpperArm',
    'ValveBiped.Bip01_L_UpperArm','J_Bip_L_UpperArm','DEF-upper_arm.L','upper_arm (Left)',
    'Upper Arm Left','UpperArmLeft','upperarmleft','upperArmL','LUpperArm','lupperarm',
    'L:UpperArm','UpperArm:L','UpperArm左','左 Upper Arm','UpperArm［Ｌ］'
  ]){
    assert.equal(normalizeBone(name),'leftupperarm',name);
    assert.equal(boneSide(name),'left',name);
    assert.equal(boneRole(name),'leftUpperArm',name);
  }
  assert.equal(normalizeBone(' Ｒ－手 首 '),'right手首');
  assert.equal(normalizeBone('手首.右'),'right手首');
  assert.equal(normalizeBone('ｾﾝﾀｰ'),'センター');
  assert.equal(normalizeBone('J_Bip_C_Hips'),'hips');
  assert.equal(normalizeBone('Rig:Ribbon.03_R'),'rightribbon03');
  assert.equal(normalizeBone('左足ＩＫ'),'left足ik');
  assert.equal(normalizeBone('右親指０'),'right親指0');
  assert.equal(normalizeBone('左Arm3'),'leftarm3');
  assert.equal(normalizeBone('DEF-upper_arm.L.001'),'leftupperarm001');
  assert.equal(boneSide('IK_R_foot'),'right');
  assert.equal(boneSide('J_Adj_L_Face'),'left');
});

test('distinguish MMD controllers and torso levels from pelvis to upper chest',()=>{
  const samples={
    root:['Root','全ての親','全亲'],center:['センター','Center','中心'],groove:['グルーブ','Groove'],
    hips:['下半身','mixamorig:Hips','Bip001 Pelvis','J_Bip_C_Hips','骨盆'],
    spine:['上半身','Spine','Bip01 Spine','脊柱','spine_01'],
    chest:['上半身２','Spine1','J_Bip_C_Chest','胸部','spine_02'],
    upperChest:['上半身3','mixamorig:Spine2','J_Bip_C_UpperChest','上胸','spine_03'],
    neck:['Bip001 Neck','首','颈部'],head:['Head','頭','头部'],
    eyes:['Both Eyes','両目','双眼'],jaw:['Jaw','顎','下巴']
  };
  for(const [role,names] of Object.entries(samples))for(const name of names){
    assert.equal(boneRole(name),role,name);
    assert.equal(boneSide(name),null,name);
    assert.equal(isAuxiliaryBone(name),false,name);
  }
});

test('match both sides across Mixamo, MMD, Chinese, VRM, Biped and Blender names',()=>{
  const limbs=[
    ['Eye','Eye','目','眼睛','Eye','eye'],
    ['Shoulder','Shoulder','肩','锁骨','Clavicle','shoulder'],
    ['UpperArm','Arm','腕','大臂','UpperArm','upper_arm'],
    ['LowerArm','ForeArm','ひじ','小臂','Forearm','forearm'],
    ['Hand','Hand','手首','手腕','Hand','hand'],
    ['UpperLeg','UpLeg','足','大腿','Thigh','thigh'],
    ['LowerLeg','Leg','ひざ','膝盖','Calf','shin'],
    ['Foot','Foot','足首','脚踝','Foot','foot'],
    ['Toes','ToeBase','つま先','脚趾','Toe','toe']
  ];
  for(const [side,en,cjk,tag] of [['left','Left','左','L'],['right','Right','右','R']]){
    assert.equal(boneRole('Bip001 '+tag+' Toe0'),side+'Toes');
    for(const [role,mixamo,mmd,cn,biped,blender] of limbs){
      for(const name of ['mixamorig:'+en+mixamo,cjk+mmd,cjk+cn,'J_Bip_'+tag+'_'+role,
        'Bip001 '+tag+' '+biped,'DEF-'+blender+'.'+tag,side+role]){
        assert.equal(boneRole(name),side+role,name);
        assert.equal(boneSide(name),side,name);
        assert.equal(isAuxiliaryBone(name),false,name);
      }
    }
  }
});

test('keep all thirty finger roles distinct across numbering conventions',()=>{
  const roles=new Set();
  for(const [side,en,cjk,tag] of [['left','Left','左','L'],['right','Right','右','R']]){
    for(const [digit,role,jp,mixamo,blender] of [
      [0,'Thumb','親指','Thumb','thumb'],[1,'Index','人指','Index','f_index'],
      [2,'Middle','中指','Middle','f_middle'],[3,'Ring','薬指','Ring','f_ring'],
      [4,'Little','小指','Pinky','f_pinky']
    ]){
      const joints=digit===0?['Metacarpal','Proximal','Distal']:['Proximal','Intermediate','Distal'];
      for(let i=0;i<3;i++){
        const expected=side+role+joints[i];
        roles.add(expected);
        const names=[expected,cjk+jp+'０１２３'[digit===0?i:i+1],
          'mixamorig:'+en+'Hand'+mixamo+(i+1),'J_Bip_'+tag+'_'+role+(i+1),
          'Bip001 '+tag+' Finger'+digit+(i||''),'DEF-'+blender+'.0'+(i+1)+'.'+tag];
        for(const name of names){
          assert.equal(boneRole(name),expected,name);
          assert.equal(isAuxiliaryBone(name),false,name);
        }
      }
    }
  }
  assert.equal(roles.size,30);
  assert.equal(boneRole('右人差し指２'),'rightIndexIntermediate');
  assert.equal(boneRole('左无名指3'),'leftRingDistal');
  assert.equal(boneRole('左拇指0'),'leftThumbMetacarpal');
});

test('IK, twist, helper, duplicate and end names do not inherit a primary role',()=>{
  for(const name of [
    '左足ＩＫ','足IK親','右つま先IK','IK:LeftArm','LeftHandIK','foot_ik.L','左腕捩','右手捩２',
    '左腕捻','右上臂扭转','Bip001 R ForearmTwist1','upperarm_twist_01_l','ArmRoll.R','左肩P',
    '右肩Ｃ','左足Ｄ','左ひざD','右足首D','右足先EX','腰キャンセル左','左腕補助','右手辅助',
    'MCH-upper_arm.L','ORG-thigh.R','J_Adj_L_Face','LeftLegHelper','Hand.End.L',
    'HeadEnd','LeftToe_End','右親指先','頭先','左手末端','IK_R_foot','LeftFootIKParent',
    'mixamorig:RightHandIndex4','右腕補正'
  ]){
    assert.equal(boneRole(name),null,name);
    assert.equal(isAuxiliaryBone(name),true,name);
  }
  assert.notEqual(normalizeBone('左腕'),normalizeBone('左腕捩'));
  assert.notEqual(normalizeBone('左足'),normalizeBone('左足ＩＫ'));
  assert.notEqual(normalizeBone('左親指１'),normalizeBone('左親指２'));
});

test('leave unrelated, ambiguous, incomplete and unqualified labels unassigned',()=>{
  for(const name of [null,undefined,0,'','  ','右','L','Right','Bip001','Arm','Forearm','Leg',
    'lowerarm','shoulder','light','bright','Hair','LeftArm_R','左腕右','RightHand.L','R_L_Arm',
    '手首','左Arm0','右Leg6','LeftArm.001','DEF-upper_arm.L.001','leftHandIndex4',
    'Index.L','左小指','右親指３','L_Finger1','L_Toe0','Spine99','spine.005','根元補正','RootMotion']){
    assert.equal(boneRole(name),null,String(name));
  }
  for(const name of ['lowerarm','shoulder','root','light','bright','Hair','左腕右','LeftArm_R','RightHand.L']){
    assert.equal(boneSide(name),null,name);
  }
  for(const name of ['Hair.L','右Arm3','Friend','Origin','mixamorig:LeftLeg'])assert.equal(isAuxiliaryBone(name),false,name);
  assert.equal(boneSide('右Arm3'),'right');
  assert.equal(boneSide('Hair.L'),'left');
});
