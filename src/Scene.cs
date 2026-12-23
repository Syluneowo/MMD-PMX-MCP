using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Map=System.Collections.Generic.Dictionary<string,object>;
using H=System.IntPtr;
namespace MmdPmx {
 internal static partial class Desktop {
    [DllImport("user32.dll")] static extern H GetMenu(H hwnd);
    [DllImport("user32.dll")] static extern H GetSubMenu(H h,int i);
    [DllImport("user32.dll")] static extern uint GetMenuItemID(H menu,int pos);
    [DllImport("user32.dll")] static extern int GetMenuItemCount(H menu);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetMenuString(H menu,uint i,StringBuilder b,int size,uint flags);
    static string MenuName(H m,int i){var b=new StringBuilder(220);GetMenuString(m,(uint)i,b,b.Capacity,1024);return b.ToString();}

    static void SetText(H h,string text) {
        H r;
        if(SetTextTimeout(h,12,H.Zero,text,0x23,800,out r)==H.Zero || r==H.Zero || Text(h)!=text)
            throw new InvalidOperationException("Field did not accept value");
    }
    static void SelectModel(H main,int slot) {
        H box=Item(main,436,"ComboBox");
        if(!IsWindowEnabled(box) || Send(box,0x14e,slot,0)!=slot || !PostMessage(main,0x111,new H((1<<16)|436),box))
            throw new InvalidOperationException("Cannot select model");
        Thread.Sleep(185);
        if(Send(box,0x147,0,0)!=slot)throw new InvalidOperationException("MMD model slot changed");
    }
    static void Retire(int pid,H main,Map r) {
        string old=r.S("old"),next=r.S("next");
        var box=Item(main,436,"ComboBox");
        var list=ListSlots(box);
        if(!System.Text.RegularExpressions.Regex.IsMatch(old,@"^MCP-[0-9a-f]{10}$") ||
           !System.Text.RegularExpressions.Regex.IsMatch(next,@"^MCP-[0-9a-f]{10}$") || old==next ||
           list.Length!=3 || list[1]!=old || list[2]!=next)throw new InvalidOperationException("Preview scene ownership check failed.");
        SelectModel(main,1);
        if(Text(box)!=old || !ListSlots(box).SequenceEqual(list))throw new InvalidOperationException("Preview selection changed.");
        Click(main,437);
        Thread.Sleep(240);
        FinishRetire(pid,main,old,next);
    }
    static void FinishRetire(int pid,H main,string old,string next) {
        var box=Item(main,436,"ComboBox");
        var list=ListSlots(box);
        if(!System.Text.RegularExpressions.Regex.IsMatch(old,@"^MCP-[0-9a-f]{10}$") ||
           !System.Text.RegularExpressions.Regex.IsMatch(next,@"^MCP-[0-9a-f]{10}$") ||
           old==next || list.Length!=3 || list[1]!=old || list[2]!=next || Text(box)!=old)
            throw new InvalidOperationException("Preview changed before confirmation");
        var prompts=Prompts(pid,main);
        if(prompts.Length!=1 || Title(prompts[0])!="モデル削除" ||
          !Windows(pid,prompts[0]).Any(c=>Class(c)=="Static" && Text(c).StartsWith("模型："+old+"刪除后")))
            throw new InvalidOperationException("Unexpected prompt. Check preview manually.");
        Click(prompts[0],1);
        for(int i=0;i<40;i++){
            Thread.Sleep(100);
            var remaining=ListSlots(box);
            if(remaining.Length==2 && remaining[1]==next && IsWindowEnabled(main)){
                SelectModel(main,1);
                return;
            }
        }
        throw new InvalidOperationException("MMD did not confirm preview refresh.");
    }
    static H WaitPrompt(int pid,H main,string name) {
        for(int i=0;i<80;i++){
            var dialogs=Prompts(pid,main);
            if(dialogs.Length==1 && Title(dialogs[0])==name) return dialogs[0];
            Thread.Sleep(80);
        }
        throw new InvalidOperationException("MMD did not show "+name+". Check the dialog.");
    }
    static void AviTarget(int pid,H main,string path) {
        if(!path.EndsWith(".avi",StringComparison.OrdinalIgnoreCase) || path.Length>235 ||
           !Path.IsPathRooted(path) || path.StartsWith("\\") || path.IndexOf(':',2)>=0 ||
           File.Exists(path) || !Directory.Exists(Path.GetDirectoryName(path)))throw new ArgumentException("Expected new local AVI path");
        H save=WaitPrompt(pid,main,"AVI出力");
        var children=Windows(pid,save);
        if(!children.Any(h=>Class(h)=="ComboBox" && Text(h).ToLowerInvariant().Contains("*.avi")))
            throw new InvalidOperationException("MMD AVI file type missing");
        H edit=children.Single(h=>Class(h)=="Edit" && GetDlgCtrlID(h)==1001);
        SetText(edit,path);
        Click(save,1);
        Thread.Sleep(550);
    }
    static object AviSettings(int pid,H main,Map r) {
        int begin=r.N("start"),end=r.N("end"),fps=r.N("fps",30);
        H options=WaitPrompt(pid,main,"视频导出设定");
        int width=Int32.Parse(Field(options,612)),height=Int32.Parse(Field(options,613));
        if(width<1 || height<1 || width>16384 || height>16384 || (fps!=30 && fps!=60))throw new InvalidOperationException("Invalid export settings");
        long maxFrames=1900000000L/(4L*width*height)-1;
        if(r.Flag("segment"))end=Math.Min(end,begin+(int)(maxFrames/(fps/30))-1);
        int frames=(end-begin+1)*(fps/30);
        long raw=4L*width*height*(frames+1);
        if(begin<0 || end<begin || end>999999 || raw<=0 || raw>1900000000L ||
           new DriveInfo(Path.GetPathRoot(r.S("path"))).AvailableFreeSpace<raw+250000000L) {
            Click(options,2);
            throw new InvalidOperationException("Invalid range or insufficient space. Keep each uncompressed segment under 1.9 GB.");
        }
        H codec=Item(options,628,"ComboBox");
        var codecs=ListSlots(codec);
        int n=Array.FindIndex(codecs,s=>s=="未圧縮" || s=="未压缩" || s=="Uncompressed");
        if(n<0)throw new InvalidOperationException("Uncompressed codec unavailable");
        if(Send(codec,0x147,0,0)!=n){
            if(Send(codec,0x14e,n,0)!=n)throw new InvalidOperationException("Failed to select codec");
            PostMessage(options,0x111,new H((1<<16)|628),codec);Thread.Sleep(150);
        }
        var wave=Item(options,614,"Button",false);
        if(wave!=H.Zero && IsWindowEnabled(wave) && Send(wave,240,0,0)!=0) {
            Click(options,614);Thread.Sleep(150);
            if(Send(wave,240,0,0)!=0) throw new InvalidOperationException("Cannot disable native audio");
        }
        SetText(Item(options,609,"Edit"),begin.ToString());
        SetText(Item(options,610,"Edit"),end.ToString());
        SetText(Item(options,611,"Edit"),fps.ToString());
        if(Send(codec,0x147,0,0)!=n)throw new InvalidOperationException("MMD codec changed");
        Click(options,1);
        return new {pid=pid,width=width,height=height,fps=fps,start=begin,end=end,expectedFrames=frames};
    }
    static object StartAvi(int pid,H main,Map req){
        var path=req.S("path");
        if(!IsWindowEnabled(main) || Playing(main) || Prompts(pid,main).Length>0 || File.Exists(path))
            throw new InvalidOperationException("MMD is busy or output already exists.");
        H menu=GetSubMenu(GetMenu(main),0);
        if(!Enumerable.Range(0,GetMenuItemCount(menu)).Any(i=>GetMenuItemID(menu,i)==223 && MenuName(menu,i).Contains("导出视频")))
            throw new InvalidOperationException("Unsupported MMD video menu");
        if(!PostMessage(main,0x111,new H(223),H.Zero))throw new InvalidOperationException("Cannot start MMD AVI export");
        AviTarget(pid,main,path);
        return AviSettings(pid,main,req);
    }

 }
}
