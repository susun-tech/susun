# Makes the screen 1920 by 1080, and says what it was: GitHub's machines start with a small one, which
# Susun's window doesn't fit.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;

public static class Display {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Mode {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string device;
    public ushort version, driver, size, extra;
    public uint fields;
    public int x, y;
    public uint orientation, fixedOutput;
    public short color, duplex, yResolution, trueType, collate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string form;
    public ushort logPixels;
    public uint bits, width, height, flags, frequency;
    public uint icmMethod, icmIntent, media, dither, reserved1, reserved2, panningWidth, panningHeight;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern bool EnumDisplaySettingsW(string device, int number, ref Mode mode);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern int ChangeDisplaySettingsW(ref Mode mode, uint flags);

  public static string Resize(uint width, uint height) {
    Mode mode = new Mode();
    mode.size = (ushort)Marshal.SizeOf(typeof(Mode));
    EnumDisplaySettingsW(null, -1, ref mode);
    string before = mode.width + "x" + mode.height;
    mode.width = width;
    mode.height = height;
    mode.fields = 0x80000 | 0x100000;
    int result = ChangeDisplaySettingsW(ref mode, 0);
    EnumDisplaySettingsW(null, -1, ref mode);
    return "Screen: " + before + ", now " + mode.width + "x" + mode.height + " (result " + result + ")";
  }
}
'@
[Display]::Resize(1920, 1080)
