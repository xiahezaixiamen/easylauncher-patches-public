param(
  [string]$PreviewTarget = '',
  [string]$PreviewOut = '',
  [string]$HostExe = '',
  [string]$HostVersion = '',
  [int]$HostPid = 0
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

try {
  Add-Type -Namespace NativeUi -Name Dpi -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool SetProcessDPIAware();
'@ -ErrorAction SilentlyContinue
  [void][NativeUi.Dpi]::SetProcessDPIAware()
} catch {}

try {
  [System.Windows.Forms.Application]::EnableVisualStyles()
  [System.Windows.Forms.Application]::SetCompatibleTextRenderingDefault($false)
} catch {}

$script:DpiScale = 1.0
try {
  $tmpG = [System.Drawing.Graphics]::FromHwnd([IntPtr]::Zero)
  $script:DpiScale = [Math]::Max(1.0, ($tmpG.DpiX / 96.0))
  $tmpG.Dispose()
} catch {
  $script:DpiScale = 1.0
}

function S([double]$v) { return [int][Math]::Round($v * $script:DpiScale) }
function SF([double]$v) { return [float]($v * $script:DpiScale) }

$CoreDir = $PSScriptRoot
$PkgRoot = (Split-Path -Parent $CoreDir).TrimEnd('\')
$PatcherJs = Join-Path $CoreDir 'patcher.js'
$ReadmeTxt = Join-Path $PkgRoot '使用说明.txt'
$UpdaterPs1 = Join-Path $CoreDir 'updater.ps1'
$UpdateCfgPath = Join-Path $CoreDir 'update.json'

$script:UpdaterConfig = $null
$script:LocalVersion = '2.5.13'
$script:DisplayVersion = '2.5.13'
$script:LatestUpdate = $null
$script:UpdateCheckRunning = $false
$script:UpdatePs = $null
$script:UpdateAsync = $null
$script:UpdateTimer = $null
$script:UpdateSilent = $true
if (Test-Path -LiteralPath $UpdaterPs1) {
  try {
    . $UpdaterPs1
    $script:UpdaterConfig = Get-UpdaterConfig $UpdateCfgPath
    if (-not [string]::IsNullOrWhiteSpace($HostVersion)) {
      $script:LocalVersion = ConvertTo-CleanVersionString $HostVersion
    } elseif ($null -ne $script:UpdaterConfig -and -not [string]::IsNullOrWhiteSpace([string]$script:UpdaterConfig.currentVersion)) {
      $script:LocalVersion = ConvertTo-CleanVersionString ([string]$script:UpdaterConfig.currentVersion)
    }
    $script:DisplayVersion = if ($script:LocalVersion -match '^(\d+\.\d+\.\d+)\.0$') { $Matches[1] } else { $script:LocalVersion }
  } catch {
    $script:UpdaterConfig = $null
  }
}

function Enable-DoubleBuffer($ctrl) {
  try {
    $prop = $ctrl.GetType().GetProperty('DoubleBuffered', [System.Reflection.BindingFlags]'Instance,NonPublic')
    if ($prop) { $prop.SetValue($ctrl, $true, $null) }
  } catch {}
}

function New-RoundPath([System.Drawing.RectangleF]$rect, [float]$radius) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = [Math]::Min($radius * 2.0, [Math]::Min($rect.Width, $rect.Height))
  if ($d -le 0.5) {
    $path.AddRectangle($rect)
    return $path
  }
  $path.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
  $path.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
  $path.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
  $path.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Test-LauncherDir([string]$dir) {
  if ([string]::IsNullOrWhiteSpace($dir)) { return $false }
  $d = $dir.TrimEnd('\')
  return (Test-Path -LiteralPath (Join-Path $d 'EasyLauncher.exe')) -and (Test-Path -LiteralPath (Join-Path $d 'resources\app.asar'))
}

function Find-DefaultLauncherDir {
  $cur = $PkgRoot
  for ($i = 0; $i -lt 6; $i++) {
    if ([string]::IsNullOrWhiteSpace($cur)) { break }
    if (Test-LauncherDir $cur) { return $cur.TrimEnd('\') }
    $next = Split-Path -Parent $cur
    if ([string]::IsNullOrWhiteSpace($next) -or $next -eq $cur) { break }
    $cur = $next
  }
  return ''
}

function Invoke-PatcherSync([string]$launcherDir, [string]$cmd, [string]$features = $null) {
  $d = $launcherDir.TrimEnd('\')
  $exe = Join-Path $d 'EasyLauncher.exe'
  $argStr = '"{0}" {1} --target "{2}"' -f $PatcherJs, $cmd, $d
  if ($null -ne $features) {
    $argStr += ' --features "{0}"' -f $features
  }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $exe
  $psi.Arguments = $argStr
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $psi.EnvironmentVariables['ELECTRON_RUN_AS_NODE'] = '1'
  $psi.EnvironmentVariables['ELECTRON_NO_ASAR'] = '1'

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  [void]$proc.Start()
  $stdout = $proc.StandardOutput.ReadToEnd()
  $stderr = $proc.StandardError.ReadToEnd()
  $proc.WaitForExit()
  return @{ ExitCode = $proc.ExitCode; StdOut = $stdout; StdErr = $stderr }
}

function Test-LauncherRunning {
  $procs = Get-Process -Name 'EasyLauncher' -ErrorAction SilentlyContinue
  return ($null -ne $procs -and @($procs).Count -gt 0)
}

function New-ModernButton([string]$text, [int]$x, [int]$y, [int]$w, [int]$h, [hashtable]$style) {
  $btn = New-Object System.Windows.Forms.Button
  $btn.Text = $text
  $btn.Location = New-Object System.Drawing.Point((S $x), (S $y))
  $btn.Size = New-Object System.Drawing.Size((S $w), (S $h))
  $btn.FlatStyle = 'Flat'
  $btn.FlatAppearance.BorderSize = 0
  $btn.Cursor = [System.Windows.Forms.Cursors]::Hand
  $btn.TabStop = $true
  $btn.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', $style.FontSize, $style.FontStyle)
  $btn.Tag = @{ Style = $style; Hover = $false; Down = $false }
  Enable-DoubleBuffer $btn

  $btn.Add_MouseEnter({ $this.Tag.Hover = $true; $this.Invalidate() })
  $btn.Add_MouseLeave({ $this.Tag.Hover = $false; $this.Tag.Down = $false; $this.Invalidate() })
  $btn.Add_MouseDown({ $this.Tag.Down = $true; $this.Invalidate() })
  $btn.Add_MouseUp({ $this.Tag.Down = $false; $this.Invalidate() })
  $btn.Add_EnabledChanged({
    $this.Cursor = if ($this.Enabled) { [System.Windows.Forms.Cursors]::Hand } else { [System.Windows.Forms.Cursors]::Default }
    $this.Invalidate()
  })

  $btn.Add_Paint({
    param($sender, $e)
    $g = $e.Graphics
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
    $st = $sender.Tag.Style
    $bgParent = if ($sender.Parent) { $sender.Parent.BackColor } else { [System.Drawing.Color]::FromArgb(246, 247, 249) }
    $g.Clear($bgParent)

    if (-not $sender.Enabled) {
      $fill = $st.DisabledBg
      $border = $st.DisabledBorder
      $fg = $st.DisabledFg
    } elseif ($sender.Tag.Down) {
      $fill = $st.DownBg
      $border = $st.HoverBorder
      $fg = $st.Fg
    } elseif ($sender.Tag.Hover) {
      $fill = $st.HoverBg
      $border = $st.HoverBorder
      $fg = $st.Fg
    } else {
      $fill = $st.Bg
      $border = $st.Border
      $fg = $st.Fg
    }

    $rect = New-Object System.Drawing.RectangleF(0.6, 0.6, ($sender.Width - 1.8), ($sender.Height - 1.8))
    $path = New-RoundPath $rect (SF $st.Radius)
    $brush = New-Object System.Drawing.SolidBrush($fill)
    $g.FillPath($brush, $path)
    $brush.Dispose()

    if ($border -ne [System.Drawing.Color]::Transparent) {
      $pen = New-Object System.Drawing.Pen($border, (SF 1.0))
      $g.DrawPath($pen, $path)
      $pen.Dispose()
    }
    $path.Dispose()

    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
    $sf.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
    $tb = New-Object System.Drawing.SolidBrush($fg)
    $textRect = New-Object System.Drawing.RectangleF(0, 0, $sender.Width, $sender.Height)
    $g.DrawString($sender.Text, $sender.Font, $tb, $textRect, $sf)
    $tb.Dispose()
    $sf.Dispose()
  })
  return $btn
}

# ===== Minimal Light Palette =====
$C_PageBg     = [System.Drawing.Color]::FromArgb(246, 247, 249)
$C_CardBg     = [System.Drawing.Color]::White
$C_CardBorder = [System.Drawing.Color]::FromArgb(229, 231, 235)
$C_TextMain   = [System.Drawing.Color]::FromArgb(17, 24, 39)
$C_TextSub    = [System.Drawing.Color]::FromArgb(107, 114, 128)
$C_TextMuted  = [System.Drawing.Color]::FromArgb(156, 163, 175)
$C_Accent     = [System.Drawing.Color]::FromArgb(37, 99, 235)
$C_AccentSoft = [System.Drawing.Color]::FromArgb(239, 246, 255)
$C_Success    = [System.Drawing.Color]::FromArgb(5, 150, 105)
$C_Warn       = [System.Drawing.Color]::FromArgb(180, 83, 9)
$C_Error      = [System.Drawing.Color]::FromArgb(185, 28, 28)
$C_LogBg      = [System.Drawing.Color]::White
$C_LogFg      = [System.Drawing.Color]::FromArgb(55, 65, 81)

# ===== Button Styles =====
$stylePrimary = @{
  Bg             = [System.Drawing.Color]::FromArgb(37, 99, 235)
  HoverBg        = [System.Drawing.Color]::FromArgb(29, 78, 216)
  DownBg         = [System.Drawing.Color]::FromArgb(30, 64, 175)
  DisabledBg     = [System.Drawing.Color]::FromArgb(191, 219, 254)
  Border         = [System.Drawing.Color]::Transparent
  HoverBorder    = [System.Drawing.Color]::Transparent
  DisabledBorder = [System.Drawing.Color]::Transparent
  Fg             = [System.Drawing.Color]::White
  DisabledFg     = [System.Drawing.Color]::White
  Radius         = 8
  FontSize       = 9.2
  FontStyle      = [System.Drawing.FontStyle]::Bold
}

$styleSubBtn = @{
  Bg             = [System.Drawing.Color]::FromArgb(249, 250, 251)
  HoverBg        = [System.Drawing.Color]::FromArgb(243, 244, 246)
  DownBg         = [System.Drawing.Color]::FromArgb(229, 231, 235)
  DisabledBg     = [System.Drawing.Color]::FromArgb(249, 250, 251)
  Border         = [System.Drawing.Color]::FromArgb(229, 231, 235)
  HoverBorder    = [System.Drawing.Color]::FromArgb(209, 213, 219)
  DisabledBorder = [System.Drawing.Color]::FromArgb(243, 244, 246)
  Fg             = [System.Drawing.Color]::FromArgb(55, 65, 81)
  DisabledFg     = [System.Drawing.Color]::FromArgb(156, 163, 175)
  Radius         = 7
  FontSize       = 8.4
  FontStyle      = [System.Drawing.FontStyle]::Regular
}

$styleGhostDanger = @{
  Bg             = [System.Drawing.Color]::White
  HoverBg        = [System.Drawing.Color]::FromArgb(254, 242, 242)
  DownBg         = [System.Drawing.Color]::FromArgb(254, 226, 226)
  DisabledBg     = [System.Drawing.Color]::FromArgb(249, 250, 251)
  Border         = [System.Drawing.Color]::FromArgb(229, 231, 235)
  HoverBorder    = [System.Drawing.Color]::FromArgb(248, 113, 113)
  DisabledBorder = [System.Drawing.Color]::FromArgb(243, 244, 246)
  Fg             = [System.Drawing.Color]::FromArgb(185, 28, 28)
  DisabledFg     = [System.Drawing.Color]::FromArgb(156, 163, 175)
  Radius         = 8
  FontSize       = 9.0
  FontStyle      = [System.Drawing.FontStyle]::Regular
}

$styleNeutral = @{
  Bg             = [System.Drawing.Color]::White
  HoverBg        = [System.Drawing.Color]::FromArgb(243, 244, 246)
  DownBg         = [System.Drawing.Color]::FromArgb(229, 231, 235)
  DisabledBg     = [System.Drawing.Color]::FromArgb(249, 250, 251)
  Border         = [System.Drawing.Color]::FromArgb(229, 231, 235)
  HoverBorder    = [System.Drawing.Color]::FromArgb(209, 213, 219)
  DisabledBorder = [System.Drawing.Color]::FromArgb(243, 244, 246)
  Fg             = [System.Drawing.Color]::FromArgb(55, 65, 81)
  DisabledFg     = [System.Drawing.Color]::FromArgb(156, 163, 175)
  Radius         = 8
  FontSize       = 9.0
  FontStyle      = [System.Drawing.FontStyle]::Regular
}

# ===== Main Form (640 x 622 logical px; up to 8 features visible in a 2x4 grid) =====
$form = New-Object System.Windows.Forms.Form
$form.Text = 'EasyLauncher 功能补丁'
$form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::None
$form.ClientSize = New-Object System.Drawing.Size((S 640), (S 622))
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
$form.BackColor = $C_PageBg
Enable-DoubleBuffer $form

# ===== Clean White Header =====
$script:BadgeState = @{
  Text = '检测中'
  Bg   = [System.Drawing.Color]::FromArgb(243, 244, 246)
  Fg   = [System.Drawing.Color]::FromArgb(75, 85, 99)
  Dot  = [System.Drawing.Color]::FromArgb(156, 163, 175)
}

$pnlHeader = New-Object System.Windows.Forms.Panel
$pnlHeader.Location = New-Object System.Drawing.Point(0, 0)
$pnlHeader.Size = New-Object System.Drawing.Size((S 640), (S 66))
$pnlHeader.BackColor = [System.Drawing.Color]::White
Enable-DoubleBuffer $pnlHeader
$pnlHeader.Add_Paint({
  param($sender, $e)
  $g = $e.Graphics
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
  $g.Clear([System.Drawing.Color]::White)

  # Subtle hairline divider
  $divPen = New-Object System.Drawing.Pen($C_CardBorder, (SF 1.0))
  $g.DrawLine($divPen, 0, ($sender.Height - 1), $sender.Width, ($sender.Height - 1))
  $divPen.Dispose()

  # Accent pill marker beside title
  $markRect = New-Object System.Drawing.RectangleF((SF 20), (SF 19), (SF 4), (SF 28))
  $markPath = New-RoundPath $markRect (SF 2)
  $markBrush = New-Object System.Drawing.SolidBrush($C_Accent)
  $g.FillPath($markBrush, $markPath)
  $markBrush.Dispose(); $markPath.Dispose()

  $fTitle = New-Object System.Drawing.Font('Microsoft YaHei UI', 12.5, [System.Drawing.FontStyle]::Bold)
  $fSub   = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.2)
  $bMain  = New-Object System.Drawing.SolidBrush($C_TextMain)
  $bSub   = New-Object System.Drawing.SolidBrush($C_TextSub)
  $g.DrawString('EasyLauncher 功能补丁', $fTitle, $bMain, (SF 32), (SF 13))
  $g.DrawString("按需启用 · 自动备份原版 · v$($script:DisplayVersion)", $fSub, $bSub, (SF 33), (SF 38))
  $fTitle.Dispose(); $fSub.Dispose(); $bMain.Dispose(); $bSub.Dispose()

  # Status pill
  $fBadge = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.2, [System.Drawing.FontStyle]::Bold)
  $bs = $script:BadgeState
  $sz = $g.MeasureString($bs.Text, $fBadge)
  $pw = [Math]::Min((S 228), [Math]::Max((S 86), ([int][Math]::Ceiling($sz.Width) + (S 34))))
  $ph = S 28
  $px = $sender.Width - $pw - (S 20)
  $py = S 19
  $prect = New-Object System.Drawing.RectangleF($px, $py, $pw, $ph)
  $ppath = New-RoundPath $prect (SF 14)
  $pbg = New-Object System.Drawing.SolidBrush($bs.Bg)
  $g.FillPath($pbg, $ppath)
  $pbg.Dispose(); $ppath.Dispose()

  $dotSz = SF 7
  $dotBrush = New-Object System.Drawing.SolidBrush($bs.Dot)
  $g.FillEllipse($dotBrush, ($px + (SF 12)), ($py + (($ph - $dotSz) / 2.0)), $dotSz, $dotSz)
  $dotBrush.Dispose()

  $pfg = New-Object System.Drawing.SolidBrush($bs.Fg)
  $sf = New-Object System.Drawing.StringFormat
  $sf.Alignment = [System.Drawing.StringAlignment]::Near
  $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
  $sf.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter
  $sf.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
  $trect = New-Object System.Drawing.RectangleF(($px + (SF 24)), $py, ($pw - (SF 32)), $ph)
  $g.DrawString($bs.Text, $fBadge, $pfg, $trect, $sf)
  $pfg.Dispose(); $sf.Dispose(); $fBadge.Dispose()
})
$form.Controls.Add($pnlHeader)

# ===== Compact Directory Bar =====
$cardDir = New-Object System.Windows.Forms.Panel
$cardDir.Location = New-Object System.Drawing.Point((S 20), (S 80))
$cardDir.Size = New-Object System.Drawing.Size((S 600), (S 44))
$cardDir.BackColor = $C_CardBg
Enable-DoubleBuffer $cardDir
$cardDir.Add_Paint({
  param($sender, $e)
  $g = $e.Graphics
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear($C_PageBg)
  $r = New-Object System.Drawing.RectangleF(0.6, 0.6, ($sender.Width - 1.8), ($sender.Height - 1.8))
  $p = New-RoundPath $r (SF 9)
  $b = New-Object System.Drawing.SolidBrush($C_CardBg)
  $pen = New-Object System.Drawing.Pen($C_CardBorder, (SF 1.0))
  $g.FillPath($b, $p); $g.DrawPath($pen, $p)
  $b.Dispose(); $pen.Dispose(); $p.Dispose()

  # Subtle divider before buttons
  $sep = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(243, 244, 246), (SF 1.0))
  $g.DrawLine($sep, (SF 460), (SF 9), (SF 460), (SF 35))
  $sep.Dispose()
})
$form.Controls.Add($cardDir)

$lblDirTitle = New-Object System.Windows.Forms.Label
$lblDirTitle.Text = '目录'
$lblDirTitle.Location = New-Object System.Drawing.Point((S 14), (S 11))
$lblDirTitle.Size = New-Object System.Drawing.Size((S 36), (S 22))
$lblDirTitle.TextAlign = 'MiddleLeft'
$lblDirTitle.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.5, [System.Drawing.FontStyle]::Bold)
$lblDirTitle.ForeColor = $C_TextSub
$lblDirTitle.BackColor = $C_CardBg
$cardDir.Controls.Add($lblDirTitle)

$txtDir = New-Object System.Windows.Forms.TextBox
$txtDir.Location = New-Object System.Drawing.Point((S 52), (S 13))
$txtDir.Size = New-Object System.Drawing.Size((S 398), (S 20))
$txtDir.BorderStyle = 'None'
$txtDir.ReadOnly = $true
$txtDir.BackColor = $C_CardBg
$txtDir.ForeColor = $C_TextMain
$txtDir.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.8)
$cardDir.Controls.Add($txtDir)

$btnBrowse = New-ModernButton '浏览' 469 7 60 30 $styleSubBtn
$cardDir.Controls.Add($btnBrowse)

$btnRefresh = New-ModernButton '刷新' 534 7 58 30 $styleSubBtn
$cardDir.Controls.Add($btnRefresh)

# ===== Feature Grid Section (2 x 4 cards, zero scrolling up to 8 features) =====
$lblFeatHeader = New-Object System.Windows.Forms.Label
$lblFeatHeader.Text = '扩展功能'
$lblFeatHeader.Location = New-Object System.Drawing.Point((S 22), (S 136))
$lblFeatHeader.Size = New-Object System.Drawing.Size((S 120), (S 20))
$lblFeatHeader.TextAlign = 'MiddleLeft'
$lblFeatHeader.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9.0, [System.Drawing.FontStyle]::Bold)
$lblFeatHeader.ForeColor = $C_TextMain
$lblFeatHeader.BackColor = $C_PageBg
$form.Controls.Add($lblFeatHeader)

$lblFeatCount = New-Object System.Windows.Forms.Label
$lblFeatCount.Text = ''
$lblFeatCount.Location = New-Object System.Drawing.Point((S 420), (S 136))
$lblFeatCount.Size = New-Object System.Drawing.Size((S 198), (S 20))
$lblFeatCount.TextAlign = 'MiddleRight'
$lblFeatCount.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.2)
$lblFeatCount.ForeColor = $C_TextSub
$lblFeatCount.BackColor = $C_PageBg
$form.Controls.Add($lblFeatCount)

$pnlFeatures = New-Object System.Windows.Forms.Panel
$pnlFeatures.Location = New-Object System.Drawing.Point((S 20), (S 160))
$pnlFeatures.Size = New-Object System.Drawing.Size((S 600), (S 298))
$pnlFeatures.AutoScroll = $false
$pnlFeatures.BackColor = $C_PageBg
Enable-DoubleBuffer $pnlFeatures
$form.Controls.Add($pnlFeatures)

# ===== Action Buttons =====
$btnApply = New-ModernButton '应用所选功能' 20 469 152 38 $stylePrimary
$form.Controls.Add($btnApply)

$btnRestore = New-ModernButton '还原原版' 182 469 104 38 $styleGhostDanger
$form.Controls.Add($btnRestore)

$btnClose = New-ModernButton '关闭' 540 469 80 38 $styleNeutral
$btnClose.Add_Click({ $form.Close() })
$form.Controls.Add($btnClose)

# ===== Compact Light Log Box =====
$lblLogTitle = New-Object System.Windows.Forms.Label
$lblLogTitle.Text = '运行日志'
$lblLogTitle.Location = New-Object System.Drawing.Point((S 22), (S 517))
$lblLogTitle.Size = New-Object System.Drawing.Size((S 80), (S 18))
$lblLogTitle.TextAlign = 'MiddleLeft'
$lblLogTitle.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.1, [System.Drawing.FontStyle]::Bold)
$lblLogTitle.ForeColor = $C_TextSub
$lblLogTitle.BackColor = $C_PageBg
$form.Controls.Add($lblLogTitle)

$lblUpdateNote = New-Object System.Windows.Forms.Label
$lblUpdateNote.Text = '启动器更新有一定几率导致安装失败，请耐心等待更新'
$lblUpdateNote.Location = New-Object System.Drawing.Point((S 120), (S 517))
$lblUpdateNote.Size = New-Object System.Drawing.Size((S 498), (S 18))
$lblUpdateNote.TextAlign = 'MiddleRight'
$lblUpdateNote.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 7.8)
$lblUpdateNote.ForeColor = $C_Warn
$lblUpdateNote.BackColor = $C_PageBg
$form.Controls.Add($lblUpdateNote)

$cardLog = New-Object System.Windows.Forms.Panel
$cardLog.Location = New-Object System.Drawing.Point((S 20), (S 537))
$cardLog.Size = New-Object System.Drawing.Size((S 600), (S 48))
$cardLog.BackColor = $C_LogBg
Enable-DoubleBuffer $cardLog
$cardLog.Add_Paint({
  param($sender, $e)
  $g = $e.Graphics
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear($C_PageBg)
  $r = New-Object System.Drawing.RectangleF(0.6, 0.6, ($sender.Width - 1.8), ($sender.Height - 1.8))
  $p = New-RoundPath $r (SF 8)
  $b = New-Object System.Drawing.SolidBrush($C_LogBg)
  $pen = New-Object System.Drawing.Pen($C_CardBorder, (SF 1.0))
  $g.FillPath($b, $p); $g.DrawPath($pen, $p)
  $b.Dispose(); $pen.Dispose(); $p.Dispose()
})
$form.Controls.Add($cardLog)

$txtLog = New-Object System.Windows.Forms.TextBox
$txtLog.Location = New-Object System.Drawing.Point((S 12), (S 7))
$txtLog.Size = New-Object System.Drawing.Size((S 576), (S 34))
$txtLog.BorderStyle = 'None'
$txtLog.Multiline = $true
$txtLog.ReadOnly = $true
$txtLog.ScrollBars = 'None'
$txtLog.BackColor = $C_LogBg
$txtLog.ForeColor = $C_LogFg
$txtLog.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.1)
$cardLog.Controls.Add($txtLog)

# ===== Minimal Footer =====
$lblHint = New-Object System.Windows.Forms.Label
$lblHint.Text = '制作者：陈十一 · 仅改动 app.asar · 自动备份原版'
$lblHint.Location = New-Object System.Drawing.Point((S 22), (S 593))
$lblHint.Size = New-Object System.Drawing.Size((S 370), (S 20))
$lblHint.TextAlign = 'MiddleLeft'
$lblHint.ForeColor = $C_TextMuted
$lblHint.BackColor = $C_PageBg
$lblHint.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 7.9)
$form.Controls.Add($lblHint)

$lnkUpdate = New-Object System.Windows.Forms.LinkLabel
$lnkUpdate.Text = '检查更新'
$lnkUpdate.Location = New-Object System.Drawing.Point((S 414), (S 593))
$lnkUpdate.Size = New-Object System.Drawing.Size((S 122), (S 20))
$lnkUpdate.TextAlign = 'MiddleRight'
$lnkUpdate.LinkColor = $C_Accent
$lnkUpdate.ActiveLinkColor = [System.Drawing.Color]::FromArgb(29, 78, 216)
$lnkUpdate.LinkBehavior = [System.Windows.Forms.LinkBehavior]::HoverUnderline
$lnkUpdate.TabStop = $false
$lnkUpdate.BackColor = $C_PageBg
$lnkUpdate.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.0)
$form.Controls.Add($lnkUpdate)

$lnkReadme = New-Object System.Windows.Forms.LinkLabel
$lnkReadme.Text = '使用说明'
$lnkReadme.Location = New-Object System.Drawing.Point((S 544), (S 593))
$lnkReadme.Size = New-Object System.Drawing.Size((S 74), (S 20))
$lnkReadme.TextAlign = 'MiddleRight'
$lnkReadme.LinkColor = $C_TextSub
$lnkReadme.ActiveLinkColor = $C_TextMain
$lnkReadme.LinkBehavior = [System.Windows.Forms.LinkBehavior]::HoverUnderline
$lnkReadme.TabStop = $false
$lnkReadme.BackColor = $C_PageBg
$lnkReadme.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.0)
$lnkReadme.Add_LinkClicked({
  if (Test-Path -LiteralPath $ReadmeTxt) {
    Start-Process -FilePath $ReadmeTxt
  }
})
$form.Controls.Add($lnkReadme)

# ===== Updater Helpers =====
function Open-SafeHttpsPage([string]$Url) {
  if ([string]::IsNullOrWhiteSpace($Url)) { return }
  if ((Get-Command Test-HttpsUrl -ErrorAction SilentlyContinue) -and (Test-HttpsUrl $Url)) {
    Start-Process -FilePath $Url | Out-Null
  }
}

function Get-FallbackReleasePage {
  if ($null -ne $script:UpdaterConfig -and $null -ne $script:UpdaterConfig.releasePageUrls) {
    foreach ($p in @($script:UpdaterConfig.releasePageUrls)) {
      if ((Get-Command Test-HttpsUrl -ErrorAction SilentlyContinue) -and (Test-HttpsUrl ([string]$p))) {
        return ([string]$p).Trim()
      }
    }
  }
  return ''
}

function Stop-UpdateCheckJob {
  if ($null -ne $script:UpdateTimer) {
    try { $script:UpdateTimer.Stop(); $script:UpdateTimer.Dispose() } catch {}
    $script:UpdateTimer = $null
  }
  if ($null -ne $script:UpdatePs) {
    try { $script:UpdatePs.Stop() } catch {}
    try { $script:UpdatePs.Dispose() } catch {}
    $script:UpdatePs = $null
  }
  $script:UpdateAsync = $null
  $script:UpdateCheckRunning = $false
}

function Show-UpdateDialog($Info) {
  $canSelfUpdate = (-not [string]::IsNullOrWhiteSpace($HostExe)) -and (Test-Path -LiteralPath $HostExe)
  $pageUrl = if (-not [string]::IsNullOrWhiteSpace([string]$Info.Page)) { [string]$Info.Page } else { Get-FallbackReleasePage }
  $dispCur = if ($script:LocalVersion -match '^(\d+\.\d+\.\d+)\.0$') { $Matches[1] } else { $script:LocalVersion }
  $dispNew = if ([string]$Info.LatestVersion -match '^(\d+\.\d+\.\d+)\.0$') { $Matches[1] } else { [string]$Info.LatestVersion }

  $dlg = New-Object System.Windows.Forms.Form
  $dlg.Text = "发现新版本 v$dispNew"
  $dlg.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::None
  $dlg.ClientSize = New-Object System.Drawing.Size((S 440), (S 320))
  $dlg.StartPosition = 'CenterParent'
  $dlg.FormBorderStyle = 'FixedDialog'
  $dlg.MaximizeBox = $false
  $dlg.MinimizeBox = $false
  $dlg.BackColor = $C_PageBg
  $dlg.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
  Enable-DoubleBuffer $dlg

  $dlgHdr = New-Object System.Windows.Forms.Panel
  $dlgHdr.Location = New-Object System.Drawing.Point(0, 0)
  $dlgHdr.Size = New-Object System.Drawing.Size((S 440), (S 56))
  $dlgHdr.BackColor = [System.Drawing.Color]::White
  $dlgHdr.Add_Paint({
    param($sender, $e)
    $g = $e.Graphics
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
    $g.Clear([System.Drawing.Color]::White)
    $dp = New-Object System.Drawing.Pen($C_CardBorder, (SF 1.0))
    $g.DrawLine($dp, 0, ($sender.Height - 1), $sender.Width, ($sender.Height - 1))
    $dp.Dispose()
  })
  $dlg.Controls.Add($dlgHdr)

  $lblVer = New-Object System.Windows.Forms.Label
  $lblVer.Text = "发现新版本  v$dispCur  →  v$dispNew"
  $lblVer.Location = New-Object System.Drawing.Point((S 20), (S 16))
  $lblVer.Size = New-Object System.Drawing.Size((S 400), (S 24))
  $lblVer.ForeColor = $C_TextMain
  $lblVer.BackColor = [System.Drawing.Color]::White
  $lblVer.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 10.5, [System.Drawing.FontStyle]::Bold)
  $dlgHdr.Controls.Add($lblVer)

  $cardNotes = New-Object System.Windows.Forms.Panel
  $cardNotes.Location = New-Object System.Drawing.Point((S 20), (S 70))
  $cardNotes.Size = New-Object System.Drawing.Size((S 400), (S 162))
  $cardNotes.BackColor = [System.Drawing.Color]::White
  $cardNotes.Add_Paint({
    param($sender, $e)
    $g = $e.Graphics
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear($C_PageBg)
    $r = New-Object System.Drawing.RectangleF(0.6, 0.6, ($sender.Width - 1.8), ($sender.Height - 1.8))
    $p = New-RoundPath $r (SF 8)
    $b = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $pen = New-Object System.Drawing.Pen($C_CardBorder, (SF 1.0))
    $g.FillPath($b, $p); $g.DrawPath($pen, $p)
    $b.Dispose(); $pen.Dispose(); $p.Dispose()
  })
  $dlg.Controls.Add($cardNotes)

  $txtNotes = New-Object System.Windows.Forms.TextBox
  $txtNotes.Location = New-Object System.Drawing.Point((S 12), (S 10))
  $txtNotes.Size = New-Object System.Drawing.Size((S 376), (S 142))
  $txtNotes.BorderStyle = 'None'
  $txtNotes.Multiline = $true
  $txtNotes.ReadOnly = $true
  $txtNotes.ScrollBars = 'Vertical'
  $txtNotes.BackColor = [System.Drawing.Color]::White
  $txtNotes.ForeColor = $C_LogFg
  $txtNotes.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.6)
  $txtNotes.Text = if ([string]::IsNullOrWhiteSpace([string]$Info.Notes)) { '请点击下方按钮更新或查看发布页说明。' } else { ([string]$Info.Notes) -replace "`r?`n", [Environment]::NewLine }
  $cardNotes.Controls.Add($txtNotes)

  $lblDlgStatus = New-Object System.Windows.Forms.Label
  $lblDlgStatus.Text = if ($canSelfUpdate) { '将自动校验 SHA-256 与数字签名，通过后重启。' } else { '当前为压缩包模式，请点击「打开发布页」下载新版。' }
  $lblDlgStatus.Location = New-Object System.Drawing.Point((S 20), (S 240))
  $lblDlgStatus.Size = New-Object System.Drawing.Size((S 400), (S 20))
  $lblDlgStatus.ForeColor = $C_TextSub
  $lblDlgStatus.BackColor = $C_PageBg
  $lblDlgStatus.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.0)
  $dlg.Controls.Add($lblDlgStatus)

  $btnDoUpdate = New-ModernButton '立即更新' 20 268 128 36 $stylePrimary
  $btnDoUpdate.Enabled = $canSelfUpdate
  $dlg.Controls.Add($btnDoUpdate)

  $btnOpenPage = New-ModernButton '打开发布页' 158 268 128 36 $styleNeutral
  $btnOpenPage.Enabled = -not [string]::IsNullOrWhiteSpace($pageUrl)
  $dlg.Controls.Add($btnOpenPage)

  $btnCancel = New-ModernButton '稍后' 296 268 124 36 $styleNeutral
  $dlg.Controls.Add($btnCancel)

  $dlgState = @{ Ps = $null; Async = $null; Timer = $null; Closing = $false }

  $cleanupDl = {
    if ($null -ne $dlgState.Timer) {
      try { $dlgState.Timer.Stop(); $dlgState.Timer.Dispose() } catch {}
      $dlgState.Timer = $null
    }
    if ($null -ne $dlgState.Ps) {
      try { $dlgState.Ps.Stop() } catch {}
      try { $dlgState.Ps.Dispose() } catch {}
      $dlgState.Ps = $null
    }
    $dlgState.Async = $null
  }

  $btnOpenPage.Add_Click({ Open-SafeHttpsPage $pageUrl })
  $btnCancel.Add_Click({ $dlg.Close() })
  $dlg.Add_FormClosing({ $dlgState.Closing = $true; & $cleanupDl })

  $btnDoUpdate.Add_Click({
    if (-not $canSelfUpdate) { return }
    $btnDoUpdate.Enabled = $false
    $btnCancel.Enabled = $false
    $lblDlgStatus.ForeColor = $C_Accent
    $lblDlgStatus.Text = '正在下载并校验更新包，请稍候...'

    $tempPath = $HostExe + '.update.tmp'
    $ps = [PowerShell]::Create()
    [void]$ps.AddScript({
      param($ScriptPath, $ManifestObj, $CfgObj, $TmpOut)
      . $ScriptPath
      Invoke-DownloadAndVerifyUpdate $ManifestObj $CfgObj $TmpOut
    }).AddArgument($UpdaterPs1).AddArgument($Info).AddArgument($script:UpdaterConfig).AddArgument($tempPath)

    $dlgState.Ps = $ps
    $dlgState.Async = $ps.BeginInvoke()

    $tmr = New-Object System.Windows.Forms.Timer
    $tmr.Interval = 200
    $dlgState.Timer = $tmr
    $tmr.Add_Tick({
      if ($null -eq $dlgState.Async -or -not $dlgState.Async.IsCompleted) { return }
      $tmrRef = $dlgState.Timer
      $psRef = $dlgState.Ps
      $asyncRef = $dlgState.Async
      $dlgState.Timer = $null
      $dlgState.Ps = $null
      $dlgState.Async = $null
      if ($null -ne $tmrRef) { $tmrRef.Stop(); $tmrRef.Dispose() }

      $dlRes = $null
      try {
        $out = $psRef.EndInvoke($asyncRef)
        if ($null -ne $out -and $out.Count -gt 0) { $dlRes = $out[$out.Count - 1] }
      } catch {
        $dlRes = [PSCustomObject]@{ Ok = $false; Code = 'UPDATE_NETWORK'; Message = '下载或校验出错：' + $_.Exception.Message }
      } finally {
        try { $psRef.Dispose() } catch {}
      }

      if ($dlgState.Closing) { return }

      if ($null -ne $dlRes -and $dlRes.Ok) {
        $lblDlgStatus.ForeColor = $C_Success
        $lblDlgStatus.Text = '校验通过，正在自动替换并重启...'
        $dlg.Refresh()
        try {
          [void](Start-SelfReplaceAndRestart $dlRes.TempPath $HostExe $HostPid $PID)
          $dlg.Tag = 'UPDATING'
          $dlg.Close()
        } catch {
          $lblDlgStatus.ForeColor = $C_Error
          $lblDlgStatus.Text = '启动替换程序失败：' + $_.Exception.Message
          $btnDoUpdate.Enabled = $true
          $btnCancel.Enabled = $true
        }
      } else {
        $msg = if ($null -ne $dlRes -and -not [string]::IsNullOrWhiteSpace([string]$dlRes.Message)) { [string]$dlRes.Message } else { '下载失败，请稍后重试或打开发布页手动下载' }
        $lblDlgStatus.ForeColor = $C_Error
        $lblDlgStatus.Text = $msg
        $btnDoUpdate.Enabled = $canSelfUpdate
        $btnCancel.Enabled = $true
      }
    })
    $tmr.Start()
  })

  [void]$dlg.ShowDialog($form)
  $shouldRestart = ($dlg.Tag -eq 'UPDATING')
  $dlg.Dispose()
  if ($shouldRestart) {
    $form.Close()
  }
}

function Start-UpdateCheck([bool]$Silent = $true) {
  if ($script:UpdateCheckRunning -or $null -eq $script:UpdaterConfig) { return }
  if (-not (Test-Path -LiteralPath $UpdaterPs1)) { return }
  $script:UpdateCheckRunning = $true
  $script:UpdateSilent = $Silent
  if (-not $Silent) {
    $lnkUpdate.Text = '正在检查...'
    $lnkUpdate.LinkColor = $C_TextSub
    Append-Log '正在检查更新...'
  }

  $ps = [PowerShell]::Create()
  [void]$ps.AddScript({
    param($ScriptPath, $CfgObj, $LocalVer)
    . $ScriptPath
    Get-UpdateCheckResult $CfgObj $LocalVer
  }).AddArgument($UpdaterPs1).AddArgument($script:UpdaterConfig).AddArgument($script:LocalVersion)

  $script:UpdatePs = $ps
  $script:UpdateAsync = $ps.BeginInvoke()

  $tmr = New-Object System.Windows.Forms.Timer
  $tmr.Interval = 200
  $script:UpdateTimer = $tmr
  $tmr.Add_Tick({
    if ($null -eq $script:UpdateAsync -or -not $script:UpdateAsync.IsCompleted) { return }
    $psRef = $script:UpdatePs
    $asyncRef = $script:UpdateAsync
    $tmrRef = $script:UpdateTimer
    $wasSilent = $script:UpdateSilent
    $script:UpdateTimer = $null
    $script:UpdatePs = $null
    $script:UpdateAsync = $null
    $script:UpdateCheckRunning = $false
    if ($null -ne $tmrRef) {
      try { $tmrRef.Stop(); $tmrRef.Dispose() } catch {}
    }

    $res = $null
    try {
      $out = $psRef.EndInvoke($asyncRef)
      if ($null -ne $out -and $out.Count -gt 0) { $res = $out[$out.Count - 1] }
    } catch {
      $res = [PSCustomObject]@{ Ok = $false; Code = 'UPDATE_NETWORK'; HasUpdate = $false; Page = (Get-FallbackReleasePage); Message = '暂无法连接更新源，可打开发布页手动下载' }
    } finally {
      try { $psRef.Dispose() } catch {}
    }

    if ($null -ne $res -and $res.Ok -and $res.HasUpdate) {
      $script:LatestUpdate = $res
      $dispNew = if ([string]$res.LatestVersion -match '^(\d+\.\d+\.\d+)\.0$') { $Matches[1] } else { [string]$res.LatestVersion }
      $lnkUpdate.Text = "发现新版 v$dispNew"
      $lnkUpdate.LinkColor = $C_Success
      Append-Log "发现新版本 v$dispNew，点击底部「发现新版 v$dispNew」查看更新。"
      if (-not $wasSilent) {
        Show-UpdateDialog $res
      }
    } elseif ($null -ne $res -and $res.Ok) {
      $lnkUpdate.Text = '检查更新'
      $lnkUpdate.LinkColor = $C_Accent
      if (-not $wasSilent) {
        Append-Log "当前已是最新版本 v$($script:DisplayVersion)。"
        [System.Windows.Forms.MessageBox]::Show(
          "当前已是最新版本 v$($script:DisplayVersion)。",
          '检查更新',
          [System.Windows.Forms.MessageBoxButtons]::OK,
          [System.Windows.Forms.MessageBoxIcon]::Information
        ) | Out-Null
      }
    } else {
      $lnkUpdate.Text = '检查更新'
      $lnkUpdate.LinkColor = $C_Accent
      if (-not $wasSilent) {
        $msg = if ($null -ne $res -and -not [string]::IsNullOrWhiteSpace([string]$res.Message)) { [string]$res.Message } else { '暂无法连接更新源，可打开发布页手动下载' }
        $pageUrl = if ($null -ne $res -and -not [string]::IsNullOrWhiteSpace([string]$res.Page)) { [string]$res.Page } else { Get-FallbackReleasePage }
        Append-Log ('[更新] ' + $msg)
        if (-not [string]::IsNullOrWhiteSpace($pageUrl)) {
          $ans = [System.Windows.Forms.MessageBox]::Show(
            "$msg`n是否打开网页发布页手动下载？",
            '检查更新',
            [System.Windows.Forms.MessageBoxButtons]::YesNo,
            [System.Windows.Forms.MessageBoxIcon]::Information
          )
          if ($ans -eq [System.Windows.Forms.DialogResult]::Yes) {
            Open-SafeHttpsPage $pageUrl
          }
        }
      }
    }
  })
  $tmr.Start()
}

$lnkUpdate.Add_LinkClicked({
  if ($script:UpdateCheckRunning) { return }
  if ($null -ne $script:LatestUpdate -and $script:LatestUpdate.HasUpdate) {
    Show-UpdateDialog $script:LatestUpdate
  } else {
    Start-UpdateCheck $false
  }
})

# ===== State & Logic =====
$script:FeatureCards = [ordered]@{}
$script:CurrentStatus = $null
$script:IsBusy = $false

function Update-SelectedCount {
  $total = $script:FeatureCards.Count
  if ($total -eq 0) {
    $lblFeatCount.Text = ''
    return
  }
  $picked = 0
  foreach ($item in $script:FeatureCards.Values) {
    if ($item.Checked) { $picked++ }
  }
  $lblFeatCount.Text = "已选 $picked / $total"
}

function Set-HeaderBadge([string]$text, [System.Drawing.Color]$bg, [System.Drawing.Color]$fg, [System.Drawing.Color]$dot) {
  $script:BadgeState = @{ Text = $text; Bg = $bg; Fg = $fg; Dot = $dot }
  $pnlHeader.Invalidate()
}

function Append-Log([string]$line) {
  if ([string]::IsNullOrEmpty($line)) { return }
  $normalized = $line -replace "`r?`n", [Environment]::NewLine
  $txtLog.AppendText($normalized + [Environment]::NewLine)
  $txtLog.ScrollBars = if ($txtLog.Lines.Count -gt 2) { 'Vertical' } else { 'None' }
  $txtLog.SelectionStart = $txtLog.TextLength
  $txtLog.ScrollToCaret()
  $form.Refresh()
}

function Set-Busy([bool]$busy) {
  $script:IsBusy = $busy
  $btnBrowse.Enabled = -not $busy
  $btnRefresh.Enabled = -not $busy
  $btnApply.Enabled = (-not $busy) -and ($null -ne $script:CurrentStatus) -and $script:CurrentStatus.ok
  $btnRestore.Enabled = (-not $busy) -and ($null -ne $script:CurrentStatus) -and $script:CurrentStatus.ok -and $script:CurrentStatus.hasBackup
  foreach ($item in $script:FeatureCards.Values) {
    $item.Panel.Enabled = -not $busy
    $item.Panel.Invalidate()
  }
  $form.Cursor = if ($busy) { [System.Windows.Forms.Cursors]::WaitCursor } else { [System.Windows.Forms.Cursors]::Default }
  $form.Refresh()
}

function Render-Features($features, $checkedIds, $installedIds) {
  $pnlFeatures.Controls.Clear()
  $script:FeatureCards = [ordered]@{}
  $list = @($features)
  $installed = @($installedIds)
  $needsScroll = ($list.Count -gt 8)
  $pnlFeatures.AutoScroll = $needsScroll
  $totalW = if ($needsScroll) { 580 } else { 600 }
  $gapX = 12
  $gapY = 10
  $cardW = S ([int][Math]::Floor(($totalW - $gapX) / 2.0))
  $cardH = S 66

  $idx = 0
  foreach ($f in $list) {
    $col = $idx % 2
    $row = [int][Math]::Floor($idx / 2)
    $x = $col * ($cardW + (S $gapX))
    $y = $row * ($cardH + (S $gapY))
    $isChecked = ($checkedIds -contains $f.id)
    $isInstalled = ($installed -contains $f.id)

    $card = New-Object System.Windows.Forms.Panel
    $card.Location = New-Object System.Drawing.Point($x, $y)
    $card.Size = New-Object System.Drawing.Size($cardW, $cardH)
    $card.Cursor = [System.Windows.Forms.Cursors]::Hand
    Enable-DoubleBuffer $card

    $state = @{
      Id        = $f.id
      Name      = $f.name
      Desc      = $f.desc
      Checked   = $isChecked
      Installed = $isInstalled
      Hover     = $false
      Panel     = $card
    }
    $card.Tag = $state
    $script:FeatureCards[$f.id] = $state

    $card.Add_MouseEnter({ $this.Tag.Hover = $true; $this.Invalidate() })
    $card.Add_MouseLeave({ $this.Tag.Hover = $false; $this.Invalidate() })
    $card.Add_Click({
      if ($script:IsBusy) { return }
      $this.Tag.Checked = -not $this.Tag.Checked
      $this.Invalidate()
      Update-SelectedCount
    })

    $card.Add_Paint({
      param($sender, $e)
      $g = $e.Graphics
      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
      $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
      $g.Clear($C_PageBg)
      $st = $sender.Tag

      if ($st.Checked) {
        $bg = if ($st.Hover) { [System.Drawing.Color]::FromArgb(230, 241, 255) } else { $C_AccentSoft }
        $bd = [System.Drawing.Color]::FromArgb(96, 165, 250)
        $bw = SF 1.2
      } else {
        $bg = if ($st.Hover) { [System.Drawing.Color]::FromArgb(250, 251, 252) } else { $C_CardBg }
        $bd = if ($st.Hover) { [System.Drawing.Color]::FromArgb(209, 213, 219) } else { $C_CardBorder }
        $bw = SF 1.0
      }

      $r = New-Object System.Drawing.RectangleF(0.6, 0.6, ($sender.Width - 1.8), ($sender.Height - 1.8))
      $p = New-RoundPath $r (SF 9)
      $br = New-Object System.Drawing.SolidBrush($bg)
      $pen = New-Object System.Drawing.Pen($bd, $bw)
      $g.FillPath($br, $p); $g.DrawPath($pen, $p)
      $br.Dispose(); $pen.Dispose(); $p.Dispose()

      # Minimal rounded checkbox
      $cbSize = SF 18
      $cbX = SF 14
      $cbY = ($sender.Height - $cbSize) / 2.0
      $cbRect = New-Object System.Drawing.RectangleF($cbX, $cbY, $cbSize, $cbSize)
      $cbPath = New-RoundPath $cbRect (SF 5)
      if ($st.Checked) {
        $cbFill = New-Object System.Drawing.SolidBrush($C_Accent)
        $g.FillPath($cbFill, $cbPath)
        $cbFill.Dispose()
        $chkPen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, (SF 2.0))
        $chkPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
        $chkPen.EndCap   = [System.Drawing.Drawing2D.LineCap]::Round
        $chkPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
        $g.DrawLines($chkPen, [System.Drawing.PointF[]]@(
          (New-Object System.Drawing.PointF(($cbX + (SF 4.2)), ($cbY + (SF 9.2)))),
          (New-Object System.Drawing.PointF(($cbX + (SF 7.6)), ($cbY + (SF 12.6)))),
          (New-Object System.Drawing.PointF(($cbX + (SF 13.8)), ($cbY + (SF 5.6))))
        ))
        $chkPen.Dispose()
      } else {
        $cbFill = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
        $cbPen  = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(209, 213, 219), (SF 1.3))
        $g.FillPath($cbFill, $cbPath); $g.DrawPath($cbPen, $cbPath)
        $cbFill.Dispose(); $cbPen.Dispose()
      }
      $cbPath.Dispose()

      # Status pill badge (top-right: 已启用 / 未启用)
      $pillText = if ($st.Installed) { '已启用' } else { '未启用' }
      $pillBg   = if ($st.Installed) { [System.Drawing.Color]::FromArgb(209, 250, 229) } elseif ($st.Checked) { [System.Drawing.Color]::FromArgb(226, 232, 240) } else { [System.Drawing.Color]::FromArgb(243, 244, 246) }
      $pillFg   = if ($st.Installed) { [System.Drawing.Color]::FromArgb(4, 120, 87) } else { [System.Drawing.Color]::FromArgb(107, 114, 128) }
      $pillW = SF 46
      $pillH = SF 18
      $pillX = $sender.Width - $pillW - (SF 10)
      $pillY = SF 11
      $pillRect = New-Object System.Drawing.RectangleF($pillX, $pillY, $pillW, $pillH)
      $pillPath = New-RoundPath $pillRect (SF 9)
      $pillBrush = New-Object System.Drawing.SolidBrush($pillBg)
      $g.FillPath($pillBrush, $pillPath)
      $pillBrush.Dispose(); $pillPath.Dispose()

      $fPill = New-Object System.Drawing.Font('Microsoft YaHei UI', 7.3, $(if ($st.Installed) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }))
      $bPill = New-Object System.Drawing.SolidBrush($pillFg)
      $sfP = New-Object System.Drawing.StringFormat
      $sfP.Alignment = [System.Drawing.StringAlignment]::Center
      $sfP.LineAlignment = [System.Drawing.StringAlignment]::Center
      $sfP.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
      $g.DrawString($pillText, $fPill, $bPill, $pillRect, $sfP)
      $fPill.Dispose(); $bPill.Dispose(); $sfP.Dispose()

      # Title (stops before status pill)
      $textX = SF 42
      $titleW = $pillX - $textX - (SF 6)
      $textW = $sender.Width - $textX - (SF 10)
      $fName = New-Object System.Drawing.Font('Microsoft YaHei UI', 9.2, [System.Drawing.FontStyle]::Bold)
      $bName = New-Object System.Drawing.SolidBrush($C_TextMain)
      $sfN = New-Object System.Drawing.StringFormat
      $sfN.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter
      $sfN.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
      $nRect = New-Object System.Drawing.RectangleF($textX, (SF 11), $titleW, (SF 20))
      $g.DrawString($st.Name, $fName, $bName, $nRect, $sfN)
      $fName.Dispose(); $bName.Dispose(); $sfN.Dispose()

      # Concise single-line description
      $fDesc = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.0)
      $bDesc = New-Object System.Drawing.SolidBrush($C_TextSub)
      $sfD = New-Object System.Drawing.StringFormat
      $sfD.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter
      $sfD.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
      $dRect = New-Object System.Drawing.RectangleF($textX, (SF 35), $textW, (SF 20))
      $g.DrawString($st.Desc, $fDesc, $bDesc, $dRect, $sfD)
      $fDesc.Dispose(); $bDesc.Dispose(); $sfD.Dispose()
    })

    $pnlFeatures.Controls.Add($card)
    $idx++
  }
  Update-SelectedCount
}

function Refresh-Status {
  $dir = $txtDir.Text.Trim()
  $script:CurrentStatus = $null
  if (-not (Test-LauncherDir $dir)) {
    Set-HeaderBadge '未选择目录' ([System.Drawing.Color]::FromArgb(255, 251, 235)) ([System.Drawing.Color]::FromArgb(180, 83, 9)) ([System.Drawing.Color]::FromArgb(245, 158, 11))
    $pnlFeatures.Controls.Clear()
    $script:FeatureCards = [ordered]@{}
    Update-SelectedCount
    $btnApply.Enabled = $false
    $btnRestore.Enabled = $false
    return
  }

  $res = Invoke-PatcherSync $dir 'status'
  if ($res.ExitCode -ne 0) {
    Set-HeaderBadge '读取失败' ([System.Drawing.Color]::FromArgb(254, 242, 242)) ([System.Drawing.Color]::FromArgb(185, 28, 28)) ([System.Drawing.Color]::FromArgb(239, 68, 68))
    Append-Log ('[错误] 读取启动器状态失败：' + $res.StdErr.Trim())
    $btnApply.Enabled = $false
    $btnRestore.Enabled = $false
    return
  }

  try {
    $st = $res.StdOut.Trim() | ConvertFrom-Json
  } catch {
    Set-HeaderBadge '解析失败' ([System.Drawing.Color]::FromArgb(254, 242, 242)) ([System.Drawing.Color]::FromArgb(185, 28, 28)) ([System.Drawing.Color]::FromArgb(239, 68, 68))
    Append-Log ('[错误] 解析状态输出失败：' + $res.StdOut.Trim())
    return
  }
  $script:CurrentStatus = $st

  $checked = @()
  $installed = @()
  if ($st.state -eq 'clean') {
    Set-HeaderBadge "v$($st.version) · 原版" ([System.Drawing.Color]::FromArgb(239, 246, 255)) ([System.Drawing.Color]::FromArgb(29, 78, 216)) ([System.Drawing.Color]::FromArgb(59, 130, 246))
    $checked = @($st.features | Where-Object { $_.defaultChecked -ne $false } | ForEach-Object { $_.id })
  } elseif ($st.state -eq 'patched') {
    $installed = @($st.enabledFeatures)
    $names = @($st.features | Where-Object { $installed -contains $_.id } | ForEach-Object { $_.name })
    Set-HeaderBadge "v$($st.version) · 已启用 $($names.Count) 项" ([System.Drawing.Color]::FromArgb(236, 253, 245)) ([System.Drawing.Color]::FromArgb(4, 120, 87)) ([System.Drawing.Color]::FromArgb(16, 185, 129))
    $checked = @($installed)
  } elseif ($st.state -eq 'upstream-updated') {
    Set-HeaderBadge "新版 v$($st.version) 待重装" ([System.Drawing.Color]::FromArgb(255, 251, 235)) ([System.Drawing.Color]::FromArgb(180, 83, 9)) ([System.Drawing.Color]::FromArgb(245, 158, 11))
    $checked = if (@($st.enabledFeatures).Count -gt 0) { @($st.enabledFeatures) } else { @($st.features | Where-Object { $_.defaultChecked -ne $false } | ForEach-Object { $_.id }) }
    Append-Log "检测到新版 EasyLauncher v$($st.version)，点击「应用所选功能」将自动刷新备份并重装。"
  } else {
    $installed = @($st.enabledFeatures)
    Set-HeaderBadge "v$($st.version) · 缺少备份" ([System.Drawing.Color]::FromArgb(254, 242, 242)) ([System.Drawing.Color]::FromArgb(185, 28, 28)) ([System.Drawing.Color]::FromArgb(239, 68, 68))
    $checked = @($installed)
    Append-Log '[警告] 已含旧补丁且缺少 app.asar.orig 备份，请先恢复原版后再应用。'
  }

  Render-Features $st.features $checked $installed
  Set-Busy $false
}

function Run-Action([string]$cmd, [string]$features = $null) {
  if (Test-LauncherRunning) {
    [System.Windows.Forms.MessageBox]::Show(
      '检测到 EasyLauncher.exe 正在运行！' + [Environment]::NewLine + '请先彻底退出启动器（含右下角托盘图标），然后再试。',
      '请先关闭启动器',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Warning
    ) | Out-Null
    return
  }

  Set-Busy $true
  $txtLog.Clear()
  $txtLog.ScrollBars = 'None'
  Append-Log '开始执行，请稍候...'
  try {
    $res = Invoke-PatcherSync $txtDir.Text.Trim() $cmd $features
    if (-not [string]::IsNullOrWhiteSpace($res.StdOut)) {
      Append-Log $res.StdOut.TrimEnd()
    }
    if ($res.ExitCode -eq 0) {
      Refresh-Status
      [System.Windows.Forms.MessageBox]::Show(
        '操作已完成！现在可以重新启动 EasyLauncher 了。',
        '完成',
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Information
      ) | Out-Null
    } else {
      $errMsg = if ([string]::IsNullOrWhiteSpace($res.StdErr)) { '发生未知错误' } else { $res.StdErr.Trim() }
      Append-Log ('[失败] ' + $errMsg)
      Refresh-Status
      [System.Windows.Forms.MessageBox]::Show(
        $errMsg,
        '操作未完成',
        [System.Windows.Forms.MessageBoxButtons]::OK,
        [System.Windows.Forms.MessageBoxIcon]::Error
      ) | Out-Null
    }
  } finally {
    Set-Busy $false
  }
}

$btnBrowse.Add_Click({
  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.Description = '请选择包含 EasyLauncher.exe 的文件夹'
  $dlg.ShowNewFolderButton = $false
  if (-not [string]::IsNullOrWhiteSpace($txtDir.Text) -and (Test-Path -LiteralPath $txtDir.Text)) { $dlg.SelectedPath = $txtDir.Text }
  if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    $txtDir.Text = $dlg.SelectedPath
    Refresh-Status
  }
})

$btnRefresh.Add_Click({ Refresh-Status })

$btnApply.Add_Click({
  $picked = @()
  foreach ($key in $script:FeatureCards.Keys) {
    if ($script:FeatureCards[$key].Checked) { $picked += $key }
  }
  if ($picked.Count -eq 0) {
    $ans = [System.Windows.Forms.MessageBox]::Show(
      '你没有勾选任何功能，继续将还原为纯净原版（data 文件夹不受影响）。确认吗？',
      '确认还原原版',
      [System.Windows.Forms.MessageBoxButtons]::YesNo,
      [System.Windows.Forms.MessageBoxIcon]::Question
    )
    if ($ans -ne [System.Windows.Forms.DialogResult]::Yes) { return }
  }
  Run-Action 'apply' ($picked -join ',')
})

$btnRestore.Add_Click({
  $ans = [System.Windows.Forms.MessageBox]::Show(
    '确定要从 app.asar.orig 还原纯净原版吗？（不会删除 data 里的账号和配置）',
    '确认还原原版',
    [System.Windows.Forms.MessageBoxButtons]::YesNo,
    [System.Windows.Forms.MessageBoxIcon]::Question
  )
  if ($ans -ne [System.Windows.Forms.DialogResult]::Yes) { return }
  Run-Action 'restore'
})

$form.Add_FormClosing({
  Stop-UpdateCheckJob
})

$form.Add_Shown({
  $txtDir.Text = if (-not [string]::IsNullOrWhiteSpace($PreviewTarget)) { $PreviewTarget } else { Find-DefaultLauncherDir }
  Refresh-Status
  Append-Log '就绪。勾选需要的功能后点击「应用所选功能」。'
  if (-not [string]::IsNullOrWhiteSpace($PreviewOut)) {
    $form.Refresh()
    [System.Windows.Forms.Application]::DoEvents()
    $bmp = New-Object System.Drawing.Bitmap($form.Width, $form.Height)
    $form.DrawToBitmap($bmp, (New-Object System.Drawing.Rectangle(0, 0, $form.Width, $form.Height)))
    $bmp.Save($PreviewOut, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    $form.Close()
  } else {
    Start-UpdateCheck $true
  }
})

try {
  if (-not [string]::IsNullOrWhiteSpace($PreviewOut)) {
    $form.StartPosition = 'Manual'
    $form.Location = New-Object System.Drawing.Point(-2000, -2000)
    $form.ShowInTaskbar = $false
  }
  [void]$form.ShowDialog()
} catch {
  if ([string]::IsNullOrWhiteSpace($PreviewOut)) {
    [System.Windows.Forms.MessageBox]::Show(
      $_.Exception.Message,
      '启动界面失败',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
  } else {
    [Console]::Error.WriteLine($_.Exception.ToString())
  }
  exit 1
}
