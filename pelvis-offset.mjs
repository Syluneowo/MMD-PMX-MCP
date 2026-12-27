import {Vector3} from 'three';

function closest(a,b){
  if(b&&a.excess<b.excess)[a,b]=[b,a];
  if(!a.excess)return new Vector3();
  // The tighter individual projection is a lower bound on the joint one.
  const point=a.center.clone().multiplyScalar(a.excess/a.distance);
  if(!b||point.distanceTo(b.center)<=b.reach)return point;

  const axis=b.center.clone().sub(a.center),d=axis.length();
  const sum=a.reach+b.reach,delta=a.reach-b.reach;
  if(d<=Math.abs(delta))return point; // coincident or nested balls
  axis.divideScalar(d);
  if(d>=sum){
    // Split the unavoidable gap equally, capped at each foot's starting
    // error. This also gives the unique contact point at external tangency.
    const gap=d-sum;
    const error=Math.max(gap-b.excess,Math.min(a.excess,gap/2));
    return a.center.clone().addScaledVector(axis,a.reach+error);
  }

  return circle(a.center,axis,d,sum,delta);
}

function circle(center,axis,d,sum,delta){
  // Both boundaries are active. On their circle choose the point nearest
  // the origin. Factor the radius for stability near either tangency.
  const ratio=delta/d,along=(d+sum*ratio)/2;
  const radius=Math.sqrt((sum-d)*(sum+d)*(1-ratio)*(1+ratio))/2;
  const radial=new Vector3().crossVectors(axis,center).cross(axis);
  if(!radial.lengthSq()){
    const up=Math.abs(axis.y)>.8?new Vector3(1,0,0):new Vector3(0,1,0);
    radial.copy(axis).multiplyScalar(axis.dot(up)).sub(up);
  }
  return center.clone().addScaledVector(axis,along).addScaledVector(radial.normalize(),-radius);
}

// A bent leg can be too close as well as too far from the desired anchor.
// The closest feasible translation is the origin, a single boundary
// projection, or the closest point on a pair of boundary spheres.
function innerStops(balls,point,limit){
  let best,error=Infinity,length=Infinity;
  function consider(candidate){
    if(!Number.isFinite(candidate.lengthSq()))return;
    candidate.clampLength(0,limit);
    const size=candidate.lengthSq();
    let cost=0;
    for(const {center,minReach,reach} of balls){
      const distance=candidate.distanceTo(center);
      cost+=Math.max(0,minReach-distance,distance-reach)**2;
    }
    if(cost<error-1e-24||Math.abs(cost-error)<=1e-24&&size<length){
      best=candidate;error=cost;length=size;
    }
  }
  consider(new Vector3());
  consider(point);
  const [a,b]=balls;
  for(const ball of balls){
    const {center,distance,minReach,reach}=ball;
    for(const r of [minReach,reach]){
      if(distance)consider(center.clone().multiplyScalar(1-r/distance));
      else{
        const other=ball===a?b:a;
        const direction=other?.distance?other.center.clone().normalize():new Vector3(0,1,0);
        consider(direction.clone().multiplyScalar(r));
        consider(direction.multiplyScalar(-r));
      }
    }
  }
  if(b){
    const axis=b.center.clone().sub(a.center),d=axis.length();
    if(d){
      axis.divideScalar(d);
      for(const ra of [a.minReach,a.reach])for(const rb of [b.minReach,b.reach]){
        const sum=ra+rb,delta=ra-rb;
        if(d<=sum&&d>=Math.abs(delta))consider(circle(a.center,axis,d,sum,delta));
      }
    }
  }
  return best;
}

export function pelvisOffset(constraints,limit){
  if(!Number.isFinite(limit)||limit<0)throw new RangeError('根骨骼偏移上限须为非负有限数。');
  if(constraints.length>2)throw new RangeError('根骨骼偏移最多支持两条腿。');
  // In offset space a reachable foot defines a ball around goal - hip.
  // Use a common unit so squared distances neither overflow nor underflow.
  let scale=0;
  const balls=constraints.map(({hip,goal,reach,minReach=0})=>{
    const center=new Vector3().subVectors(goal,hip);
    scale=Math.max(scale,minReach,Math.abs(center.x),Math.abs(center.y),Math.abs(center.z));
    if(!Number.isFinite(scale)||!Number.isFinite(reach)||reach<=0||!Number.isFinite(minReach)||minReach<0||minReach>reach)
      throw new RangeError('髋部与脚部目标坐标须有限，腿长须为正有限数，最短距离须在零与腿长之间。');
    return {center,reach,minReach};
  });
  if(!scale||!limit)return new Vector3();
  for(const ball of balls){
    const {center}=ball;
    center.set(center.x/scale,center.y/scale,center.z/scale);
    ball.distance=center.length();
    ball.reach/=scale;
    ball.minReach/=scale;
    ball.excess=Math.max(0,ball.distance-ball.reach);
  }
  // Every point between zero and the solution preserves the per-foot
  // error bounds by convexity, including when the motion limit is active.
  const point=closest(...balls).clampLength(0,limit/scale);
  if(balls.some(b=>b.minReach>0&&point.distanceTo(b.center)<b.minReach-1e-12))
    return innerStops(balls,point,limit/scale).multiplyScalar(scale);
  return point.multiplyScalar(scale);
}
