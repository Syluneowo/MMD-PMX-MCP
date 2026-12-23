// Five seconds of original motion for the generated Courier fixture.
export function courierMotion(){
  const bones=[],camera=[];
  const track=(name,axis,keys)=>{
    for(const [frame,deg] of keys){
      const a=deg*Math.PI/360;
      const quaternion=[0,0,0,Math.cos(a)];
      quaternion[axis]=Math.sin(a);
      bones.push({name,frame,position:[0,0,0],quaternion});
    }
  };
  track('左Arm0',2,[[0,-17],[13,-21],[22,3],[32,39],[39,45],[60,42],[83,46],[95,42],[104,46],[117,10],[126,-12],[134,-19],[149,-17]]);
  track('左Arm3',2,[[0,4],[15,7],[24,45],[34,85],[41,57],[52,96],[64,52],[76,95],[88,53],[100,92],[107,72],[121,38],[132,4],[138,0],[149,4]]);
  track('左Arm5',2,[[0,0],[30,0],[41,-10],[52,12],[64,-12],[76,12],[88,-12],[100,11],[114,0],[149,0]]);
  track('右Arm0',2,[[0,22],[21,19],[37,31],[72,24],[99,28],[125,15],[138,25],[149,22]]);
  track('頭',2,[[0,0],[14,-6],[35,8],[57,6],[89,10],[110,5],[128,-8],[141,1],[149,0]]);
  track('上半身',1,[[0,0],[16,9],[38,-12],[65,-6],[92,-10],[119,5],[138,0],[149,0]]);
  for(const [frame,y] of [[0,0],[15,-0.25],[32,0.32],[39,0.04],[61,0.19],[84,0.03],[104,0.2],[129,-0.22],[137,0.1],[149,0]])
    bones.push({name:'センター',frame,position:[0,y,0],quaternion:[0,0,0,1]});
  for(let frame=0;frame<=149;frame++){
    const t=frame/149;
    const zoom=Math.sin(Math.PI*t)**2;
    camera.push({frame,distance:-45+17.5*zoom,target:[0.55*zoom,10.1+4.2*zoom,0],
      rotationDegrees:[-3+4*zoom,-15*Math.cos(t*Math.PI),0],fov:30});
  }
  return {motion:{modelName:'Courier',bones},camera:{camera}};
}
