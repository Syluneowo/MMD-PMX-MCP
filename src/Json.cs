using System;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using Map = System.Collections.Generic.Dictionary<string,object>;

namespace MmdPmx {
 internal static class Json {
    public static readonly Encoding Utf8 = new UTF8Encoding(false,true);
    static JavaScriptSerializer Serializer() { return new JavaScriptSerializer { RecursionLimit=20, MaxJsonLength=4194304 }; }
    public static string Encode(object obj) { return Serializer().Serialize(obj); }
    public static Map Parse(string line) {
        if (String.IsNullOrWhiteSpace(line) || line.Length>65536) throw new InvalidDataException("Invalid request size");
        return Serializer().Deserialize<Map>(line);
    }
    public static string S(this Map m, string k, string fallback=null) {
        if (!m.ContainsKey(k)) return fallback;
        var v=m[k] as string;
        if (v==null || v.IndexOf('\0')>=0) throw new ArgumentException("Invalid text: "+k);
        return v;
    }
    public static int N(this Map m,string k,int fallback=-1) {
        if(!m.ContainsKey(k)) return fallback;
        if(!(m[k] is int)) throw new ArgumentException("Invalid integer: "+k);
        return (int)m[k];
    }
    public static bool Flag(this Map m,string k) {
        return m.ContainsKey(k) && (m[k] is bool) && (bool)m[k];
    }
    public static object Error(Exception ex) {return new {error=ex.GetBaseException().Message};}
 }
}
