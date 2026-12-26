using System;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Diagnostics;
using System.Windows.Forms;
using System.Threading;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using PEPlugin;
using PEPlugin.Pmx;
using PEPlugin.Pmd;
using PEPlugin.SDX;
using Map = System.Collections.Generic.Dictionary<string, object>;

namespace MmdPmx {
 public sealed partial class CodexPmxBridge : PEPluginClass {
    public override string Name {get{return "Codex PMX Bridge";}}
    public override string Description {get{return "Local same-user bridge for Codex. No TCP listener.";}}
    public override string Version {get{return "1.2.0";}}
    public CodexPmxBridge() { m_option=new PEPluginOption(true,false,Name); }
    readonly object sync = new object();
    Control ui;
    IPEConnector api;
    volatile bool stopped;
    NamedPipeServerStream current;
    readonly int pid=Process.GetCurrentProcess().Id;
    string lastEdit;
    int undoLevel;

    public override void Run(IPERunArgs args) {
        try {
            if(ui!=null || !Environment.Is64BitProcess) return;
            api=args.Host.Connector;
            ui=new Control();
            ui.CreateControl();
            if(ui.Handle==IntPtr.Zero)throw new InvalidOperationException("Missing UI handle");
            var worker=new Thread(Serve){IsBackground=true,Name="Codex PMX local pipe"};
            worker.Start();
        } catch(Exception ex) { Log(ex); }
    }
    static void Log(Exception ex) {
        try { File.WriteAllText(Path.Combine(Path.GetTempPath(),"CodexPmxBridge-last-error.txt"),
                DateTime.Now.ToString("s")+" "+ex.GetType().Name+" "+ex.GetBaseException().Message); } catch {}
    }
    public override void Dispose() {
        stopped=true;
        try{lock(sync){if(current!=null)current.Dispose();} if(ui!=null)ui.Dispose();}catch{}
        base.Dispose();
    }
    void Serve() {
        try {
            var acl=new PipeSecurity();
            acl.SetAccessRuleProtection(true,false);
            acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid,null),PipeAccessRights.FullControl,AccessControlType.Deny));
            acl.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User,PipeAccessRights.FullControl,AccessControlType.Allow));
            while(!stopped){
                using(var pipe=new NamedPipeServerStream("Codex.PmxEditor.v1."+pid,PipeDirection.InOut,1,PipeTransmissionMode.Byte,
                         PipeOptions.Asynchronous,8192,16384,acl)){
                    lock(sync){ if(stopped)return; current=pipe; }
                    try {
                        pipe.WaitForConnection();
                        using(var timeout=new System.Threading.Timer(_=>{try{pipe.Dispose();}catch{}},null,30000,Timeout.Infinite)){
                            string reply;
                            try {
                                var request=Json.Parse(ReadRequest(pipe));
                                reply=Dispatch(request);
                            } catch(Exception ex){reply=Json.Encode(Json.Error(ex));}
                            var bytes=Json.Utf8.GetBytes(reply+"\n");
                            pipe.Write(bytes,0,bytes.Length);
                            pipe.Flush();
                            pipe.WaitForPipeDrain();
                        }
                    } catch(IOException){} catch(ObjectDisposedException){}
                    finally {lock(sync){current=null;}}
                }
            }
        }catch(Exception ex){if(!stopped) Log(ex);}
    }
    static string ReadRequest(Stream pipe){
        var b=new byte[65536];int used=0;
        while(used<b.Length){
            int n=pipe.Read(b,used,b.Length-used);
            if(n<=0)throw new EndOfStreamException();
            int end=Array.IndexOf(b,(byte)10,used,n);
            if(end>=0)return Json.Utf8.GetString(b,0,end);
            used+=n;
        }
        throw new InvalidDataException("Request too large");
    }
    string Dispatch(Map req) {
        if(req.S("op")=="ping")return Json.Encode(new{pid=pid,version=Version,x64=Environment.Is64BitProcess});
        int phase=0;
        var completed=new System.Threading.Tasks.TaskCompletionSource<string>();
        ui.BeginInvoke(new Action(delegate {
            if(Interlocked.CompareExchange(ref phase,1,0)!=0)return;
            try { completed.SetResult(Json.Encode(Perform(req))); }
            catch(Exception ex){completed.TrySetResult(Json.Encode(Json.Error(ex)));}
        }));
        if(!completed.Task.Wait(18000)){
            bool cancelled=Interlocked.CompareExchange(ref phase,2,0)==0;
            throw new TimeoutException(cancelled?"Editor busy; command cancelled":"Editor still working; inspect state before retrying");
        }
        return completed.Task.Result;
    }
    static float[] XYZ(V3 v){return new[]{v.X,v.Y,v.Z};}
    static float[] RGBA(V4 v){return new[]{v.X,v.Y,v.Z,v.W};}
    static string Short(string text,int n=240){return text==null?"":text.Substring(0,Math.Min(n,text.Length));}
    static object Counts(IPXPmx m) {
        return new {vertices=m.Vertex.Count,triangles=m.Material.Sum(x=>x.Faces.Count),materials=m.Material.Count,bones=m.Bone.Count,
                    morphs=m.Morph.Count,bodies=m.Body.Count,joints=m.Joint.Count,nodes=m.Node.Count,softBodies=m.SoftBody.Count};
    }
    // Some SDK versions close the stream they are given. Keep its buffer available for the digest.
    sealed class BufferStream : MemoryStream {protected override void Dispose(bool disposing){}}
    string Revision(IPXPmx m) {
        using(var stream=new BufferStream())
        using(var hash=SHA256.Create()){
            m.ToStream(stream);
            var name=Json.Utf8.GetBytes(pid+"\n"+api.Pmx.CurrentPath+"\n");
            hash.TransformBlock(name,0,name.Length,name,0);
            var bytes=stream.GetBuffer();
            hash.TransformBlock(bytes,0,checked((int)stream.Length),bytes,0);
            hash.TransformFinalBlock(bytes,0,0);
            return BitConverter.ToString(hash.Hash).Replace("-","").ToLowerInvariant();
        }
    }
    object Summary(IPXPmx m,string revision) {
        var s=m.ModelInfo;
        var view=api.View.PmxView;
        return new {pid=pid,path=api.Pmx.CurrentPath,revision=revision,pmxVersion=m.Header.Version,
            name=Short(s.ModelName),nameEn=Short(s.ModelNameE),comment=Short(s.Comment,800),commentEn=Short(s.CommentE,800),
            counts=Counts(m),undoAvailable=lastEdit==revision && undoLevel>0 && api.Form.UndoCount==undoLevel,
            selection=new {bones=view.GetSelectedBoneIndices().Take(128),vertices=view.GetSelectedVertexIndices().Take(128),
                materials=api.Form.GetSelectedMaterialIndices().Take(128)},tab=api.Form.SelectedTabPage};
    }
    static object Row(IPXPmx m,string part,int i) {
        switch(part){
        case "materials":
            var a=m.Material[i];return new{index=i,name=a.Name,nameEn=a.NameE,texture=a.Tex,sphere=a.Sphere,toon=a.Toon,
                diffuse=RGBA(a.Diffuse),ambient=XYZ(a.Ambient),specular=XYZ(a.Specular),doubleSided=a.BothDraw,
                edge=a.Edge,edgeSize=a.EdgeSize,triangles=a.Faces.Count};
        case "bones":
            var b=m.Bone[i];return new{index=i,name=b.Name,nameEn=b.NameE,parent=b.Parent==null?-1:m.Bone.IndexOf(b.Parent),position=XYZ(b.Position),
                visible=b.Visible,movable=b.IsTranslation,rotatable=b.IsRotation,ik=b.IsIK,afterPhysics=b.IsAfterPhysics};
        case "morphs":
            var c=m.Morph[i];return new{index=i,name=c.Name,nameEn=c.NameE,kind=c.Kind.ToString(),panel=c.Panel,offsets=c.Offsets.Count};
        case "bodies":
            var d=m.Body[i];return new{index=i,name=d.Name,nameEn=d.NameE,bone=d.Bone==null?-1:m.Bone.IndexOf(d.Bone),
                linearDamping=d.PositionDamping,angularDamping=d.RotationDamping,restitution=d.Restitution,friction=d.Friction,
                ignoreGroups=Enumerable.Range(0,16).Where(g=>d.PassGroup[g]).ToArray(),rotation=XYZ(d.Rotation),
                mass=d.Mass,mode=d.Mode.ToString(),group=d.Group,shape=d.BoxKind.ToString(),size=XYZ(d.BoxSize),position=XYZ(d.Position)};
        case "joints":
            var j=m.Joint[i];return new{index=i,name=j.Name,nameEn=j.NameE,bodyA=m.Body.IndexOf(j.BodyA),bodyB=m.Body.IndexOf(j.BodyB),kind=j.Kind.ToString(),position=XYZ(j.Position),
                minDegrees=XYZ(Scale(j.Limit_AngleLow,180/Math.PI)),maxDegrees=XYZ(Scale(j.Limit_AngleHigh,180/Math.PI)),
                minMove=XYZ(j.Limit_MoveLow),maxMove=XYZ(j.Limit_MoveHigh),rotationSpring=XYZ(j.SpringConst_Rotate),positionSpring=XYZ(j.SpringConst_Move)};
        case "vertices":
            var v=m.Vertex[i];return new{index=i,position=XYZ(v.Position),normal=XYZ(v.Normal),uv=new[]{v.UV.X,v.UV.Y},
                weights=new[]{v.Weight1,v.Weight2,v.Weight3,v.Weight4},bones=new[]{v.Bone1,v.Bone2,v.Bone3,v.Bone4}.Select(x=>x==null?-1:m.Bone.IndexOf(x)).ToArray(),
                sdef=v.SDEF,qdef=v.QDEF};
        default:throw new ArgumentException("Unsupported section");
        }
    }
    static int Count(IPXPmx m,string part) {
        switch(part){case "materials":return m.Material.Count;case "bones":return m.Bone.Count;case "morphs":return m.Morph.Count;
            case "bodies":return m.Body.Count;case "joints":return m.Joint.Count;case "vertices":return m.Vertex.Count;case "model":return 1;
            default:throw new ArgumentException("Invalid PMX section");}
    }
    static string CheckedText(Map change,string key,int max) {
        var s=change.S(key);if(s==null || s.Length>max)throw new ArgumentException("Text too long: "+key);
        return s;
    }
    static bool Toggle(Map change,string key){
        if(!(change[key] is bool))throw new ArgumentException("Expected boolean: "+key);
        return change.Flag(key);
    }
    static float[] Vector(Map change,string key,int count,float lo,float hi){
        var input=change[key] as IList;
        if(input==null || input.Count!=count)throw new ArgumentException("Invalid vector");
        var f=new float[count];
        for(int k=0;k<count;k++){
            if(input[k]==null || input[k] is bool)throw new ArgumentException("Invalid value");
            f[k]=Convert.ToSingle(input[k],System.Globalization.CultureInfo.InvariantCulture);
            if(!(f[k]>=lo && f[k]<=hi))throw new ArgumentOutOfRangeException(key);
        }
        return f;
    }
    static void Patch(IPXPmx m,Map changes,string part,int i) {
        if(changes==null || changes.Count==0)throw new ArgumentException("Empty edit");
        foreach(string key in changes.Keys) {
            string s=(key=="name" || key=="nameEn") ? CheckedText(changes,key,180):null;
            switch(part+"."+key) {
            case "model.name":m.ModelInfo.ModelName=s;break;
            case "model.nameEn":m.ModelInfo.ModelNameE=s;break;
            case "model.comment":m.ModelInfo.Comment=CheckedText(changes,key,4000);break;
            case "model.commentEn":m.ModelInfo.CommentE=CheckedText(changes,key,4000);break;
            case "materials.name":m.Material[i].Name=s;break;
            case "materials.nameEn":m.Material[i].NameE=s;break;
            case "materials.diffuse":
                var col=Vector(changes,key,4,0,1);
                m.Material[i].Diffuse=new V4(col[0],col[1],col[2],col[3]);break;
            case "materials.alpha":
                Check(!changes.ContainsKey("diffuse"),"Use either alpha or diffuse");
                var rgb=m.Material[i].Diffuse;
                m.Material[i].Diffuse=new V4(rgb.X,rgb.Y,rgb.Z,Number(changes,key,1,0,1));break;
            case "materials.texture":m.Material[i].Tex=TextureName(changes,key);break;
            case "materials.sphere":m.Material[i].Sphere=TextureName(changes,key);break;
            case "materials.toon":m.Material[i].Toon=TextureName(changes,key);break;
            case "materials.edge":m.Material[i].Edge=Toggle(changes,key);break;
            case "materials.doubleSided":m.Material[i].BothDraw=Toggle(changes,key);break;
            case "bones.name":m.Bone[i].Name=s;break;
            case "bones.nameEn":m.Bone[i].NameE=s;break;
            case "bones.visible":m.Bone[i].Visible=Toggle(changes,key);break;
            case "morphs.name":m.Morph[i].Name=s;break;
            case "morphs.nameEn":m.Morph[i].NameE=s;break;
            default:throw new ArgumentException("Unsupported field for this section: "+key);
            }
        }
    }
    void RefreshView(){
        api.Form.UpdateList(UpdateObject.All);
        api.View.PmxView.UpdateModel();
        api.View.PmxView.UpdateView();
    }
    object Snapshot() {
        using(var img=api.View.PmxView.GetClientImage()){
            if(img==null)throw new InvalidOperationException("PmxView returned no image");
            double scale=Math.Min(1,Math.Min(1024.0/img.Width,850.0/img.Height));
            using(var bitmap=new Bitmap(img,Math.Max(1,(int)(img.Width*scale)),Math.Max(1,(int)(img.Height*scale))))
            using(var ms=new MemoryStream()){
                bitmap.Save(ms,ImageFormat.Jpeg);
                return new{image=Convert.ToBase64String(ms.ToArray()),mime="image/jpeg",width=bitmap.Width,height=bitmap.Height};
            }
        }
    }
    object Perform(Map req) {
        string op=req.S("op");
        if(op=="preview")return Snapshot();
        var m=api.Pmx.GetCurrentState();
        if(m==null)throw new InvalidOperationException("No PMX model is available");
        var rev=Revision(m);
        if(op=="summary")return Summary(m,rev);
        if(op=="audit")return Audit(m,rev,req.Flag("geometry"));
        string part=req.S("section","model");
        int count=Count(m,part);
        if(op=="list") {
            int offset=req.N("offset",0),limit=req.N("limit",25);
            if(offset<0 || limit<1 || limit>100)throw new ArgumentException("Invalid page");
            int n=Math.Min(limit,Math.Max(0,count-offset));
            var rows=Enumerable.Range(offset,n).Select(idx=>Row(m,part,idx)).ToArray();
            return new {pid=pid,section=part,revision=rev,total=count,items=rows};
        }
        if(rev!=req.S("revision"))throw new InvalidOperationException("Model changed. Read pmx_summary and review the latest revision.");
        if(new[]{"batch","bind","weights","rigid","physics"}.Contains(op))return PlannedEdit(req,m,rev);
        if(op=="export"){
            string preview=req.S("previewTag");
            if(preview!=null || req.Flag("mmdCompatible")){
                Check(Math.Abs(m.Header.Version-2.0)<0.001,"MMD requires PMX 2.0. Converting a 2.1 model could drop features.");
                m.Header.StringEncode=0;
            }
            if(preview!=null){
                Check(System.Text.RegularExpressions.Regex.IsMatch(preview,@"^MCP-[0-9a-f]{10}$"),"Invalid preview tag");
                m.ModelInfo.ModelName=m.ModelInfo.ModelNameE=preview;
            }
            string input=req.S("path");
            if(String.IsNullOrEmpty(input) || input.Length>248 || input.Length<8 || !Char.IsLetter(input[0]) || input[1]!=':' || input[2]!='\\'
              || input.IndexOf(':',2)>=0 || !String.Equals(Path.GetExtension(input),".pmx",StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("An absolute local .pmx destination is required");
            string path=Path.GetFullPath(input);
            if(!Directory.Exists(Path.GetDirectoryName(path)))throw new DirectoryNotFoundException("Destination folder must exist");
            long bytes;
            using(var snapshot=new MemoryStream()){
                m.ToStream(snapshot);
                var data=snapshot.ToArray();
                if(data.Length<17 || EncodingCheck(data)!="PMX ")throw new InvalidDataException("PMX serialization failed");
                using(var file=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {file.Write(data,0,data.Length);file.Flush(true);}
                bytes=data.Length;
            }
            return new {path=path,bytes=bytes,source=api.Pmx.CurrentPath,revision=rev,counts=Counts(m)};
        }
        if(op=="undo"){
            if(rev!=lastEdit || undoLevel<1 || api.Form.UndoCount!=undoLevel)throw new InvalidOperationException("No matching last bridge edit to undo");
            api.Form.Undo();lastEdit=null;RefreshView();
        }else{
            int i=req.N("index",0);
            if(i<0 || i>=count)throw new ArgumentOutOfRangeException("index");
            if(op=="select"){
                var v=api.View.PmxView;
                switch(part){
                case "materials":api.Form.SelectedTabPage=3;api.Form.SetSelectedMaterialIndices(new[]{i});break;
                case "bones":api.Form.SelectedTabPage=4;api.Form.SelectedBoneIndex=i;v.SetSelectedBoneIndices(new[]{i});break;
                case "vertices":api.Form.SelectedTabPage=1;api.Form.SelectedVertexIndex=i;v.SetSelectedVertexIndices(new[]{i});break;
                default:throw new ArgumentException("Unsupported selection type");
                }
                v.UpdateView();
                return Summary(m,rev);
            }
            if(op!="edit")throw new ArgumentException("Unsupported command");
            Patch(m,req["changes"] as Map,part,i);
            string next=Revision(m);
            if(next==rev) throw new InvalidOperationException("No changes to apply");
            int before=api.Form.UndoCount;
            api.Pmx.Update(m);
            lastEdit=null;
            undoLevel=api.Form.UndoCount>before ? api.Form.UndoCount : -1;
            RefreshView();
        }
        m=api.Pmx.GetCurrentState();
        rev=Revision(m);
        if(op=="edit")lastEdit=rev;
        return Summary(m,rev);
    }
    static string EncodingCheck(byte[] b){return System.Text.Encoding.ASCII.GetString(b,0,4);}
 }
}
