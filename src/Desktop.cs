// Win32 adapter scoped to the executables in settings.json. No global input, hooks or memory access.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Collections.Generic;
using System.Text;
using System.Threading;
using System.Linq;
using Map = System.Collections.Generic.Dictionary<string,object>;
using H = System.IntPtr;

namespace MmdPmx {
 internal static partial class Desktop {
    static Map settings;
    static string PathFor(string app) {
        if(app!="pmx" && app!="mmd") throw new ArgumentException("Unknown application");
        string path=settings.S(app);
        string exe=app=="pmx" ? "PmxEditor_x64.exe" : "MikuMikuDance.exe";
        if (!String.Equals(Path.GetFileName(path),exe,StringComparison.OrdinalIgnoreCase) || !File.Exists(path))
            throw new FileNotFoundException("Missing "+exe);
        return Path.GetFullPath(path);
    }
    sealed class AppInstance {
        internal int Id;
        internal long Started;
        internal string MainWindowTitle;
        internal string Token(H main){return Id+"-"+main.ToInt64()+"-"+Started;}
    }
    [DllImport("kernel32.dll")] static extern bool ProcessIdToSessionId(int pid,out int session);
    [DllImport("kernel32.dll")] static extern Microsoft.Win32.SafeHandles.SafeProcessHandle OpenProcess(uint access,bool inherit,int pid);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(
        Microsoft.Win32.SafeHandles.SafeProcessHandle process,uint flags,StringBuilder path,ref int count);
    [DllImport("kernel32.dll")] static extern bool GetProcessTimes(Microsoft.Win32.SafeHandles.SafeProcessHandle process,
        out long created,out long exited,out long kernel,out long user);
    static long Started(int pid,string path,int session) {
        int ownerSession;
        if(!ProcessIdToSessionId(pid,out ownerSession)||ownerSession!=session)return 0;
        using(var handle=OpenProcess(0x1000,false,pid)){ // PROCESS_QUERY_LIMITED_INFORMATION
            int size=32768;
            var image=new StringBuilder(size);
            long created,exited,kernel,user;
            if(handle.IsInvalid || !QueryFullProcessImageName(handle,0,image,ref size)
                || !String.Equals(image.ToString(),path,StringComparison.OrdinalIgnoreCase)
                || !GetProcessTimes(handle,out created,out exited,out kernel,out user) || exited!=0)return 0;
            return DateTime.FromFileTimeUtc(created).Ticks;
        }
    }
    static List<AppInstance> Live(string app) {
        string path=PathFor(app);
        var candidates=new HashSet<int>();
        // Keep launch detection for applications that have not created a window yet.
        foreach(var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(path))) {
            using(p)candidates.Add(p.Id);
        }
        // The .NET Framework process list can be incomplete. A window class
        // supplies a candidate PID only. Always check the session and exact image.
        EnumWindows(delegate(H h,H tag){
            string kind=Class(h);
            if(app=="mmd" ? kind=="Polygon Movie Maker" : kind.StartsWith("WindowsForms10.Window.",StringComparison.Ordinal))
                candidates.Add(Owner(h));
            return true;
        },H.Zero);
        int session;
        using(var self=Process.GetCurrentProcess())session=self.SessionId;
        var found=new List<AppInstance>();
        foreach(int pid in candidates){
            long start=Started(pid,path,session);
            if(start==0)continue;
            H main=Windows(pid,H.Zero).FirstOrDefault(h=>GetParent(h)==H.Zero);
            found.Add(new AppInstance{Id=pid,Started=start,MainWindowTitle=main==H.Zero?"":Title(main)});
        }
        return found;
    }
    delegate bool Iter(H h,H tag);
    [DllImport("user32.dll")] static extern bool EnumWindows(Iter cb,H tag);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(H parent,Iter cb,H tag);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(H h,out int pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(H h);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(H h);
    [DllImport("user32.dll")] static extern H GetParent(H h);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(H h);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(H h,StringBuilder name,int count);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(H h,StringBuilder name,int count);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowLong(H h,int index);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern H SendMessageTimeout(H h,uint msg,H w,H l,uint flags,uint ms,out H result);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern H SendMessageTimeout(H h,uint msg,H w,StringBuilder l,uint flags,uint ms,out H result);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool PostMessage(H h,uint msg,H w,H l);
    static int Owner(H h){int pid; GetWindowThreadProcessId(h,out pid);return pid;}
    static List<H> Windows(int pid,H parent) {
        var result=new List<H>();
        Iter cb=delegate(H h,H ignored){ if(Owner(h)==pid && IsWindowVisible(h))result.Add(h);return true; };
        if(parent==H.Zero) EnumWindows(cb,H.Zero); else EnumChildWindows(parent,cb,H.Zero);
        return result;
    }
    static string Class(H h) { var b=new StringBuilder(256); GetClassName(h,b,256);return b.ToString(); }
    static string Title(H h) { var b=new StringBuilder(512); GetWindowText(h,b,512);return b.ToString(); }
    static long Send(H h,uint m,int w,int l) {
        H r; if(SendMessageTimeout(h,m,new H(w),new H(l),0x23,2500,out r)==H.Zero)
            throw new TimeoutException("MMD did not respond (Win32 "+Marshal.GetLastWin32Error()+", message "+m+"). Check the application before retrying.");
        return r.ToInt64();
    }
    static string Text(H h, uint msg=13, int index=0) {
        var b=new StringBuilder(1024); H n;
        if(SendMessageTimeout(h,msg,new H(msg==13 ? b.Capacity : index),b,0x23,2500,out n)==H.Zero)
            throw new TimeoutException("MMD control unresponsive (Win32 "+Marshal.GetLastWin32Error()+", message "+msg+").");
        return b.ToString();
    }
    // Only named bridge operations are dispatched.
    static object Dispatch(Map req) {
        string op=req.S("op"),app=req.S("app","mmd");
        var live=Live(app);
        if(op=="instances") return live.Select(p=>new {pid=p.Id,title=p.MainWindowTitle}).ToArray();
        if(op=="launch") {
            if(live.Count>0 && !req.Flag("newInstance")) throw new InvalidOperationException("Already running. Set newInstance explicitly to keep both windows.");
            string path=PathFor(app);
            var start=new ProcessStartInfo(path){WorkingDirectory=Path.GetDirectoryName(path),UseShellExecute=true};
            string model=req.S("path");
            if(model!=null) {
                if(app!="pmx" || model.Contains("\"") || !Path.IsPathRooted(model) || !File.Exists(model) ||
                   !new[]{".pmx",".pmd"}.Contains(Path.GetExtension(model).ToLowerInvariant())) throw new ArgumentException("Expected an existing PMX or PMD");
                start.Arguments="\""+model+"\"";
            }
            using(var p=Process.Start(start)){return new{pid=p.Id,app=app};}
        }
        if(app!="mmd") throw new ArgumentException("Only MMD supports this operation");
        if(req.ContainsKey("pid")) live=live.Where(p=>p.Id==req.N("pid")).ToList();
        if(live.Count!=1)throw new InvalidOperationException("Select exactly one running MMD process using pid.");
        return Mmd(live[0],req);
    }
    static void Main() {
        Console.OutputEncoding=Json.Utf8; Console.InputEncoding=Json.Utf8;
        try {
            settings=Json.Parse(File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"..","settings.json")));
            Console.WriteLine(Json.Encode(Dispatch(Json.Parse(Console.ReadLine()))));
        } catch(Exception ex) { Console.WriteLine(Json.Encode(Json.Error(ex))); }
    }
    [DllImport("user32.dll")] static extern H GetDlgItem(H h,int id);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,EntryPoint="SendMessageTimeoutW")] static extern H SetTextTimeout(H h,uint msg,H w,string text,uint flags,uint ms,out H result);
    [DllImport("kernel32.dll")] static extern H GlobalAlloc(uint flags,UIntPtr size);
    [DllImport("kernel32.dll")] static extern H GlobalFree(H block);
    static H Item(H parent,int id,string cls,bool required=true) {
        H h=GetDlgItem(parent,id);
        if(h!=H.Zero && Owner(h)==Owner(parent) && IsWindowVisible(h) && String.Equals(Class(h),cls,StringComparison.OrdinalIgnoreCase))return h;
        if(required)throw new InvalidOperationException("MMD control unavailable: "+id);
        return H.Zero;
    }
    static string Field(H parent,int id,string cls="Edit") {
        var c=Item(parent,id,cls,false);
        return c==H.Zero?null:Text(c).Trim();
    }
    static string[] ListSlots(H box){
        if(box==H.Zero)return new string[0];
        int n=(int)Send(box,0x146,0,0);
        if (n<0 || n>512) throw new InvalidOperationException("Invalid MMD combo count");
        var list=new List<string>();
        for(int i=0;i<n;i++) {
            long length=Send(box,0x149,i,0);
            if(length<0 || length>=1024)throw new InvalidOperationException("Invalid model label length");
            list.Add(Text(box,0x148,i));
        }
        return list.ToArray();
    }
    static void Click(H parent,int id) {
        H h=Item(parent,id,"Button");
        if(!IsWindowEnabled(h) || !PostMessage(h,0xF5,H.Zero,H.Zero))throw new InvalidOperationException("Button is unavailable");
    }
    static void Drop(H target,string path,bool effect=false) {
        if(!Path.IsPathRooted(path) || !File.Exists(path) || path.Length>=254 ||
           !(effect?new[]{".x"}:new[]{".pmd",".pmx",".vmd",".wav",".vpd"}).Contains(Path.GetExtension(path).ToLowerInvariant()))
            throw new ArgumentException("Invalid or too long MMD asset path.");
        byte[] names=Encoding.Unicode.GetBytes(path+"\0\0");
        var block=GlobalAlloc(0x40,new UIntPtr((uint)(20+names.Length)));
        if(block==H.Zero)throw new OutOfMemoryException();
        try {
            Marshal.WriteInt32(block,0,20); Marshal.WriteInt32(block,16,1);
            Marshal.Copy(names,0,H.Add(block,20),names.Length);
            if(!PostMessage(target,0x233,block,H.Zero))throw new InvalidOperationException("MMD did not accept WM_DROPFILES");
            block=H.Zero; // Receiver calls DragFinish on a posted HDROP.
        } finally {if(block!=H.Zero)GlobalFree(block);}
    }
    static bool Playing(H main) {
        H button=Item(main,408,"Button");
        if((GetWindowLong(button,-16) & 15)!=3) throw new InvalidOperationException("Unexpected MMD play button type");
        return Send(button,0xF0,0,0)==1; // Push-like BS_AUTOCHECKBOX, its caption may never change.
    }
    static H MainWindow(int pid) {
        return Windows(pid,H.Zero).SingleOrDefault(h=>Class(h)=="Polygon Movie Maker");
    }
    static H[] Prompts(int pid,H main) {
        return Windows(pid,H.Zero).Where(h=>h!=main && Class(h)=="#32770" && IsWindowEnabled(h)).ToArray();
    }
    static string ModelPrompt(int pid,H main,H h) {
        if(IsWindowEnabled(main) || Owner(h)!=pid || Class(h)!="#32770" ||
           !new[]{"モデル情報","模型信息","模型資訊","Model Information"}.Contains(Title(h))) return null;
        var buttons=Windows(pid,h).Where(c=>Class(c)=="Button").Select(c=>GetDlgCtrlID(c)).OrderBy(x=>x);
        if(!buttons.SequenceEqual(new[]{1,2}) || Item(h,1,"Button",false)==H.Zero || Item(h,2,"Button",false)==H.Zero) return null;
        return pid+"-"+h.ToInt64();
    }
    static object State(AppInstance p,H main) {
        int pid=p.Id;
        if(Owner(main)!=pid)throw new InvalidOperationException("MMD closed.");
        var dialogs=Prompts(pid,main).Select(h=>new {title=Title(h),modelPrompt=ModelPrompt(pid,main,h),controls=Windows(pid,h).Where(c=>new[]{"Static","Button","Edit"}.Contains(Class(c)))
            .Take(14).Select(c=>new {kind=Class(c),id=GetDlgCtrlID(c),text=Text(c)}).ToArray()}).ToArray();
        H models=Item(main,436,"ComboBox",false);
        var labels=ListSlots(models);
        var morphs=new[]{504,509,514,519}.Select(id=>new{name=Field(main,id,"ComboBox"),value=Field(main,id+2)})
            .Where(x=>!String.IsNullOrEmpty(x.name)).ToArray();
        int selected=models==H.Zero?-1:(int)Send(models,0x147,0,0);
        int frame;
        string button=Field(main,408,"Button");
        return new {pid=pid,instance=p.Token(main), title=Title(main),enabled=IsWindowEnabled(main),dialogs=dialogs,
            frame=Int32.TryParse(Field(main,417),out frame)?(int?)frame:null,
            slots=labels,selectedSlot=selected,selectedName=Field(main,436,"ComboBox"),displayedMorphs=morphs,
            displayedBoneTransform=selected<=0?null:new {translation=new[]{Field(main,544),Field(main,545),Field(main,546)},
              rotation=new[]{Field(main,547),Field(main,548),Field(main,549)}},
            playing=Playing(main),playbackButton=button,accessories=ListSlots(Item(main,471,"ComboBox",false)),
            camera=Field(main,550)==null ? null : new{target=new[]{Field(main,544),Field(main,545),Field(main,546)},
              rotation=new[]{Field(main,547),Field(main,548),Field(main,549)},distance=Field(main,550),fov=Field(main,448)},
            light=Field(main,461)==null ? null : new{rgb=new[]{Field(main,461),Field(main,462),Field(main,463)},direction=new[]{Field(main,464),Field(main,465),Field(main,466)}}};
    }
    static object Mmd(AppInstance p,Map req) {
        int pid=p.Id;
        H main=MainWindow(pid);
        if(main==H.Zero)throw new InvalidOperationException("MMD window not ready");
        string op=req.S("op");
        if(req.ContainsKey("instance") && req.S("instance")!=p.Token(main))
            throw new InvalidOperationException("MMD instance changed.");
        if(op=="state")return State(p,main);
        if(op=="effects")return Effects(main);

        // Only a new destination can be handed to the AVI dialog.
        if(op=="exportAvi")return StartAvi(pid,main,req);
        if(op=="modelPrompt") {
            H[] open=Prompts(pid,main);
            string token=req.S("token","");
            if(open.Length!=1 || token=="" || ModelPrompt(pid,main,open[0])!=token || !req.ContainsKey("accept"))
                throw new InvalidOperationException("Model dialog missing or changed");
            int previous=ListSlots(Item(main,436,"ComboBox",false)).Length;
            Click(open[0],req.Flag("accept")?1:2);
            for(int i=0;i<65;i++){
                Thread.Sleep(100);
                if(!req.Flag("accept") || ListSlots(Item(main,436,"ComboBox",false)).Length>previous || Prompts(pid,main).Any(h=>h!=open[0]))break;
            }
            return State(p,main);
        }
        if(!IsWindowEnabled(main) || Prompts(pid,main).Length!=0)
            throw new InvalidOperationException("MMD has an open dialog; read mmd_state first.");
        if(op!="playback" && Playing(main))throw new InvalidOperationException("Stop MMD playback before editing.");
        if(req.ContainsKey("expectedSlot") && Send(Item(main,436,"ComboBox"),0x147,0,0)!=req.N("expectedSlot"))
            throw new InvalidOperationException("The active MMD slot changed; read mmd_state again.");
        switch(op) {
        case "assignments":AssignmentFile(pid,main,req);break;
        case "setEffects":SetEffects(main,req);return Effects(main);
        case "effectLoad":EffectLoad(pid,main,req);break;
        case "retire":Retire(pid,main,req);break;
        case "seek":
            int f=req.N("frame");
            if(f<0 || f>999999)throw new ArgumentException("Invalid frame");
            H box=Item(main,554,"Edit");H r;
            if(SetTextTimeout(box,12,H.Zero,f.ToString(),0x23,500,out r)==H.Zero || r==H.Zero)throw new InvalidOperationException("Frame entry unavailable");
            Click(main,553);Thread.Sleep(200);
            if(Field(main,417)!=f.ToString())throw new InvalidOperationException("MMD did not confirm the requested frame; inspect state.");
            break;
        case "select":
            H model=Item(main,436,"ComboBox");
            int slot=req.N("slot");
            var labels=ListSlots(model);
            if(slot<0 || slot>=labels.Length || !IsWindowEnabled(model))throw new ArgumentException("Invalid MMD slot");
            if(Send(model,0x14e,slot,0)!=slot || !PostMessage(main,0x111,new H((1<<16)|436),model))throw new InvalidOperationException("Model selection failed");
            Thread.Sleep(220);
            if(Send(model,0x147,0,0)!=slot)throw new InvalidOperationException("Model selection was not confirmed");
            break;
        case "view":
            int view=Array.IndexOf(new[]{"front","back","top","left","right","bottom"},req.S("view"));
            if(view<0)throw new ArgumentException("Invalid view");
            Click(main,402+view);Thread.Sleep(160);break;
        case "playback":
            string action=req.S("action");
            if(action!="play" && action!="stop")throw new ArgumentException("Invalid playback action");
            bool play=action=="play";
            if(Playing(main)!=play){
                Click(main,408);
                for(int i=0;i<12;i++){Thread.Sleep(35);if(Playing(main)==play)break;}
            }
            break;
        case "drop":
            Drop(main,req.S("path"));Thread.Sleep(550);break;
        default:throw new ArgumentException("Unknown MMD operation");
        }
        return State(p,main);
    }
 }
}
