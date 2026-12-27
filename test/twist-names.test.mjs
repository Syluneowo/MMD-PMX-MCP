import test from 'node:test';
import assert from 'node:assert/strict';
import {twistRole} from '../twist-names.mjs';

test('map MMD and Chinese twist names to the segment that rotates',()=>{
  for(const [side,tag] of [['left','左'],['right','右']]){
    for(const [label,segment,number] of [
      ['腕捩','UpperArm',null],['腕捻１','UpperArm',1],['上腕ねじり','UpperArm',null],
      ['大臂扭转０','UpperArm',0],['上臂扭轉2','UpperArm',2],
      ['手捩','LowerArm',null],['手首捩り３','LowerArm',3],['前腕ﾈｼﾞ','LowerArm',null],
      ['手腕扭转','LowerArm',null],['小臂扭转２','LowerArm',2],
      ['大腿捩','UpperLeg',null],['足捩２','UpperLeg',2],['太ももツイスト','UpperLeg',null],
      ['小腿扭转','LowerLeg',null],['ひざ捩１','LowerLeg',1]
    ])assert.deepEqual(twistRole(tag+label),{side,segment,number},tag+label);
  }
});

test('normalize rig prefixes and side markers on either side of a twist number',()=>{
  for(const [name,side,segment,number] of [
    ['Armature|Hero:mixamorig1:LeftUpperArmTwist','left','UpperArm',null],
    ['mixamorigRightForeArmRoll','right','LowerArm',null],
    ['mixamorig:LeftUpLegTwist02','left','UpperLeg',2],
    ['mixamorig:RightLegRoll','right','LowerLeg',null],
    ['Bip001 L ForearmTwist1','left','LowerArm',1],
    ['Bip01 R ForeTwist','right','LowerArm',null],
    ['Bip01 LUpArmTwist02','left','UpperArm',2],
    ['ValveBiped.Bip01_R_ThighTwist','right','UpperLeg',null],
    ['J_Bip_L_LowerArmTwist','left','LowerArm',null],
    ['DEF-upper_arm_twist.01.L','left','UpperArm',1],
    ['DEF-forearm_roll.R.003','right','LowerArm',3],
    ['upperarm_twist_01_l','left','UpperArm',1],
    ['ArmRoll.R','right','UpperArm',null],
    ['Twist02_ForeArm.L','left','LowerArm',2],
    ['LeftWristTwist','left','LowerArm',null],
    ['RightCalfTwist','right','LowerLeg',null],
    ['Ｓｈｉｎ　Ｒｏｌｌ（Ｌ）','left','LowerLeg',null],
    ['lupperarmtwist','left','UpperArm',null],
    ['lowerarmtwistr','right','LowerArm',null],
    ['twistlowerarmr','right','LowerArm',null],
    ['twistlegl','left','LowerLeg',null],
    ['Rig:L:UpperArmTwist','left','UpperArm',null],
    ['ForeArmRoll:R','right','LowerArm',null]
  ])assert.deepEqual(twistRole(name),{side,segment,number},name);
});

test('keep missing side, segment, and ordinal unknown without inferring them from spelling',()=>{
  for(const [name,side,segment,number] of [
    ['Twist',null,null,null],['Twist.L.001','left',null,1],['右捩２','right',null,2],
    ['腕捩２',null,'UpperArm',2],['手捩',null,'LowerArm',null],
    ['UpperArmTwist',null,'UpperArm',null],['ForeArmRoll',null,'LowerArm',null],
    ['LowerArmRoll',null,'LowerArm',null],['LegTwist0',null,'LowerLeg',0],
    ['LowerLegTwist',null,'LowerLeg',null]
  ])assert.deepEqual(twistRole(name),{side,segment,number},name);
});

test('reject ordinary bones, ambiguous sides, controls, and unrelated roll names',()=>{
  for(const name of [
    null,undefined,0,{},'','L','右腕','手首','左腕補助','左上臂','右足ＩＫ','足IK親',
    'LeftArm','LeftForeArm1','RightHand','DEF-upper_arm.L.001','Bip01 R Thigh',
    '左腕捩ＩＫ','IK:LeftArmTwist','IK_R_ForearmRoll','HandIKTwist.L','rightthightwist_fk',
    'IK:L:ArmTwist','ＩＫ：Hero:LeftArmTwist','ctrl:Rig:RightForearmRoll',
    'LeftArmTwist_R','左手捩右','L_R_UpperArmTwist','RightTwist.L','左ArmTwist.R.002',
    'L:R:ArmTwist','Left:Hero:RightArmTwist','upper_arm_twist_01.L.002',
    'ArmTwistEnd.L','ArmTwistHelper','LeftTwistArmTwist','TwistArmLeg','ArmTwistCalf',
    'Twist1Arm2','Twist9007199254740992','HairTwist.L','FootRoll.R','CameraRoll',
    'Roll','Roll.L','Scroll','Controller','Twisted','LeftForearmTweak'
  ])assert.equal(twistRole(name),null,String(name));
});
