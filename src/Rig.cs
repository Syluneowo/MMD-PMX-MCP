using System;
using System.Linq;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using PEPlugin;
using PEPlugin.Pmx;
using PEPlugin.Pmd;
using PEPlugin.SDX;
using Map = System.Collections.Generic.Dictionary<string,object>;

namespace MmdPmx {
 public sealed partial class CodexPmxBridge {
    static void Check(bool valid,string reason) { if(!valid)throw new ArgumentException(reason); }
    static float Number(Map req,string field,float def,float lo,float hi) {
        if(!req.ContainsKey(field))return def;
        object input=req[field];
        Check(input is int || input is decimal || input is double || input is long || input is float,"Expected numeric "+field);
        float v=Convert.ToSingle(input,CultureInfo.InvariantCulture);
        Check(v>=lo && v<=hi,"Out of bounds: "+field);
        return v;
    }
    static int[] Indices(Map req,string field,int n) {
        var array=req.ContainsKey(field)?req[field] as IList:null;
        Check(array!=null && array.Count>0,"Missing "+field);
        var values=array.Cast<object>().Select(x=>x is int?(int)x:-1).ToArray();
        Check(values.Distinct().Count()==values.Length && values.All(i=>i>=0 && i<n),"Invalid or duplicate "+field);
        return values;
    }
    static V3 Vec(Map r,string field,float min=-100000,float max=100000) {
        var a=Vector(r,field,3,min,max);
        return new V3(a[0],a[1],a[2]);
    }
    static V3 Scale(V3 v,double s){return new V3((float)(v.X*s),(float)(v.Y*s),(float)(v.Z*s));}
    static V3 Sub(V3 a,V3 b){return new V3(a.X-b.X,a.Y-b.Y,a.Z-b.Z);}
    static V3 Add(V3 a,V3 b){return new V3(a.X+b.X,a.Y+b.Y,a.Z+b.Z);}
    static double Dot(V3 a,V3 b){return a.X*b.X+a.Y*b.Y+a.Z*b.Z;}
    static V3 Segment(IPXBone b) {
        if(b.ToBone!=null)return Sub(b.ToBone.Position,b.Position);
        return b.ToOffset ?? new V3();
    }
    int[] VertexSet(IPXPmx m,Map r) {
        int n=m.Vertex.Count;
        switch(r.S("scope")) {
        case "all": return Enumerable.Range(0,n).ToArray();
        case "indices":return Indices(r,"indices",n);
        case "range":
            int start=r.N("start"),count=r.N("count");
            Check(start>=0 && count>0 && start<=n-count,"Bad vertex range");
            return Enumerable.Range(start,count).ToArray();
        case "selected":
            var sel=api.View.PmxView.GetSelectedVertexIndices().Distinct().ToArray();
            Check(sel.Length>0 && sel.All(i=>i>=0 && i<n),"No valid vertex selection");
            return sel;
        case "materials":
            var set=new HashSet<IPXVertex>();
            foreach(int idx in Indices(r,"materials",m.Material.Count))
                foreach(var f in m.Material[idx].Faces) {set.Add(f.Vertex1);set.Add(f.Vertex2);set.Add(f.Vertex3);}
            return Enumerable.Range(0,n).Where(i=>set.Contains(m.Vertex[i])).ToArray();
        default:throw new ArgumentException("Choose an explicit vertex scope");
        }
    }
    static void Weights(IPXVertex v,IPXBone[] bones,float[] amounts,bool convert) {
        Check(!(v.SDEF||v.QDEF)||convert,"SDEF/QDEF vertex found. Set convertSpecial=true to convert selected vertices to BDEF explicitly.");
        float sum=amounts.Sum();
        Check(sum>1e-8f && bones.Length>=1 && bones.Length<=4 && amounts.Length==bones.Length,"Invalid weights");
        var b=new IPXBone[4];var w=new float[4];
        for(int k=0;k<bones.Length;k++) {b[k]=bones[k];w[k]=amounts[k]/sum;}
        v.SDEF=false;v.QDEF=false;
        v.Bone1=b[0];v.Bone2=b[1];v.Bone3=b[2];v.Bone4=b[3];
        v.Weight1=w[0];v.Weight2=w[1];v.Weight3=w[2];v.Weight4=w[3];
    }
    static void BindFixed(IPXPmx m,Map r,int[] ids,bool convert) {
        var list=r["influences"] as IList;
        Check(list!=null && list.Count>=1 && list.Count<=4,"Expected one to four influences");
        var bones=new List<IPXBone>();var weights=new List<float>();
        foreach(Map q in list) {
            int i=q.N("bone");
            Check(i>=0 && i<m.Bone.Count && !bones.Contains(m.Bone[i]),"Unknown or duplicate bone");
            var w=Number(q,"weight",-1,0,1e6f);Check(w>=0,"Missing weight");
            if(w>0){bones.Add(m.Bone[i]);weights.Add(w);}
        }
        var b=bones.ToArray();var a=weights.ToArray();
        foreach(int id in ids)Weights(m.Vertex[id],b,a,convert);
    }
    object EditWeights(IPXPmx m,Map r) {
        var edits=r.ContainsKey("rows")?r["rows"] as IList:null;
        if(edits!=null){
            var seen=new HashSet<int>();
            foreach(Map row in edits){
                int i=row.N("index"); Check(i>=0 && i<m.Vertex.Count && seen.Add(i),"Duplicate or missing vertex");
                BindFixed(m,row,new[]{i},r.Flag("convertSpecial"));
            }
            return new{vertices=seen.Count};
        }
        int[] ids=VertexSet(m,r);
        Check(ids.Length>0,"No vertices in scope");
        BindFixed(m,r,ids,r.Flag("convertSpecial"));return new{vertices=ids.Length};
    }
    // Smooth proximity to finite rest-pose bone segments. Keep the best four
    // candidates without sorting the full skeleton for each vertex.
    sealed class Edge {
        public IPXBone Bone; public V3 A,D; public double InvLength;
        public Edge(IPXBone b){
            Bone=b;A=b.Position;D=Segment(b);
            double l=Dot(D,D);InvLength=l<1e-12?0:1/l;
        }
        public double D2(V3 p) {
            double x=p.X-A.X,y=p.Y-A.Y,z=p.Z-A.Z;
            double t=Math.Max(0,Math.Min(1,(x*D.X+y*D.Y+z*D.Z)*InvLength));
            x-=D.X*t;y-=D.Y*t;z-=D.Z*t;
            return x*x+y*y+z*z;
        }
    }
    static int[] NewChain(IPXPmx m,Map r,int[] ids) {
        int parent=r.N("parent",-1),length=r.N("segments",4);
        Check(parent>=-1 && parent<m.Bone.Count && length>=1 && length<=128,"Invalid chain parent or size");
        var p=ids.Select(i=>m.Vertex[i].Position).ToArray();
        float cx=(p.Min(v=>v.X)+p.Max(v=>v.X))/2,cz=(p.Min(v=>v.Z)+p.Max(v=>v.Z))/2;
        var a=r.ContainsKey("from")?Vec(r,"from"):new V3(cx,p.Max(v=>v.Y),cz);
        var end=r.ContainsKey("to")?Vec(r,"to"):new V3(cx,p.Min(v=>v.Y),cz);
        var step=Scale(Sub(end,a),1.0/length);
        Check(Dot(step,step)>1e-8,"Zero-length chain. Set from and to.");
        string prefix=r.S("prefix","Chain");
        Check(prefix.Length>0 && prefix.Length<=30,"Invalid bone prefix");
        var builder=PEStaticBuilder.Pmx;
        var node=builder.Node(); node.Name=node.NameE=prefix;
        int first=m.Bone.Count;
        for(int i=0;i<length;i++){
            var b=builder.Bone();b.Name=b.NameE=prefix+"_"+(i+1).ToString("D2");
            Check(!m.Bone.Any(old=>old.Name==b.Name),"Duplicate generated bone name");
            b.Position=Add(a,Scale(step,i));b.ToOffset=step;
            b.Visible=b.Controllable=b.IsRotation=true;b.IsTranslation=i==0 && parent<0;
            b.Parent=i>0?m.Bone[first+i-1]:parent<0?null:m.Bone[parent];
            if(i>0)m.Bone[first+i-1].ToBone=b;
            m.Bone.Add(b);node.Items.Add(builder.BoneNodeItem(b));
        }
        m.Node.Add(node);
        return Enumerable.Range(first,length).ToArray();
    }
    object AutoBind(IPXPmx m,Map r) {
        int[] ids=VertexSet(m,r);
        Check(ids.Length>0,"No vertices to bind");
        int[] chosen=r.S("mode")=="chain"?NewChain(m,r,ids):Indices(r,"bones",m.Bone.Count);
        var edges=chosen.Select(i=>new Edge(m.Bone[i])).ToArray();
        int k=Math.Min(r.N("maxInfluences",2),edges.Length);
        Check(k>=1 && k<=4 && (long)ids.Length*edges.Length<=80000000L,"Split the request into smaller groups");
        double soft=Number(r,"softness",0.15f,0.0001f,1000);
        double power=Number(r,"power",3,1,8);
        var best=new double[k];var bones=new IPXBone[k];var amounts=new float[k];
        foreach(var index in ids) {
            var vertex=m.Vertex[index];var v=vertex.Position;
            for(int j=0;j<k;j++){best[j]=double.PositiveInfinity;bones[j]=null;}
            foreach(var edge in edges){
                double d=edge.D2(v);if(d>=best[k-1])continue;
                int insert=k-1;
                while(insert>0 && best[insert-1]>d){best[insert]=best[insert-1];bones[insert]=bones[insert-1];insert--;}
                best[insert]=d;bones[insert]=edge.Bone;
            }
            for(int j=0;j<k;j++)amounts[j]=(float)Math.Pow((best[0]+soft*soft)/(best[j]+soft*soft),power/2);
            Weights(vertex,bones,amounts,r.Flag("convertSpecial"));
        }
        return new{vertices=ids.Length,bones=chosen,maxInfluences=k,mode=r.S("mode")};
    }
    static void BodySettings(IPXBody b,Map opts) {
        b.Mass=Number(opts,"mass",b.Mass,0.00001f,100000);
        b.PositionDamping=Number(opts,"linearDamping",b.PositionDamping,0,1);
        b.RotationDamping=Number(opts,"angularDamping",b.RotationDamping,0,1);
        b.Restitution=Number(opts,"restitution",b.Restitution,0,1);
        b.Friction=Number(opts,"friction",b.Friction,0,1);
        if(opts.ContainsKey("mode")){
            switch(opts.S("mode")){
            case "static":b.Mode=BodyMode.Static;break;
            case "dynamic":b.Mode=BodyMode.Dynamic;break;
            case "follow":b.Mode=BodyMode.DynamicWithBone;break;
            default:throw new ArgumentException("Unknown body mode");
            }
        }
        if(opts.ContainsKey("group")){
            int g=opts.N("group");Check(g>=0 && g<=15,"Invalid collision group");b.Group=g;
        }
        if(opts.ContainsKey("ignoreGroups")){
            var groups=((IList)opts["ignoreGroups"]).Cast<int>().ToArray();
            Check(groups.All(g=>g>=0 && g<16),"Invalid collision mask");
            for(int i=0;i<16;i++)b.PassGroup[i]=groups.Contains(i);
        }
    }
    static void JointSettings(IPXJoint j,Map settings) {
        if(settings.ContainsKey("minDegrees"))j.Limit_AngleLow=Scale(Vec(settings,"minDegrees",-180,180),Math.PI/180);
        if(settings.ContainsKey("maxDegrees"))j.Limit_AngleHigh=Scale(Vec(settings,"maxDegrees",-180,180),Math.PI/180);
        if(settings.ContainsKey("minMove"))j.Limit_MoveLow=Vec(settings,"minMove");
        if(settings.ContainsKey("maxMove"))j.Limit_MoveHigh=Vec(settings,"maxMove");
        if(settings.ContainsKey("rotationSpring"))j.SpringConst_Rotate=Vec(settings,"rotationSpring",0,100000);
        if(settings.ContainsKey("positionSpring"))j.SpringConst_Move=Vec(settings,"positionSpring",0,100000);
        for(int i=0;i<3;i++){
            if(settings.ContainsKey("minDegrees")||settings.ContainsKey("maxDegrees"))
                Check(XYZ(j.Limit_AngleLow)[i]<=XYZ(j.Limit_AngleHigh)[i],"Minimum angle exceeds maximum");
            if(settings.ContainsKey("minMove")||settings.ContainsKey("maxMove"))
                Check(XYZ(j.Limit_MoveLow)[i]<=XYZ(j.Limit_MoveHigh)[i],"Minimum offset exceeds maximum");
        }
    }
    static object Rebuild(IPXPmx m,Map r) {
        int[] ids=Indices(r,"bones",m.Bone.Count);
        var set=new HashSet<IPXBone>(ids.Select(i=>m.Bone[i]));
        var targets=new Dictionary<IPXBone,IPXBody>();
        int made=0,linked=0,updated=0;
        var builder=PEStaticBuilder.Pmx;
        float radius=Number(r,"radius",0.15f,0.001f,1000);
        float angle=Number(r,"bendDegrees",20,0,180)*(float)(Math.PI/180);
        foreach(int i in ids){
            var bone=m.Bone[i];
            var existing=m.Body.Where(x=>x.Bone==bone).ToArray();
            Check(existing.Length<2,"Multiple bodies for bone "+i+". Choose unambiguous bones.");
            var b=existing.FirstOrDefault()??builder.Body();
            if(existing.Length==0){m.Body.Add(b);made++;b.Name=bone.Name;b.NameE=bone.NameE;}
            b.Bone=bone;
            bool anchor=bone.Parent==null || !set.Contains(bone.Parent);
            b.Mode=anchor?BodyMode.Static:BodyMode.Dynamic;
            var dir=Segment(bone); double len=Math.Sqrt(Dot(dir,dir));
            bool sphere=len<=2*radius+0.001;
            b.BoxKind=sphere?BodyBoxKind.Sphere:BodyBoxKind.Capsule;
            b.BoxSize=new V3(radius,sphere?0:(float)len-2*radius,0);
            b.Position=Add(bone.Position,Scale(dir,0.5));
            // Fit the capsule's local Y axis to the bone using a Z then X rotation.
            if(dir.Y<0)dir=Scale(dir,-1);
            b.Rotation=sphere?new V3():new V3((float)Math.Atan2(dir.Z,dir.Y),0,
                 (float)-Math.Atan2(dir.X,Math.Sqrt(dir.Y*dir.Y+dir.Z*dir.Z)));
            b.Mass=1;b.PositionDamping=0.5f;b.RotationDamping=0.7f;b.Restitution=0;b.Friction=0.4f;
            b.Group=r.N("group",1);Check(b.Group>=0 && b.Group<16,"Invalid group");
            for(int g=0;g<16;g++)b.PassGroup[g]=g==b.Group;
            if(r.ContainsKey("body"))BodySettings(b,(Map)r["body"]);
            if(anchor)b.Mode=BodyMode.Static;
            targets.Add(bone,b);
        }
        foreach(int i in ids){
            var b=m.Bone[i]; if(b.Parent==null||!targets.ContainsKey(b.Parent))continue;
            var a=targets[b.Parent];var c=targets[b];
            var pairs=m.Joint.Where(x=>(x.BodyA==a && x.BodyB==c)||(x.BodyB==a && x.BodyA==c)).ToArray();
            Check(pairs.Length<=1,"Multiple constraints connect the same bodies");
            var j=pairs.FirstOrDefault()??builder.Joint();
            if(pairs.Length==0){m.Joint.Add(j);linked++;j.Name=b.Name;j.NameE=b.NameE;}
            else updated++;
            j.Kind=JointKind.Sp6DOF;j.BodyA=a;j.BodyB=c;j.Position=b.Position;j.Rotation=new V3();
            j.Limit_MoveLow=new V3();j.Limit_MoveHigh=new V3();
            j.Limit_AngleLow=new V3(-angle,-angle,-angle);j.Limit_AngleHigh=new V3(angle,angle,angle);
            j.SpringConst_Rotate=new V3();j.SpringConst_Move=new V3();
            if(r.ContainsKey("joint"))JointSettings(j,(Map)r["joint"]);
        }
        return new{createdBodies=made,refittedBodies=ids.Length-made,createdJoints=linked,refittedJoints=updated,
            bodies=ids.Select(i=>m.Body.IndexOf(targets[m.Bone[i]])).ToArray()};
    }
    static object BatchPhysics(IPXPmx m,Map r){
        int bodies=0,joints=0;
        if(r.ContainsKey("body")){
            foreach(int i in Indices(r,"bodies",m.Body.Count)){BodySettings(m.Body[i],(Map)r["body"]);bodies++;}
        }
        if(r.ContainsKey("joint")){
            foreach(int i in Indices(r,"joints",m.Joint.Count)){JointSettings(m.Joint[i],(Map)r["joint"]);joints++;}
        }
        Check(bodies+joints>0,"No physics targets");
        return new{bodies=bodies,joints=joints};
    }
    object PlannedEdit(Map r,IPXPmx m,string rev){
        object plan;
        switch(r.S("op")){
          case "batch":plan=BatchEdit(m,r);break;
          case "weights":plan=EditWeights(m,r);break;
          case "bind":plan=AutoBind(m,r);break;
          case "rigid":plan=Rebuild(m,r);break;
          case "physics":plan=BatchPhysics(m,r);break;
          default:throw new ArgumentException("Invalid operation");
        }
        bool different=Revision(m)!=rev;
        if(!r.Flag("apply")|| !different)return new{applied=false,changed=different,revision=rev,plan=plan,projected=Counts(m)};
        int before=api.Form.UndoCount;
        api.Pmx.Update(m);lastEdit=null;
        undoLevel=api.Form.UndoCount>before?api.Form.UndoCount:-1;
        RefreshView();m=api.Pmx.GetCurrentState();lastEdit=Revision(m);
        return new{applied=true,revision=lastEdit,plan=plan,model=Summary(m,lastEdit)};
    }
 }
}
