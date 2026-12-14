using System;
using System.Runtime.InteropServices;

// Opens Windows Cast only. Receiver selection is left to the user.
class CastReceiverSelector {
 [DllImport("user32.dll")]
 static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
 static void OpenCast(){
  const byte windows=0x5B, k=0x4B; const uint keyUp=2;
  keybd_event(windows,0,0,UIntPtr.Zero);
  try { keybd_event(k,0,0,UIntPtr.Zero); keybd_event(k,0,keyUp,UIntPtr.Zero); }
  finally { keybd_event(windows,0,keyUp,UIntPtr.Zero); }
 }
 static int Main(string[] args){
  if(args.Length==1&&args[0]=="--self-test"){
   Console.WriteLine("Manual Cast launcher: receiver selection is disabled."); return 0;
  }
  if(args.Length!=1||args[0]!="--open"){
   Console.Error.WriteLine("Only --open is supported; choose a receiver manually in Windows Cast.");return 1;
  }
  OpenCast();Console.WriteLine("{\"opened\":true}");return 0;
 }
}
