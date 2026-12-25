# Builds dist\LightsOut.exe and dist\LightsOut.scr from ..\lights-out-gallery.html
# Needs only what ships with Windows (.NET Framework 4.x C# compiler) plus the WebView2 SDK package,
# which this script downloads once from nuget.org into build\pkg.
param([string]$Version, [string]$OutDir)  # both optional: another version number or folder, for testing the updater
$ErrorActionPreference = 'Stop'
$here  = Split-Path -Parent $MyInvocation.MyCommand.Path
$build = Join-Path $here 'build'
$dist  = if ($OutDir) { $OutDir } else { Join-Path $here 'dist' }
$pkg   = Join-Path $build 'pkg'
$ver   = '1.0.2903.40'
New-Item -ItemType Directory -Force $build, $dist | Out-Null

# 1. WebView2 SDK (Microsoft's official package)
$core = Join-Path $pkg 'lib\net462\Microsoft.Web.WebView2.Core.dll'
if (-not (Test-Path $core)) {
    $nupkg = Join-Path $build "webview2.$ver.zip"
    Invoke-WebRequest "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/$ver" -OutFile $nupkg -UseBasicParsing
    if (Test-Path $pkg) { Remove-Item -Recurse -Force $pkg }
    Expand-Archive $nupkg -DestinationPath $pkg
}
$winforms = Join-Path $pkg 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'
$loader   = Join-Path $pkg 'runtimes\win-x64\native\WebView2Loader.dll'

# 2. Pixel font (Silkscreen, SIL Open Font License) so the app looks right offline; cached in build\fonts
$fontDir = Join-Path $build 'fonts'
New-Item -ItemType Directory -Force $fontDir | Out-Null
$faces = ''
foreach ($wt in 400, 700) {
    $ff = Join-Path $fontDir "silkscreen-$wt.woff2"
    if (-not (Test-Path $ff)) {
        $css = (Invoke-WebRequest "https://fonts.googleapis.com/css2?family=Silkscreen:wght@$wt&display=swap" -UseBasicParsing `
                 -UserAgent 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36').Content
        $urls = [regex]::Matches($css, 'url\((https://[^)]+\.woff2)\)') | ForEach-Object { $_.Groups[1].Value }
        Invoke-WebRequest ($urls | Select-Object -Last 1) -OutFile $ff -UseBasicParsing   # last block is the basic Latin range
    }
    $b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($ff))
    $faces += "@font-face{font-family:'Silkscreen';font-style:normal;font-weight:$wt;font-display:block;src:url(data:font/woff2;base64,$b64) format('woff2')}"
}

# 3. Wrap the artifact page in a full HTML document (fonts inlined, no network needed)
$body = Get-Content -Raw -Encoding UTF8 (Join-Path $here '..\lights-out-gallery.html')
$body = [regex]::Replace($body, '<link rel="(preconnect|stylesheet)" href="https://fonts\.googleapis\.com[^>]*>\r?\n?', '')
$doc = "<!doctype html>`n<html lang=`"en`"><head><meta charset=`"utf-8`"><meta name=`"viewport`" content=`"width=device-width, initial-scale=1`">" +
       "<style>$faces body{margin:0}[hidden]{display:none!important}img{max-width:100%}</style></head><body>`n" + $body + "`n</body></html>"
[IO.File]::WriteAllText((Join-Path $build 'index.html'), $doc, (New-Object Text.UTF8Encoding $false))

# 4. App icon: a glowing amber moon on a dark screen (PNG-in-ICO, 256 and 32 px)
Add-Type -AssemblyName System.Drawing
function New-IconPng([int]$s) {
    $bmp = New-Object Drawing.Bitmap $s, $s
    $g = [Drawing.Graphics]::FromImage($bmp); $g.SmoothingMode = 'AntiAlias'
    $r = [int]($s * .12)
    $path = New-Object Drawing.Drawing2D.GraphicsPath
    $path.AddArc(0,0,$r*2,$r*2,180,90); $path.AddArc($s-$r*2-1,0,$r*2,$r*2,270,90)
    $path.AddArc($s-$r*2-1,$s-$r*2-1,$r*2,$r*2,0,90); $path.AddArc(0,$s-$r*2-1,$r*2,$r*2,90,90); $path.CloseFigure()
    $g.FillPath((New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(255,20,24,41))), $path)
    $m = $s * .56; $o = ($s - $m) / 2
    $g.FillEllipse((New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(255,255,179,71))), $o, $o, $m, $m)
    $g.FillEllipse((New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(255,20,24,41))), $o + $m*.32, $o - $m*.08, $m*.85, $m*.85)
    $ms = New-Object IO.MemoryStream; $bmp.Save($ms, [Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose()
    return ,$ms.ToArray()
}
$pngs = @((New-IconPng 256), (New-IconPng 32)); $sizes = @(0, 32)
$ico = New-Object IO.MemoryStream; $w = New-Object IO.BinaryWriter $ico
$w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]$pngs.Count)
$offset = 6 + 16 * $pngs.Count
for ($i = 0; $i -lt $pngs.Count; $i++) {
    $w.Write([byte]$sizes[$i]); $w.Write([byte]$sizes[$i]); $w.Write([byte]0); $w.Write([byte]0)
    $w.Write([UInt16]1); $w.Write([UInt16]32); $w.Write([UInt32]$pngs[$i].Length); $w.Write([UInt32]$offset)
    $offset += $pngs[$i].Length
}
foreach ($p in $pngs) { $w.Write($p) }
$w.Flush(); [IO.File]::WriteAllBytes((Join-Path $build 'lightsout.ico'), $ico.ToArray())

# 5. Compile (the version number is kept in one place for both systems: lights-out-linux\package.json)
if (-not $Version) { $Version = (Get-Content -Raw (Join-Path $here '..\lights-out-linux\package.json') | ConvertFrom-Json).version }
$info = Join-Path $build 'AssemblyInfo.cs'
@"
using System.Reflection;
[assembly: AssemblyTitle("Lights Out")]
[assembly: AssemblyProduct("Lights Out")]
[assembly: AssemblyVersion("$Version.0")]
[assembly: AssemblyFileVersion("$Version.0")]
"@ | Set-Content -Encoding UTF8 $info
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$exe = Join-Path $dist 'LightsOut.exe'
& $csc /nologo /target:winexe /platform:x64 /optimize+ "/out:$exe" `
    "/win32icon:$(Join-Path $build 'lightsout.ico')" "/win32manifest:$(Join-Path $here 'src\app.manifest')" `
    "/r:$core" "/r:$winforms" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll `
    "/resource:$(Join-Path $build 'index.html'),index.html" `
    "/resource:$core,Microsoft.Web.WebView2.Core.dll" `
    "/resource:$winforms,Microsoft.Web.WebView2.WinForms.dll" `
    "/resource:$loader,WebView2Loader.dll" `
    (Join-Path $here 'src\Program.cs') $info
if ($LASTEXITCODE -ne 0) { throw "Compile failed" }
Copy-Item $exe (Join-Path $dist 'LightsOut.scr') -Force
Get-Item $exe, (Join-Path $dist 'LightsOut.scr') | Select-Object Name, Length
