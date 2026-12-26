using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using PEPlugin.Pmx;
using PEPlugin.SDX;
using Map = System.Collections.Generic.Dictionary<string,object>;

namespace MmdPmx {
 public sealed partial class CodexPmxBridge {
    // All edits operate on the detached SDK state. PlannedEdit calls Update once,
    // only after every row succeeds, and tracks a single undo level.
    static string TextureName(Map changes,string key) {
        var value=CheckedText(changes,key,240);
        if(value=="")return value;
        Check(!Path.IsPathRooted(value) && value.IndexOf(':')<0 &&
            value.Split('\\','/').All(s=>s.Length>0 && s!="." && s!=".." &&
                !s.EndsWith(".") && !s.EndsWith(" ") && s.IndexOfAny(Path.GetInvalidFileNameChars())<0),
            "Invalid relative texture path");
        Check(new[]{".png",".bmp",".jpg",".jpeg",".tga",".dds",".spa",".sph"}.Contains(Path.GetExtension(value).ToLowerInvariant()),
            "Unsupported texture type");
        return value;
    }
    static Map Fields(IPXPmx m,string section,int i,Map changes) {
        var fields=new Map();
        switch(section) {
        case "model":
            var s=m.ModelInfo;
            fields["name"]=s.ModelName;fields["nameEn"]=s.ModelNameE;
            fields["comment"]=s.Comment;fields["commentEn"]=s.CommentE;break;
        case "materials":
            var a=m.Material[i];
            fields["name"]=a.Name;fields["nameEn"]=a.NameE;
            fields["diffuse"]=RGBA(a.Diffuse);fields["alpha"]=a.Diffuse.W;
            fields["edge"]=a.Edge;fields["doubleSided"]=a.BothDraw;
            fields["texture"]=a.Tex;fields["sphere"]=a.Sphere;fields["toon"]=a.Toon;break;
        case "bones":
            var b=m.Bone[i];
            fields["name"]=b.Name;fields["nameEn"]=b.NameE;fields["visible"]=b.Visible;break;
        case "morphs":
            fields["name"]=m.Morph[i].Name;fields["nameEn"]=m.Morph[i].NameE;break;
        default:throw new ArgumentException("Invalid batch section");
        }
        Check(changes.Keys.All(fields.ContainsKey),"Unsupported field for "+section);
        return changes.Keys.ToDictionary(key=>key,key=>fields[key]);
    }
    static object BatchEdit(IPXPmx m,Map r) {
        var edits=r["edits"] as IList;
        Check(edits!=null && edits.Count>0 && edits.Count<=100,"Expected 1 to 100 edits");
        var targets=new HashSet<string>();
        var plan=new List<object>();
        foreach(Map row in edits) {
            string section=row.S("section");
            Check(row.ContainsKey("index")!=(section=="model"),"Specify index except for model");
            int i=row.N("index",0);
            Check(i>=0 && i<Count(m,section),"Index out of range: "+section+" "+i);
            Check(targets.Add(section+"/"+i),"Duplicate target");
            var changes=row["changes"] as Map;
            Check(changes!=null && changes.Count>0,"Empty edit");
            var before=Fields(m,section,i,changes);
            Patch(m,changes,section,i);
            plan.Add(new{section=section,index=i,before=before,after=Fields(m,section,i,changes)});
        }
        return plan;
    }

    // Keep reports bounded even for a mesh with hundreds of thousands of bad vertices.
    sealed class Finding {
        public string section;
        public string severity;
        public int count;
        public List<int> examples=new List<int>();
    }
    sealed class Report : Dictionary<string,Finding> {
        public void AddIssue(string code,string section,int index,string severity="error") {
            Finding item;
            if(!TryGetValue(code,out item))this[code]=item=new Finding{section=section,severity=severity};
            item.count++;
            if(item.examples.Count<8)item.examples.Add(index);
        }
    }
    static bool Finite(float x) {return !Single.IsNaN(x) && !Single.IsInfinity(x);}
    static bool Finite(V3 v) {return Finite(v.X) && Finite(v.Y) && Finite(v.Z);}
    static bool Flat(V3 a,V3 b,V3 c) {
        double x=b.X-a.X,y=b.Y-a.Y,z=b.Z-a.Z,u=c.X-a.X,v=c.Y-a.Y,w=c.Z-a.Z;
        return y*w==z*v && z*u==x*w && x*v==y*u;
    }
    static void CheckNames(Report report,string section,IEnumerable<string> names) {
        int i=0;
        var seen=new HashSet<string>(StringComparer.Ordinal);
        foreach(string name in names) {
            if(String.IsNullOrWhiteSpace(name))report.AddIssue(section+"EmptyName",section,i,"warning");
            else if(!seen.Add(name))report.AddIssue(section+"DuplicateName",section,i,"warning");
            i++;
        }
    }
    static void CheckParents(IPXPmx m,Report report,Dictionary<IPXBone,int> bones) {
        var parents=new int[m.Bone.Count];
        var state=new byte[parents.Length];
        for(int i=0;i<parents.Length;i++) {
            var p=m.Bone[i].Parent;
            if(p==null)parents[i]=-1;
            else if(!bones.TryGetValue(p,out parents[i])) {
                parents[i]=-1;report.AddIssue("missingParent","bones",i);
            }
        }
        // Walk each parent link at most twice. Long chains do not consume call stack.
        for(int i=0;i<parents.Length;i++) {
            int j=i;
            while(j>=0 && state[j]==0){state[j]=1;j=parents[j];}
            if(j>=0 && state[j]==1) {
                int k=j;
                do {report.AddIssue("parentCycle","bones",k);k=parents[k];}while(k!=j);
            }
            for(j=i;j>=0 && state[j]==1;j=parents[j])state[j]=2;
        }
    }
    static object Geometry(IPXPmx m) {
        var findings=new Report();
        var bones=new Dictionary<IPXBone,int>();
        for(int i=0;i<m.Bone.Count;i++)bones[m.Bone[i]]=i;
        CheckParents(m,findings,bones);
        CheckNames(findings,"bones",m.Bone.Select(b=>b.Name));
        CheckNames(findings,"morphs",m.Morph.Select(b=>b.Name));
        var bodies=new HashSet<IPXBody>(m.Body);
        for(int i=0;i<m.Joint.Count;i++) {
            var j=m.Joint[i];
            if(!bodies.Contains(j.BodyA) || !bodies.Contains(j.BodyB) || j.BodyA==j.BodyB)
                findings.AddIssue("invalidJointBodies","joints",i);
        }
        var unused=new HashSet<IPXVertex>(m.Vertex);
        var verts=new HashSet<IPXVertex>(unused);
        int face=0;
        foreach(var mat in m.Material)foreach(var f in mat.Faces) {
            var a=f.Vertex1;var b=f.Vertex2;var c=f.Vertex3;
            if(!verts.Contains(a) || !verts.Contains(b) || !verts.Contains(c))
                findings.AddIssue("missingVertex","triangles",face);
            else if(Flat(a.Position,b.Position,c.Position))
                findings.AddIssue("zeroArea","triangles",face,"warning");
            unused.Remove(a);unused.Remove(b);unused.Remove(c);
            face++;
        }
        var low=new double[3];var high=new double[3];
        bool bounds=false;
        var links=new IPXBone[4];var weights=new float[4];
        for(int i=0;i<m.Vertex.Count;i++) {
            var v=m.Vertex[i];
            if(unused.Contains(v))findings.AddIssue("unusedVertex","vertices",i,"warning");
            if(!Finite(v.Position))findings.AddIssue("invalidPosition","vertices",i);
            else {
                var p=XYZ(v.Position);
                for(int k=0;k<3;k++) {
                    if(!bounds || p[k]<low[k])low[k]=p[k];
                    if(!bounds || p[k]>high[k])high[k]=p[k];
                }
                bounds=true;
            }
            if(!Finite(v.Normal) || Dot(v.Normal,v.Normal)<1e-12)findings.AddIssue("invalidNormal","vertices",i);
            if(!Finite(v.UV.X) || !Finite(v.UV.Y))findings.AddIssue("invalidUV","vertices",i);
            links[0]=v.Bone1;links[1]=v.Bone2;links[2]=v.Bone3;links[3]=v.Bone4;
            weights[0]=v.Weight1;weights[1]=v.Weight2;weights[2]=v.Weight3;weights[3]=v.Weight4;
            double total=0;bool invalid=false,missing=false,duplicate=false;
            for(int k=0;k<4;k++) {
                float w=weights[k];total+=w;
                if(!Finite(w) || w<0 || w>1)invalid=true;
                if(w<=0)continue;
                if(links[k]==null || !bones.ContainsKey(links[k]))missing=true;
                else for(int j=0;j<k;j++)if(weights[j]>0 && links[j]==links[k])duplicate=true;
            }
            if(invalid || Math.Abs(total-1)>0.0001)findings.AddIssue("invalidWeights","vertices",i);
            if(missing)findings.AddIssue("missingWeightBone","vertices",i);
            if(duplicate)findings.AddIssue("duplicateWeightBone","vertices",i,"warning");
        }
        return new{bounds=bounds?new{min=low,max=high,size=high.Select((x,i)=>x-low[i]).ToArray()}:null,
            issues=findings,errors=findings.Values.Where(v=>v.severity=="error").Sum(v=>v.count),
            warnings=findings.Values.Where(v=>v.severity=="warning").Sum(v=>v.count)};
    }
    object Audit(IPXPmx m,string revision,bool geometry) {
        Check(m.Material.Count<=4096,"Audit supports up to 4096 materials");
        return new{pid=pid,path=api.Pmx.CurrentPath,revision=revision,pmxVersion=m.Header.Version,counts=Counts(m),
            geometry=geometry?Geometry(m):null,
            materials=m.Material.Select((a,i)=>new{index=i,texture=a.Tex,sphere=a.Sphere,toon=a.Toon}).ToArray()};
    }
 }
}
