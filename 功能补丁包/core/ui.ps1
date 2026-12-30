param(
  [string]$PreviewTarget = '',
  [string]$PreviewOut = ''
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

# Compute real system DPI scale (1.0 at 96 DPI, 1.25 at 120, 1.5 at 144, etc.)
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
    $bgParent = if ($sender.Parent) { $sender.Parent.BackColor } else { [System.Drawing.Color]::FromArgb(241, 245, 249) }
    $g.Clear($bgParent)

    if (-not $sender.Enabled) {
      $fill = $st.DisabledBg
      $border = $st.DisabledBorder
      $fg = $st.DisabledFg
    } elseif ($sender.Tag.Down) {
      $fill = $st.DownBg
      $border = $st.Border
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

# ===== Color Palette =====
$C_PageBg     = [System.Drawing.Color]::FromArgb(241, 245, 249)
$C_CardBg     = [System.Drawing.Color]::White
$C_CardBorder = [System.Drawing.Color]::FromArgb(226, 232, 240)
$C_TextMain   = [System.Drawing.Color]::FromArgb(15, 23, 42)
$C_TextSub    = [System.Drawing.Color]::FromArgb(100, 116, 139)
$C_Accent     = [System.Drawing.Color]::FromArgb(37, 99, 235)
$C_LogBg      = [System.Drawing.Color]::FromArgb(15, 23, 42)
$C_LogFg      = [System.Drawing.Color]::FromArgb(226, 232, 240)

# ===== Build Form (680 x 658 logical px; fits all 4 feature cards cleanly) =====
$form = New-Object System.Windows.Forms.Form
$form.Text = 'EasyLauncher 功能补丁工具'
$form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::None
$form.ClientSize = New-Object System.Drawing.Size((S 680), (S 658))
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
$form.BackColor = $C_PageBg
Enable-DoubleBuffer $form

# ===== Header Banner =====
$script:BadgeState = @{
  Text = '正在检测...'
  Bg   = [System.Drawing.Color]::FromArgb(51, 65, 85)
  Fg   = [System.Drawing.Color]::FromArgb(226, 232, 240)
  Dot  = [System.Drawing.Color]::FromArgb(148, 163, 184)
}

$pnlHeader = New-Object System.Windows.Forms.Panel
$pnlHeader.Location = New-Object System.Drawing.Point(0, 0)
$pnlHeader.Size = New-Object System.Drawing.Size((S 680), (S 74))
Enable-DoubleBuffer $pnlHeader
$pnlHeader.Add_Paint({
  param($sender, $e)
  $g = $e.Graphics
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit
  $rect = New-Object System.Drawing.Rectangle(0, 0, $sender.Width, $sender.Height)
  $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect,
    [System.Drawing.Color]::FromArgb(15, 23, 42),
    [System.Drawing.Color]::FromArgb(30, 41, 59),
    0.0
  )
  $g.FillRectangle($grad, $rect)
  $grad.Dispose()

  $accentBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(59, 130, 246))
  $g.FillRectangle($accentBrush, 0, 0, (S 4), $sender.Height)
  $accentBrush.Dispose()

  $fTitle = New-Object System.Drawing.Font('Microsoft YaHei UI', 13, [System.Drawing.FontStyle]::Bold)
  $fSub   = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.5)
  $bWhite = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
  $bSub   = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(148, 163, 184))
  $g.DrawString('EasyLauncher 功能补丁工具', $fTitle, $bWhite, (SF 22), (SF 13))
  $g.DrawString('按需勾选扩展功能 · 自动备份原版', $fSub, $bSub, (SF 23), (SF 44))
  $fTitle.Dispose(); $fSub.Dispose(); $bWhite.Dispose(); $bSub.Dispose()

  $fBadge = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.5, [System.Drawing.FontStyle]::Bold)
  $bs = $script:BadgeState
  $sz = $g.MeasureString($bs.Text, $fBadge)
  $pw = [Math]::Min((S 240), [Math]::Max((S 104), ([int][Math]::Ceiling($sz.Width) + (S 36))))
  $ph = S 30
  $px = $sender.Width - $pw - (S 20)
  $py = S 22
  $prect = New-Object System.Drawing.RectangleF($px, $py, $pw, $ph)
  $ppath = New-RoundPath $prect (SF 15)
  $pbg = New-Object System.Drawing.SolidBrush($bs.Bg)
  $g.FillPath($pbg, $ppath)
  $pbg.Dispose(); $ppath.Dispose()

  $dotSz = SF 8
  $dotBrush = New-Object System.Drawing.SolidBrush($bs.Dot)
  $g.FillEllipse($dotBrush, ($px + (SF 12)), ($py + (($ph - $dotSz) / 2.0)), $dotSz, $dotSz)
  $dotBrush.Dispose()

  $pfg = New-Object System.Drawing.SolidBrush($bs.Fg)
  $sf = New-Object System.Drawing.StringFormat
  $sf.Alignment = [System.Drawing.StringAlignment]::Near
  $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
  $sf.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter
  $sf.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
  $trect = New-Object System.Drawing.RectangleF(($px + (SF 26)), $py, ($pw - (SF 34)), $ph)
  $g.DrawString($bs.Text, $fBadge, $pfg, $trect, $sf)
  $pfg.Dispose(); $sf.Dispose(); $fBadge.Dispose()
})
$form.Controls.Add($pnlHeader)

# ===== Card 1: Target Directory =====
$cardDir = New-Object System.Windows.Forms.Panel
$cardDir.Location = New-Object System.Drawing.Point((S 20), (S 86))
$cardDir.Size = New-Object System.Drawing.Size((S 640), (S 82))
$cardDir.BackColor = $C_CardBg
Enable-DoubleBuffer $cardDir
$cardDir.Add_Paint({
  param($sender, $e)
  $g = $e.Graphics
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear($C_PageBg)
  $r = New-Object System.Drawing.RectangleF(0.6, 0.6, ($sender.Width - 1.8), ($sender.Height - 1.8))
  $p = New-RoundPath $r (SF 10)
  $b = New-Object System.Drawing.SolidBrush($C_CardBg)
  $pen = New-Object System.Drawing.Pen($C_CardBorder, (SF 1.0))
  $g.FillPath($b, $p); $g.DrawPath($pen, $p)
  $b.Dispose(); $pen.Dispose(); $p.Dispose()

  $ir = New-Object System.Drawing.RectangleF((SF 14.5), (SF 36.5), (SF 456.0), (SF 34.0))
  $ip = New-RoundPath $ir (SF 6)
  $ib = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(248, 250, 252))
  $ipen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(203, 213, 225), (SF 1.0))
  $g.FillPath($ib, $ip); $g.DrawPath($ipen, $ip)
  $ib.Dispose(); $ipen.Dispose(); $ip.Dispose()
})
$form.Controls.Add($cardDir)

$lblDirTitle = New-Object System.Windows.Forms.Label
$lblDirTitle.Text = '启动器目录'
$lblDirTitle.Location = New-Object System.Drawing.Point((S 14), (S 10))
$lblDirTitle.Size = New-Object System.Drawing.Size((S 96), (S 22))
$lblDirTitle.TextAlign = 'MiddleLeft'
$lblDirTitle.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9.2, [System.Drawing.FontStyle]::Bold)
$lblDirTitle.ForeColor = $C_TextMain
$lblDirTitle.BackColor = $C_CardBg
$cardDir.Controls.Add($lblDirTitle)

$lblStatusDetail = New-Object System.Windows.Forms.Label
$lblStatusDetail.Text = '正在检测目录...'
$lblStatusDetail.Location = New-Object System.Drawing.Point((S 114), (S 10))
$lblStatusDetail.Size = New-Object System.Drawing.Size((S 510), (S 22))
$lblStatusDetail.TextAlign = 'MiddleRight'
$lblStatusDetail.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.4)
$lblStatusDetail.ForeColor = $C_TextSub
$lblStatusDetail.BackColor = $C_CardBg
$cardDir.Controls.Add($lblStatusDetail)

$txtDir = New-Object System.Windows.Forms.TextBox
$txtDir.Location = New-Object System.Drawing.Point((S 24), (S 45))
$txtDir.Size = New-Object System.Drawing.Size((S 438), (S 20))
$txtDir.BorderStyle = 'None'
$txtDir.ReadOnly = $true
$txtDir.BackColor = [System.Drawing.Color]::FromArgb(248, 250, 252)
$txtDir.ForeColor = $C_TextMain
$txtDir.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
$cardDir.Controls.Add($txtDir)

$styleSubBtn = @{
  Bg             = [System.Drawing.Color]::White
  HoverBg        = [System.Drawing.Color]::FromArgb(241, 245, 249)
  DownBg         = [System.Drawing.Color]::FromArgb(226, 232, 240)
  DisabledBg     = [System.Drawing.Color]::FromArgb(248, 250, 252)
  Border         = [System.Drawing.Color]::FromArgb(203, 213, 225)
  HoverBorder    = [System.Drawing.Color]::FromArgb(148, 163, 184)
  DisabledBorder = [System.Drawing.Color]::FromArgb(226, 232, 240)
  Fg             = [System.Drawing.Color]::FromArgb(51, 65, 85)
  DisabledFg     = [System.Drawing.Color]::FromArgb(148, 163, 184)
  Radius         = 6
  FontSize       = 8.8
  FontStyle      = [System.Drawing.FontStyle]::Regular
}

$btnBrowse = New-ModernButton '浏览...' 480 36 76 35 $styleSubBtn
$cardDir.Controls.Add($btnBrowse)

$btnRefresh = New-ModernButton '刷新' 562 36 64 35 $styleSubBtn
$cardDir.Controls.Add($btnRefresh)

# ===== Section 2: Feature Cards =====
$lblFeatHeader = New-Object System.Windows.Forms.Label
$lblFeatHeader.Text = '扩展功能模块'
$lblFeatHeader.Location = New-Object System.Drawing.Point((S 22), (S 178))
$lblFeatHeader.Size = New-Object System.Drawing.Size((S 160), (S 20))
$lblFeatHeader.TextAlign = 'MiddleLeft'
$lblFeatHeader.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 9.5, [System.Drawing.FontStyle]::Bold)
$lblFeatHeader.ForeColor = $C_TextMain
$lblFeatHeader.BackColor = $C_PageBg
$form.Controls.Add($lblFeatHeader)

$lblFeatCount = New-Object System.Windows.Forms.Label
$lblFeatCount.Text = ''
$lblFeatCount.Location = New-Object System.Drawing.Point((S 400), (S 178))
$lblFeatCount.Size = New-Object System.Drawing.Size((S 258), (S 20))
$lblFeatCount.TextAlign = 'MiddleRight'
$lblFeatCount.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.5)
$lblFeatCount.ForeColor = $C_TextSub
$lblFeatCount.BackColor = $C_PageBg
$form.Controls.Add($lblFeatCount)

$pnlFeatures = New-Object System.Windows.Forms.Panel
$pnlFeatures.Location = New-Object System.Drawing.Point((S 20), (S 202))
$pnlFeatures.Size = New-Object System.Drawing.Size((S 640), (S 266))
$pnlFeatures.AutoScroll = $true
$pnlFeatures.BackColor = $C_PageBg
Enable-DoubleBuffer $pnlFeatures
$form.Controls.Add($pnlFeatures)

# ===== Action Buttons Row =====
$stylePrimary = @{
  Bg             = [System.Drawing.Color]::FromArgb(37, 99, 235)
  HoverBg        = [System.Drawing.Color]::FromArgb(29, 78, 216)
  DownBg         = [System.Drawing.Color]::FromArgb(30, 64, 175)
  DisabledBg     = [System.Drawing.Color]::FromArgb(147, 197, 253)
  Border         = [System.Drawing.Color]::Transparent
  HoverBorder    = [System.Drawing.Color]::Transparent
  DisabledBorder = [System.Drawing.Color]::Transparent
  Fg             = [System.Drawing.Color]::White
  DisabledFg     = [System.Drawing.Color]::FromArgb(239, 246, 255)
  Radius         = 8
  FontSize       = 9.5
  FontStyle      = [System.Drawing.FontStyle]::Bold
}

$styleDanger = @{
  Bg             = [System.Drawing.Color]::White
  HoverBg        = [System.Drawing.Color]::FromArgb(254, 242, 242)
  DownBg         = [System.Drawing.Color]::FromArgb(254, 226, 226)
  DisabledBg     = [System.Drawing.Color]::FromArgb(248, 250, 252)
  Border         = [System.Drawing.Color]::FromArgb(252, 165, 165)
  HoverBorder    = [System.Drawing.Color]::FromArgb(239, 68, 68)
  DisabledBorder = [System.Drawing.Color]::FromArgb(226, 232, 240)
  Fg             = [System.Drawing.Color]::FromArgb(220, 38, 38)
  DisabledFg     = [System.Drawing.Color]::FromArgb(148, 163, 184)
  Radius         = 8
  FontSize       = 9.2
  FontStyle      = [System.Drawing.FontStyle]::Regular
}

$styleNeutral = @{
  Bg             = [System.Drawing.Color]::White
  HoverBg        = [System.Drawing.Color]::FromArgb(248, 250, 252)
  DownBg         = [System.Drawing.Color]::FromArgb(226, 232, 240)
  DisabledBg     = [System.Drawing.Color]::FromArgb(248, 250, 252)
  Border         = [System.Drawing.Color]::FromArgb(203, 213, 225)
  HoverBorder    = [System.Drawing.Color]::FromArgb(148, 163, 184)
  DisabledBorder = [System.Drawing.Color]::FromArgb(226, 232, 240)
  Fg             = [System.Drawing.Color]::FromArgb(51, 65, 85)
  DisabledFg     = [System.Drawing.Color]::FromArgb(148, 163, 184)
  Radius         = 8
  FontSize       = 9.2
  FontStyle      = [System.Drawing.FontStyle]::Regular
}

$btnApply = New-ModernButton '应用所选功能' 20 478 162 38 $stylePrimary
$form.Controls.Add($btnApply)

$btnRestore = New-ModernButton '还原纯净原版' 194 478 146 38 $styleDanger
$form.Controls.Add($btnRestore)

$btnClose = New-ModernButton '关闭' 572 478 88 38 $styleNeutral
$btnClose.Add_Click({ $form.Close() })
$form.Controls.Add($btnClose)

# ===== Section 3: Console Log =====
$lblLogTitle = New-Object System.Windows.Forms.Label
$lblLogTitle.Text = '执行日志'
$lblLogTitle.Location = New-Object System.Drawing.Point((S 22), (S 524))
$lblLogTitle.Size = New-Object System.Drawing.Size((S 80), (S 18))
$lblLogTitle.TextAlign = 'MiddleLeft'
$lblLogTitle.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.5, [System.Drawing.FontStyle]::Bold)
$lblLogTitle.ForeColor = [System.Drawing.Color]::FromArgb(71, 85, 105)
$lblLogTitle.BackColor = $C_PageBg
$form.Controls.Add($lblLogTitle)

$lblUpdateNote = New-Object System.Windows.Forms.Label
$lblUpdateNote.Text = '启动器版本更新有一定几率导致补丁安装失败，请耐心等待更新。'
$lblUpdateNote.Location = New-Object System.Drawing.Point((S 106), (S 524))
$lblUpdateNote.Size = New-Object System.Drawing.Size((S 554), (S 18))
$lblUpdateNote.TextAlign = 'MiddleRight'
$lblUpdateNote.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.1)
$lblUpdateNote.ForeColor = [System.Drawing.Color]::FromArgb(180, 83, 9)
$lblUpdateNote.BackColor = $C_PageBg
$form.Controls.Add($lblUpdateNote)

$cardLog = New-Object System.Windows.Forms.Panel
$cardLog.Location = New-Object System.Drawing.Point((S 20), (S 544))
$cardLog.Size = New-Object System.Drawing.Size((S 640), (S 80))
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
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(30, 41, 59), (SF 1.0))
  $g.FillPath($b, $p); $g.DrawPath($pen, $p)
  $b.Dispose(); $pen.Dispose(); $p.Dispose()
})
$form.Controls.Add($cardLog)

$txtLog = New-Object System.Windows.Forms.TextBox
$txtLog.Location = New-Object System.Drawing.Point((S 12), (S 8))
$txtLog.Size = New-Object System.Drawing.Size((S 616), (S 64))
$txtLog.BorderStyle = 'None'
$txtLog.Multiline = $true
$txtLog.ReadOnly = $true
$txtLog.ScrollBars = 'Vertical'
$txtLog.BackColor = $C_LogBg
$txtLog.ForeColor = $C_LogFg
$txtLog.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.5)
$cardLog.Controls.Add($txtLog)

# ===== Footer =====
$lblHint = New-Object System.Windows.Forms.Label
$lblHint.Text = '制作者：陈十一 · 仅改动 resources\app.asar · 自动备份原版'
$lblHint.Location = New-Object System.Drawing.Point((S 22), (S 630))
$lblHint.Size = New-Object System.Drawing.Size((S 530), (S 22))
$lblHint.TextAlign = 'MiddleLeft'
$lblHint.ForeColor = $C_TextSub
$lblHint.BackColor = $C_PageBg
$lblHint.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.2)
$form.Controls.Add($lblHint)

$lnkReadme = New-Object System.Windows.Forms.LinkLabel
$lnkReadme.Text = '查看使用说明'
$lnkReadme.Location = New-Object System.Drawing.Point((S 556), (S 630))
$lnkReadme.Size = New-Object System.Drawing.Size((S 104), (S 22))
$lnkReadme.TextAlign = 'MiddleRight'
$lnkReadme.LinkColor = $C_Accent
$lnkReadme.ActiveLinkColor = [System.Drawing.Color]::FromArgb(29, 78, 216)
$lnkReadme.LinkBehavior = [System.Windows.Forms.LinkBehavior]::HoverUnderline
$lnkReadme.BackColor = $C_PageBg
$lnkReadme.Font = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.3)
$lnkReadme.Add_LinkClicked({
  if (Test-Path -LiteralPath $ReadmeTxt) {
    Start-Process -FilePath $ReadmeTxt
  }
})
$form.Controls.Add($lnkReadme)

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
  $lblFeatCount.Text = "已选择 $picked / $total 项功能"
}

function Set-HeaderBadge([string]$text, [System.Drawing.Color]$bg, [System.Drawing.Color]$fg, [System.Drawing.Color]$dot) {
  $script:BadgeState = @{ Text = $text; Bg = $bg; Fg = $fg; Dot = $dot }
  $pnlHeader.Invalidate()
}

function Append-Log([string]$line) {
  if ([string]::IsNullOrEmpty($line)) { return }
  $normalized = $line -replace "`r?`n", [Environment]::NewLine
  $txtLog.AppendText($normalized + [Environment]::NewLine)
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

function Render-Features($features, $checkedIds) {
  $pnlFeatures.Controls.Clear()
  $script:FeatureCards = [ordered]@{}
  $list = @($features)
  $needsScroll = ($list.Count -gt 4)
  $cardW = if ($needsScroll) { S 618 } else { S 638 }
  $cardH = S 60
  $y = S 2

  foreach ($f in $list) {
    $isChecked = ($checkedIds -contains $f.id)
    $tagText = if ($f.defaultChecked -eq $false) { '原版已内置 · 默认不选' } else { '' }

    $card = New-Object System.Windows.Forms.Panel
    $card.Location = New-Object System.Drawing.Point(0, $y)
    $card.Size = New-Object System.Drawing.Size($cardW, $cardH)
    $card.Cursor = [System.Windows.Forms.Cursors]::Hand
    Enable-DoubleBuffer $card

    $state = @{
      Id      = $f.id
      Name    = $f.name
      Desc    = $f.desc
      TagText = $tagText
      Checked = $isChecked
      Hover   = $false
      Panel   = $card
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
        $bg = if ($st.Hover) { [System.Drawing.Color]::FromArgb(228, 240, 255) } else { [System.Drawing.Color]::FromArgb(239, 246, 255) }
        $bd = [System.Drawing.Color]::FromArgb(59, 130, 246)
        $bw = SF 1.4
      } else {
        $bg = if ($st.Hover) { [System.Drawing.Color]::FromArgb(248, 250, 252) } else { [System.Drawing.Color]::White }
        $bd = if ($st.Hover) { [System.Drawing.Color]::FromArgb(148, 163, 184) } else { $C_CardBorder }
        $bw = SF 1.0
      }

      $r = New-Object System.Drawing.RectangleF(0.8, 0.8, ($sender.Width - 2.0), ($sender.Height - 2.0))
      $p = New-RoundPath $r (SF 10)
      $br = New-Object System.Drawing.SolidBrush($bg)
      $pen = New-Object System.Drawing.Pen($bd, $bw)
      $g.FillPath($br, $p); $g.DrawPath($pen, $p)
      $br.Dispose(); $pen.Dispose(); $p.Dispose()

      # Custom rounded checkbox
      $cbSize = SF 20
      $cbX = SF 16
      $cbY = ($sender.Height - $cbSize) / 2.0
      $cbRect = New-Object System.Drawing.RectangleF($cbX, $cbY, $cbSize, $cbSize)
      $cbPath = New-RoundPath $cbRect (SF 5)
      if ($st.Checked) {
        $cbFill = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(37, 99, 235))
        $g.FillPath($cbFill, $cbPath)
        $cbFill.Dispose()
        $chkPen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, (SF 2.2))
        $chkPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
        $chkPen.EndCap   = [System.Drawing.Drawing2D.LineCap]::Round
        $chkPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
        $g.DrawLines($chkPen, [System.Drawing.PointF[]]@(
          (New-Object System.Drawing.PointF(($cbX + (SF 4.6)), ($cbY + (SF 10.3)))),
          (New-Object System.Drawing.PointF(($cbX + (SF 8.4)), ($cbY + (SF 14.0)))),
          (New-Object System.Drawing.PointF(($cbX + (SF 15.4)), ($cbY + (SF 6.2))))
        ))
        $chkPen.Dispose()
      } else {
        $cbFill = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
        $cbPen  = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(148, 163, 184), (SF 1.4))
        $g.FillPath($cbFill, $cbPath); $g.DrawPath($cbPen, $cbPath)
        $cbFill.Dispose(); $cbPen.Dispose()
      }
      $cbPath.Dispose()

      # Title
      $fName = New-Object System.Drawing.Font('Microsoft YaHei UI', 9.8, [System.Drawing.FontStyle]::Bold)
      $bName = New-Object System.Drawing.SolidBrush($C_TextMain)
      $textX = SF 50
      $g.DrawString($st.Name, $fName, $bName, $textX, (SF 9))
      $nameSz = $g.MeasureString($st.Name, $fName)
      $fName.Dispose(); $bName.Dispose()

      # Optional pill tag next to title
      if (-not [string]::IsNullOrEmpty($st.TagText)) {
        $fTag = New-Object System.Drawing.Font('Microsoft YaHei UI', 7.8)
        $tsz = $g.MeasureString($st.TagText, $fTag)
        $tx = $textX + $nameSz.Width + (SF 8)
        $tw = $tsz.Width + (SF 14)
        $th = SF 19
        $tr = New-Object System.Drawing.RectangleF($tx, (SF 10), $tw, $th)
        $tp = New-RoundPath $tr (SF 9.5)
        $tb = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(226, 232, 240))
        $tf = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(71, 85, 105))
        $g.FillPath($tb, $tp)
        $sfT = New-Object System.Drawing.StringFormat
        $sfT.Alignment = [System.Drawing.StringAlignment]::Center
        $sfT.LineAlignment = [System.Drawing.StringAlignment]::Center
        $g.DrawString($st.TagText, $fTag, $tf, $tr, $sfT)
        $tb.Dispose(); $tf.Dispose(); $tp.Dispose(); $sfT.Dispose(); $fTag.Dispose()
      }

      # Description
      $fDesc = New-Object System.Drawing.Font('Microsoft YaHei UI', 8.3)
      $bDesc = New-Object System.Drawing.SolidBrush($C_TextSub)
      $sfD = New-Object System.Drawing.StringFormat
      $sfD.Trimming = [System.Drawing.StringTrimming]::EllipsisCharacter
      $sfD.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
      $dRect = New-Object System.Drawing.RectangleF($textX, (SF 34), ($sender.Width - $textX - (SF 16)), (SF 20))
      $g.DrawString($st.Desc, $fDesc, $bDesc, $dRect, $sfD)
      $fDesc.Dispose(); $bDesc.Dispose(); $sfD.Dispose()
    })

    $pnlFeatures.Controls.Add($card)
    $y += (S 66)
  }
  Update-SelectedCount
}

function Refresh-Status {
  $dir = $txtDir.Text.Trim()
  $script:CurrentStatus = $null
  if (-not (Test-LauncherDir $dir)) {
    Set-HeaderBadge '未检测到目录' ([System.Drawing.Color]::FromArgb(120, 53, 15)) ([System.Drawing.Color]::FromArgb(254, 243, 199)) ([System.Drawing.Color]::FromArgb(251, 191, 36))
    $lblStatusDetail.Text = '请点击「浏览...」选择包含 EasyLauncher.exe 的文件夹'
    $lblStatusDetail.ForeColor = [System.Drawing.Color]::FromArgb(180, 83, 9)
    $pnlFeatures.Controls.Clear()
    $script:FeatureCards = [ordered]@{}
    Update-SelectedCount
    $btnApply.Enabled = $false
    $btnRestore.Enabled = $false
    return
  }

  $res = Invoke-PatcherSync $dir 'status'
  if ($res.ExitCode -ne 0) {
    Set-HeaderBadge '读取失败' ([System.Drawing.Color]::FromArgb(127, 29, 29)) ([System.Drawing.Color]::FromArgb(254, 226, 226)) ([System.Drawing.Color]::FromArgb(248, 113, 113))
    $lblStatusDetail.Text = '读取启动器状态失败，请查看下方日志'
    $lblStatusDetail.ForeColor = [System.Drawing.Color]::FromArgb(185, 28, 28)
    Append-Log ('[错误] ' + $res.StdErr.Trim())
    $btnApply.Enabled = $false
    $btnRestore.Enabled = $false
    return
  }

  try {
    $st = $res.StdOut.Trim() | ConvertFrom-Json
  } catch {
    Set-HeaderBadge '解析失败' ([System.Drawing.Color]::FromArgb(127, 29, 29)) ([System.Drawing.Color]::FromArgb(254, 226, 226)) ([System.Drawing.Color]::FromArgb(248, 113, 113))
    $lblStatusDetail.Text = '解析状态输出失败'
    Append-Log ('[错误] ' + $res.StdOut.Trim())
    return
  }
  $script:CurrentStatus = $st

  $checked = @()
  if ($st.state -eq 'clean') {
    Set-HeaderBadge "v$($st.version) · 纯净原版" ([System.Drawing.Color]::FromArgb(30, 58, 138)) ([System.Drawing.Color]::FromArgb(219, 234, 254)) ([System.Drawing.Color]::FromArgb(96, 165, 250))
    $lblStatusDetail.Text = "检测到原版 v$($st.version)，尚未应用功能补丁"
    $lblStatusDetail.ForeColor = $C_TextSub
    $checked = @($st.features | Where-Object { $_.defaultChecked -ne $false } | ForEach-Object { $_.id })
  } elseif ($st.state -eq 'patched') {
    $names = @($st.features | Where-Object { $st.enabledFeatures -contains $_.id } | ForEach-Object { $_.name })
    Set-HeaderBadge "v$($st.version) · 已启用 $($names.Count) 项" ([System.Drawing.Color]::FromArgb(20, 83, 45)) ([System.Drawing.Color]::FromArgb(220, 252, 231)) ([System.Drawing.Color]::FromArgb(74, 222, 128))
    $lblStatusDetail.Text = "已启用：$($names -join '、')"
    $lblStatusDetail.ForeColor = [System.Drawing.Color]::FromArgb(21, 128, 61)
    $checked = @($st.enabledFeatures)
  } elseif ($st.state -eq 'upstream-updated') {
    Set-HeaderBadge "新版 v$($st.version) 待重打" ([System.Drawing.Color]::FromArgb(120, 53, 15)) ([System.Drawing.Color]::FromArgb(254, 243, 199)) ([System.Drawing.Color]::FromArgb(251, 191, 36))
    $lblStatusDetail.Text = "检测到新版 v$($st.version)，点击应用将自动刷新备份并重装"
    $lblStatusDetail.ForeColor = [System.Drawing.Color]::FromArgb(180, 83, 9)
    $checked = if (@($st.enabledFeatures).Count -gt 0) { @($st.enabledFeatures) } else { @($st.features | Where-Object { $_.defaultChecked -ne $false } | ForEach-Object { $_.id }) }
  } else {
    Set-HeaderBadge "v$($st.version) · 缺少原版备份" ([System.Drawing.Color]::FromArgb(127, 29, 29)) ([System.Drawing.Color]::FromArgb(254, 226, 226)) ([System.Drawing.Color]::FromArgb(248, 113, 113))
    $lblStatusDetail.Text = '警告：已含旧补丁且无 app.asar.orig 备份，请先恢复原版'
    $lblStatusDetail.ForeColor = [System.Drawing.Color]::FromArgb(185, 28, 28)
    $checked = @($st.enabledFeatures)
  }

  Render-Features $st.features $checked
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

$form.Add_Shown({
  $txtDir.Text = if (-not [string]::IsNullOrWhiteSpace($PreviewTarget)) { $PreviewTarget } else { Find-DefaultLauncherDir }
  Refresh-Status
  Append-Log '就绪。请选择需要启用的功能后点击「应用所选功能」。'
  if (-not [string]::IsNullOrWhiteSpace($PreviewOut)) {
    $form.Refresh()
    [System.Windows.Forms.Application]::DoEvents()
    $bmp = New-Object System.Drawing.Bitmap($form.Width, $form.Height)
    $form.DrawToBitmap($bmp, (New-Object System.Drawing.Rectangle(0, 0, $form.Width, $form.Height)))
    $bmp.Save($PreviewOut, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    $form.Close()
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
