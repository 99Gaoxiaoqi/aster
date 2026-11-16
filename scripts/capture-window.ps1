# Capture one window's own surface, not the screen.
#
# Why this exists: `CopyFromScreen` captures whatever is inside a screen rectangle, not a window. If
# the window is covered, moved, or is not the instance you think it is, the sample is someone else's
# pixels. Three screenshots of Aster disagreed with each other on 2026-11-16 for exactly that reason.
#
# `PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT)` asks the window to render itself into a device
# context. It cannot include another top-level window - not because it filters anything out, but
# because nothing else is asked to draw. That is the whole claim, and it is true by construction.
#
# Status: verified end-to-end on a dev instance (2026-11-16): `-Process electron` on a running Aster
# rendered at 1456x928 with only the app's own colours in it - the palette values matched their tokens
# (#c4d4f8 = --backboard-side, #ffffff = --surface, #f2f3f5 = --surface-secondary).
#
# What that run does NOT establish: anything about the screen watermark layer on this machine. A later
# A/B did test it directly - the same window rect captured both ways, no focus change - and the
# watermark's two colours came back 0 hits in BOTH images, with the sidebar identical (`#c4d4f8`) and
# only 3.7% of chrome pixels differing. So screen capture was not being corrupted by that layer; it was
# simply showing whatever was inside the rectangle at that moment. A visible top-level window whose
# class is `ScreenWaterMarkFrameWnd` does exist (z-order 0, full screen) - it just never proved to paint
# anything into these captures.
#
# When judging a palette from a capture, sample the app's own regions only - sidebar, top bar, agent
# panel, address bar. Do not rank colours by frequency: the largest patch is usually the web page being
# browsed (in the first verified run #fbfaf9 was the biggest single colour and belongs to neither
# palette).
#
#   powershell -NoProfile -File scripts/capture-window.ps1 -Process electron -Out %TEMP%\aster.png
#   (a packaged build runs as `Aster`; a dev instance runs as `electron`)

param(
  [string]$Process = 'Aster',
  [string]$Out = "$env:TEMP\window.png"
)

Add-Type -AssemblyName System.Drawing

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class NativeWindow {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);

  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

  public static List<IntPtr> VisibleForPid(uint want) {
    var list = new List<IntPtr>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == want && IsWindowVisible(h)) list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static string Title(IntPtr h) { var sb = new StringBuilder(256); GetWindowTextW(h, sb, 256); return sb.ToString(); }
}
"@

# A process that shows a window usually has several (helpers included), and a minimised window sits
# at -32000,-32000 with a stub size. Take the largest one that is actually on screen.
$processIds = @()
try { $processIds = @(Get-Process -Name $Process -ErrorAction Stop | ForEach-Object { [uint32]$_.Id }) }
catch { $processIds = @() }
if ($processIds.Count -eq 0) {
  Write-Output "no process named '$Process' - is the app running?"
  exit 2
}

$best = $null
$bestRect = $null
foreach ($procId in $processIds) {
  foreach ($handle in [NativeWindow]::VisibleForPid($procId)) {
    $rect = New-Object NativeWindow+RECT
    [void][NativeWindow]::GetWindowRect($handle, [ref]$rect)
    $width = $rect.Right - $rect.Left
    $height = $rect.Bottom - $rect.Top
    if ($width -le 200 -or $height -le 200 -or $rect.Left -lt -10000) { continue }
    $area = $width * $height
    $current = if ($best) { ($bestRect.Right - $bestRect.Left) * ($bestRect.Bottom - $bestRect.Top) } else { 0 }
    if ($area -gt $current) { $best = $handle; $bestRect = $rect }
  }
}

if (-not $best) {
  Write-Output "no on-screen window for '$Process' - the app has to be visible, not minimised"
  exit 2
}

$width = $bestRect.Right - $bestRect.Left
$height = $bestRect.Bottom - $bestRect.Top
$bitmap = New-Object System.Drawing.Bitmap $width, $height
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$dc = $graphics.GetHdc()
$rendered = [NativeWindow]::PrintWindow($best, $dc, 2)   # 2 = PW_RENDERFULLCONTENT
$graphics.ReleaseHdc($dc)
$graphics.Dispose()
$bitmap.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)

Write-Output ("title='{0}' rect={1},{2} {3}x{4} rendered={5} bytes={6}" -f `
  [NativeWindow]::Title($best), $bestRect.Left, $bestRect.Top, $width, $height, $rendered, (Get-Item $Out).Length)

# A few samples so the caller can see immediately whether the image is the app or something else.
foreach ($point in @(@(40, 300), @(300, 30), @(1200, 300), @(1000, 700))) {
  $x = [Math]::Min($point[0], $width - 1)
  $y = [Math]::Min($point[1], $height - 1)
  $pixel = $bitmap.GetPixel($x, $y)
  Write-Output ("  ({0},{1}) = #{2:x2}{3:x2}{4:x2}" -f $x, $y, $pixel.R, $pixel.G, $pixel.B)
}

$bitmap.Dispose()
