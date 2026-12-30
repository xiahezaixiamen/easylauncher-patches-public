# EasyLauncher 功能补丁包 - 内置更新核心模块
# 仅使用公开仓库静态清单 (latest.json) + HTTPS + SHA-256 + RSA-SHA256 公钥验签

function Get-UpdaterConfig([string]$ConfigPath) {
  if ([string]::IsNullOrWhiteSpace($ConfigPath) -or -not (Test-Path -LiteralPath $ConfigPath)) {
    return $null
  }
  $raw = [System.IO.File]::ReadAllText($ConfigPath, [System.Text.Encoding]::UTF8)
  return ($raw | ConvertFrom-Json)
}

function Enable-UpdaterTls {
  try {
    [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
  } catch {}
}

function Test-HttpsUrl([string]$Url) {
  if ([string]::IsNullOrWhiteSpace($Url)) { return $false }
  $uri = $null
  if (-not [System.Uri]::TryCreate($Url.Trim(), [System.UriKind]::Absolute, [ref]$uri)) {
    return $false
  }
  if ($uri.Scheme -ne 'https') { return $false }
  if (-not [string]::IsNullOrEmpty($uri.UserInfo)) { return $false }
  return $true
}

function ConvertTo-CleanVersionString([string]$Text) {
  if ([string]::IsNullOrWhiteSpace($Text)) { return '' }
  $t = $Text.Trim()
  if ($t.StartsWith('v') -or $t.StartsWith('V')) {
    $t = $t.Substring(1)
  }
  return $t.Trim()
}

function ConvertTo-ParsedVersion([string]$Text) {
  $clean = ConvertTo-CleanVersionString $Text
  if ($clean -notmatch '^\d+\.\d+(\.\d+)?(\.\d+)?$') { return $null }
  $parts = $clean.Split('.')
  while ($parts.Count -lt 4) { $parts += '0' }
  $v = $null
  if ([System.Version]::TryParse(($parts -join '.'), [ref]$v)) { return $v }
  return $null
}

function Test-IsNewerVersion([string]$RemoteVersion, [string]$LocalVersion) {
  $rv = ConvertTo-ParsedVersion $RemoteVersion
  $lv = ConvertTo-ParsedVersion $LocalVersion
  if ($null -eq $rv -or $null -eq $lv) { return $false }
  return ($rv -gt $lv)
}

function Get-UpdateCanonicalBytes([string]$CleanVersion, [string]$Sha256Lower) {
  $payload = "easylauncher-update-v1`n$CleanVersion`n$Sha256Lower"
  return [System.Text.Encoding]::UTF8.GetBytes($payload)
}

function Get-FileSha256Lower([string]$FilePath) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $fs = $null
  try {
    $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
    $hash = $sha.ComputeHash($fs)
    return (($hash | ForEach-Object { $_.ToString('x2') }) -join '')
  } finally {
    if ($null -ne $fs) { $fs.Dispose() }
    $sha.Dispose()
  }
}

function Test-UpdateSignature([string]$PublicKeyXml, [string]$CleanVersion, [string]$Sha256Lower, [string]$SignatureB64) {
  if ([string]::IsNullOrWhiteSpace($PublicKeyXml) -or
      [string]::IsNullOrWhiteSpace($CleanVersion) -or
      [string]::IsNullOrWhiteSpace($Sha256Lower) -or
      [string]::IsNullOrWhiteSpace($SignatureB64)) {
    return $false
  }
  $rsa = New-Object System.Security.Cryptography.RSACryptoServiceProvider
  try {
    $rsa.PersistKeyInCsp = $false
    $rsa.FromXmlString($PublicKeyXml)
    $sigBytes = [System.Convert]::FromBase64String($SignatureB64.Trim())
    $dataBytes = Get-UpdateCanonicalBytes $CleanVersion $Sha256Lower
    $oid = [System.Security.Cryptography.CryptoConfig]::MapNameToOID('SHA256')
    return $rsa.VerifyData($dataBytes, $oid, $sigBytes)
  } catch {
    return $false
  } finally {
    $rsa.Dispose()
  }
}

function Read-HttpsText([string]$Url, [int]$TimeoutMs, [int]$MaxBytes = 262144) {
  if (-not (Test-HttpsUrl $Url)) {
    throw [System.InvalidOperationException]::new('UPDATE_PROTOCOL: 更新地址必须使用 HTTPS')
  }
  Enable-UpdaterTls
  $req = [System.Net.HttpWebRequest]::Create($Url)
  $req.Method = 'GET'
  $req.Timeout = $TimeoutMs
  $req.ReadWriteTimeout = $TimeoutMs
  $req.AllowAutoRedirect = $true
  $req.MaximumAutomaticRedirections = 5
  $req.UserAgent = 'EasyLauncher-Patcher'
  $resp = $null
  $stream = $null
  $ms = $null
  try {
    $resp = $req.GetResponse()
    if ($resp.ResponseUri.Scheme -ne 'https') {
      throw [System.InvalidOperationException]::new('UPDATE_PROTOCOL: 跳转后的地址不是 HTTPS')
    }
    $stream = $resp.GetResponseStream()
    $ms = New-Object System.IO.MemoryStream
    $buf = New-Object byte[] 8192
    $total = 0
    while (($n = $stream.Read($buf, 0, $buf.Length)) -gt 0) {
      $total += $n
      if ($total -gt $MaxBytes) {
        throw [System.InvalidOperationException]::new('UPDATE_MANIFEST: 更新清单体积超出限制')
      }
      $ms.Write($buf, 0, $n)
    }
    return [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
  } finally {
    if ($null -ne $ms) { $ms.Dispose() }
    if ($null -ne $stream) { $stream.Dispose() }
    if ($null -ne $resp) { $resp.Close() }
  }
}

function Test-UpdateManifestObject($Obj) {
  if ($null -eq $Obj) { return $null }
  $ver = ConvertTo-CleanVersionString ([string]$Obj.version)
  if ($null -eq (ConvertTo-ParsedVersion $ver)) { return $null }
  $sha = ([string]$Obj.sha256).Trim().ToLowerInvariant()
  if ($sha -notmatch '^[0-9a-f]{64}$') { return $null }
  $sig = ([string]$Obj.signature).Trim()
  if ([string]::IsNullOrWhiteSpace($sig)) { return $null }
  $url = ([string]$Obj.url).Trim()
  if (-not (Test-HttpsUrl $url)) { return $null }
  $page = ([string]$Obj.page).Trim()
  if (-not [string]::IsNullOrWhiteSpace($page) -and -not (Test-HttpsUrl $page)) {
    $page = ''
  }
  $size = 0L
  try { if ($null -ne $Obj.size) { $size = [int64]$Obj.size } } catch { $size = 0L }
  return [PSCustomObject]@{
    Version   = $ver
    Notes     = [string]$Obj.notes
    PubDate   = [string]$Obj.pubDate
    Url       = $url
    Page      = $page
    Sha256    = $sha
    Signature = $sig
    Size      = $size
  }
}

function Get-UpdateCheckResult($Config, [string]$LocalVersion) {
  $cleanLocal = ConvertTo-CleanVersionString $LocalVersion
  $fallbackPage = ''
  if ($null -ne $Config -and $null -ne $Config.releasePageUrls) {
    foreach ($p in @($Config.releasePageUrls)) {
      if (Test-HttpsUrl ([string]$p)) { $fallbackPage = ([string]$p).Trim(); break }
    }
  }
  if ($null -eq $Config -or $null -eq $Config.manifestUrls -or @($Config.manifestUrls).Count -eq 0) {
    return [PSCustomObject]@{
      Ok             = $false
      Code           = 'UPDATE_UNAVAILABLE'
      HasUpdate      = $false
      CurrentVersion = $cleanLocal
      Page           = $fallbackPage
      Message        = '未配置更新源'
    }
  }

  $timeoutMs = 4000
  if ($null -ne $Config.timeoutMs -and [int]$Config.timeoutMs -ge 1000) {
    $timeoutMs = [int]$Config.timeoutMs
  }

  $lastErr = ''
  $sawInvalid = $false
  foreach ($rawUrl in @($Config.manifestUrls)) {
    $mUrl = ([string]$rawUrl).Trim()
    if (-not (Test-HttpsUrl $mUrl)) { continue }
    try {
      $jsonText = Read-HttpsText $mUrl $timeoutMs 262144
      $parsed = $jsonText | ConvertFrom-Json
      $manifest = Test-UpdateManifestObject $parsed
      if ($null -eq $manifest) {
        $sawInvalid = $true
        $lastErr = '清单字段不完整或格式无效'
        continue
      }
      $page = if (-not [string]::IsNullOrWhiteSpace($manifest.Page)) { $manifest.Page } else { $fallbackPage }
      $hasUpdate = Test-IsNewerVersion $manifest.Version $cleanLocal
      return [PSCustomObject]@{
        Ok             = $true
        Code           = 'OK'
        HasUpdate      = $hasUpdate
        CurrentVersion = $cleanLocal
        Version        = $manifest.Version
        LatestVersion  = $manifest.Version
        Notes          = $manifest.Notes
        PubDate        = $manifest.PubDate
        Url            = $manifest.Url
        Page           = $page
        Sha256         = $manifest.Sha256
        Signature      = $manifest.Signature
        Size           = $manifest.Size
        Source         = $mUrl
        Message        = if ($hasUpdate) { "发现新版本 v$($manifest.Version)" } else { "已是最新版本 v$cleanLocal" }
      }
    } catch {
      $lastErr = $_.Exception.Message
    }
  }

  return [PSCustomObject]@{
    Ok             = $false
    Code           = if ($sawInvalid) { 'UPDATE_MANIFEST' } else { 'UPDATE_NETWORK' }
    HasUpdate      = $false
    CurrentVersion = $cleanLocal
    Page           = $fallbackPage
    Message        = if ($sawInvalid) { '更新清单格式无效' } else { '暂无法连接更新源，可打开发布页手动下载' }
    Detail         = $lastErr
  }
}

function Verify-UpdatePackageFile([string]$FilePath, $Manifest, [string]$PublicKeyXml, [int64]$MaxBytes = 20971520) {
  if ([string]::IsNullOrWhiteSpace($FilePath) -or -not (Test-Path -LiteralPath $FilePath)) {
    return [PSCustomObject]@{ Ok = $false; Code = 'UPDATE_INSTALL'; Message = '更新文件不存在' }
  }
  $fi = Get-Item -LiteralPath $FilePath
  if ($fi.Length -lt 32768 -or $fi.Length -gt $MaxBytes) {
    return [PSCustomObject]@{ Ok = $false; Code = 'UPDATE_FORMAT'; Message = '下载文件体积异常' }
  }
  if ($null -ne $Manifest.Size -and [int64]$Manifest.Size -gt 0 -and $fi.Length -ne [int64]$Manifest.Size) {
    return [PSCustomObject]@{ Ok = $false; Code = 'UPDATE_HASH'; Message = '下载文件大小与清单不一致' }
  }

  $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
  try {
    $hdr = New-Object byte[] 2
    $read = $fs.Read($hdr, 0, 2)
    if ($read -ne 2 -or $hdr[0] -ne 0x4D -or $hdr[1] -ne 0x5A) {
      return [PSCustomObject]@{ Ok = $false; Code = 'UPDATE_FORMAT'; Message = '下载文件不是有效的可执行程序' }
    }
  } finally {
    $fs.Dispose()
  }

  $rawVer = if (-not [string]::IsNullOrWhiteSpace([string]$Manifest.Version)) { [string]$Manifest.Version } else { [string]$Manifest.LatestVersion }
  $cleanVer = ConvertTo-CleanVersionString $rawVer
  $expectSha = ([string]$Manifest.Sha256).Trim().ToLowerInvariant()
  $actualSha = Get-FileSha256Lower $FilePath
  if ($actualSha -ne $expectSha) {
    return [PSCustomObject]@{ Ok = $false; Code = 'UPDATE_HASH'; Message = '文件校验失败（SHA-256 不匹配）' }
  }

  if (-not (Test-UpdateSignature $PublicKeyXml $cleanVer $actualSha ([string]$Manifest.Signature))) {
    return [PSCustomObject]@{ Ok = $false; Code = 'UPDATE_SIGNATURE'; Message = '数字签名校验未通过，已拒绝安装' }
  }

  return [PSCustomObject]@{ Ok = $true; Code = 'OK'; Sha256 = $actualSha; Length = $fi.Length }
}

function Invoke-DownloadAndVerifyUpdate($Manifest, $Config, [string]$DestTempPath) {
  $url = ([string]$Manifest.Url).Trim()
  if (-not (Test-HttpsUrl $url)) {
    return [PSCustomObject]@{ Ok = $false; Code = 'UPDATE_PROTOCOL'; Message = '下载地址必须使用 HTTPS' }
  }
  $timeoutMs = 20000
  if ($null -ne $Config.downloadTimeoutMs -and [int]$Config.downloadTimeoutMs -ge 3000) {
    $timeoutMs = [int]$Config.downloadTimeoutMs
  }
  $maxBytes = 20971520L
  if ($null -ne $Config.maxBytes -and [int64]$Config.maxBytes -ge 65536) {
    $maxBytes = [int64]$Config.maxBytes
  }

  Enable-UpdaterTls
  $resp = $null
  $src = $null
  $dst = $null
  try {
    if (Test-Path -LiteralPath $DestTempPath) {
      Remove-Item -LiteralPath $DestTempPath -Force -ErrorAction SilentlyContinue
    }
    $req = [System.Net.HttpWebRequest]::Create($url)
    $req.Method = 'GET'
    $req.Timeout = $timeoutMs
    $req.ReadWriteTimeout = $timeoutMs
    $req.AllowAutoRedirect = $true
    $req.MaximumAutomaticRedirections = 5
    $req.UserAgent = 'EasyLauncher-Patcher'
    $resp = $req.GetResponse()
    if ($resp.ResponseUri.Scheme -ne 'https') {
      throw [System.InvalidOperationException]::new('UPDATE_PROTOCOL: 跳转后的下载地址不是 HTTPS')
    }
    $src = $resp.GetResponseStream()
    $dst = New-Object System.IO.FileStream($DestTempPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    $buf = New-Object byte[] 16384
    $total = 0L
    while (($n = $src.Read($buf, 0, $buf.Length)) -gt 0) {
      $total += $n
      if ($total -gt $maxBytes) {
        throw [System.InvalidOperationException]::new('UPDATE_FORMAT: 下载体积超出限制')
      }
      $dst.Write($buf, 0, $n)
    }
    $dst.Flush()
    $dst.Dispose(); $dst = $null
    $src.Dispose(); $src = $null
    $resp.Close(); $resp = $null
  } catch {
    if ($null -ne $dst) { $dst.Dispose() }
    if ($null -ne $src) { $src.Dispose() }
    if ($null -ne $resp) { $resp.Close() }
    if (Test-Path -LiteralPath $DestTempPath) {
      Remove-Item -LiteralPath $DestTempPath -Force -ErrorAction SilentlyContinue
    }
    return [PSCustomObject]@{ Ok = $false; Code = 'UPDATE_NETWORK'; Message = '下载失败，请稍后重试或打开发布页手动下载'; Detail = $_.Exception.Message }
  }

  $verRes = Verify-UpdatePackageFile $DestTempPath $Manifest ([string]$Config.publicKeyXml) $maxBytes
  if (-not $verRes.Ok) {
    if (Test-Path -LiteralPath $DestTempPath) {
      Remove-Item -LiteralPath $DestTempPath -Force -ErrorAction SilentlyContinue
    }
    return $verRes
  }
  return [PSCustomObject]@{ Ok = $true; Code = 'OK'; TempPath = $DestTempPath; Sha256 = $verRes.Sha256; Length = $verRes.Length }
}

function Start-SelfReplaceAndRestart([string]$TempPath, [string]$HostExe, [int]$HostPid, [int]$UiPid, [switch]$NoRestart) {
  if ([string]::IsNullOrWhiteSpace($TempPath) -or -not (Test-Path -LiteralPath $TempPath)) {
    throw '找不到待安装的更新文件'
  }
  if ([string]::IsNullOrWhiteSpace($HostExe) -or -not (Test-Path -LiteralPath $HostExe)) {
    throw '找不到当前主程序路径'
  }

  $id = [guid]::NewGuid().ToString('N').Substring(0, 12)
  $cfgPath = Join-Path $env:TEMP ("el-update-$id.json")
  $psPath  = Join-Path $env:TEMP ("el-update-$id.ps1")

  $job = [ordered]@{
    tempPath  = $TempPath
    hostExe   = $HostExe
    hostPid   = $HostPid
    uiPid     = $UiPid
    noRestart = [bool]$NoRestart
  }
  [System.IO.File]::WriteAllText($cfgPath, ($job | ConvertTo-Json), (New-Object System.Text.UTF8Encoding($false)))

  $scriptBody = @'
param([string]$JobFile)
$ErrorActionPreference = 'Stop'
$job = [System.IO.File]::ReadAllText($JobFile, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$tempPath = [string]$job.tempPath
$hostExe  = [string]$job.hostExe
$bakPath  = $hostExe + '.old.bak'

function Wait-PidExit([int]$targetPid, [int]$maxMs) {
  if ($targetPid -le 0) { return }
  $deadline = [DateTime]::UtcNow.AddMilliseconds($maxMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    $p = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
    if ($null -eq $p) { return }
    Start-Sleep -Milliseconds 150
  }
}

try {
  Wait-PidExit ([int]$job.uiPid) 10000
  Wait-PidExit ([int]$job.hostPid) 15000

  $replaced = $false
  $lastErr = ''
  for ($i = 0; $i -lt 12; $i++) {
    try {
      if (Test-Path -LiteralPath $bakPath) { Remove-Item -LiteralPath $bakPath -Force -ErrorAction SilentlyContinue }
      Move-Item -LiteralPath $hostExe -Destination $bakPath -Force
      Move-Item -LiteralPath $tempPath -Destination $hostExe -Force
      $replaced = $true
      break
    } catch {
      $lastErr = $_.Exception.Message
      if (-not (Test-Path -LiteralPath $hostExe) -and (Test-Path -LiteralPath $bakPath)) {
        try { Move-Item -LiteralPath $bakPath -Destination $hostExe -Force } catch {}
      }
      Start-Sleep -Milliseconds 400
    }
  }

  if (-not $replaced) {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show(
      "自动替换失败：$lastErr`n新版本文件保留在：`n$tempPath",
      'EasyLauncher 功能补丁包',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
    exit 1
  }

  if (Test-Path -LiteralPath $bakPath) { Remove-Item -LiteralPath $bakPath -Force -ErrorAction SilentlyContinue }
  if (-not $job.noRestart) {
    Start-Process -FilePath $hostExe -WorkingDirectory (Split-Path -Parent $hostExe) | Out-Null
  }
} finally {
  Remove-Item -LiteralPath $JobFile -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
}
'@
  [System.IO.File]::WriteAllText($psPath, $scriptBody, (New-Object System.Text.UTF8Encoding($true)))

  $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  if (-not (Test-Path -LiteralPath $psExe)) { $psExe = 'powershell.exe' }

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $psExe
  $psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$psPath`" -JobFile `"$cfgPath`""
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  [void][System.Diagnostics.Process]::Start($psi)
  return $true
}
