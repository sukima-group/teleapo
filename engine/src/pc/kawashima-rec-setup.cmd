@echo off
rem Kawashima Method SIM engine - recording saver for Windows (setup and menu).
rem Double-click this file. The PowerShell part below is read and run by PowerShell.
setlocal
set "KMSELF=%~f0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:KMSELF,[Text.Encoding]::UTF8); $m='#'+'KMPS#'; $i=$t.IndexOf($m); if($i -lt 0){exit 9}; & ([ScriptBlock]::Create($t.Substring($i))) -Setup -Self $env:KMSELF"
echo.
pause
exit /b
#KMPS#
<#
  川嶋メソッド SIM発信エンジン：録音の保存（Windows）
  - エンジンから、新しい録音と通話の一覧（架電ログ）を数分ごとに取りにきて、決めたフォルダ（外付け HDD）に保存する
  - 録音：保存先\YYYY-MM\YYYY-MM-DD\PIN_名前\日付_時刻_会社名_番号_結果_会話.m4a（中身を SHA-256 で確かめてから、保存できたとエンジンに知らせる）
  - 一覧：保存先\YYYY-MM\録音一覧_YYYY-MM.csv ・ 保存先\YYYY-MM\架電ログ_YYYY-MM.csv（Excel で開ける）
  - 鍵（トークン）は、このパソコンのこの利用者だけが読める形で保存する（Windows の DPAPI）。設定ファイルの中には鍵は入っていない
  - パソコンにログインすると自動で始まる（スタートアップ）。管理者の権限は要らない
#>
param([switch]$Setup, [switch]$Loop, [switch]$Once, [string]$Self = '')

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

$KM_VERSION = '{{VERSION}}'
$KM_ENGINE = '{{ENGINE_URL}}'
$KM_FOLDER = '{{FOLDER}}'
$KM_INTERVAL_SEC = 180
$IsWin = ($env:OS -eq 'Windows_NT')
$KmDir = $env:KM_REC_HOME
if (-not $KmDir) { $KmDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'KawashimaRec' }
$CfgPath = Join-Path $KmDir 'config.json'
$TokPath = Join-Path $KmDir 'token.dat'
$StatePath = Join-Path $KmDir 'state.json'
$LogPath = Join-Path $KmDir 'log.txt'
$TmpDir = Join-Path $KmDir 'tmp'
$ScriptPath = Join-Path $KmDir 'km-rec-save.ps1'
$Utf8Bom = New-Object Text.UTF8Encoding($true)
$Utf8 = New-Object Text.UTF8Encoding($false)

# ───── 小さな道具 ─────
function Write-Log([string]$msg) {
  try {
    [void][IO.Directory]::CreateDirectory($KmDir)
    if ((Test-Path -LiteralPath $LogPath) -and ((Get-Item -LiteralPath $LogPath).Length -gt 1MB)) { Move-Item -LiteralPath $LogPath -Destination ($LogPath + '.old') -Force }
    [IO.File]::AppendAllText($LogPath, ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $msg + "`r`n"), $Utf8Bom)
  } catch {}
}
function Say([string]$msg, [string]$color = 'Gray') { Write-Host $msg -ForegroundColor $color }
function Read-JsonFile([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) { return $null }
  return ([IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) | ConvertFrom-Json)
}
function Write-JsonFile($obj, [string]$path) {
  [void][IO.Directory]::CreateDirectory((Split-Path -Parent $path))
  [IO.File]::WriteAllText($path, ($obj | ConvertTo-Json -Depth 6), $Utf8)
}
function Protect-Text([string]$s) {
  if ($IsWin) {
    Add-Type -AssemblyName System.Security
    $b = [Text.Encoding]::UTF8.GetBytes($s)
    return [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser))
  }
  return 'plain:' + $s
}
function Unprotect-Text([string]$s) {
  if ($s.StartsWith('plain:')) { return $s.Substring(6) }
  Add-Type -AssemblyName System.Security
  return [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($s), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser))
}
function Get-Sha([string]$path) { return (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant() }
function Get-KmError($err) {
  $code = ''
  try { if ($err.Exception.Response) { $code = [string][int]$err.Exception.Response.StatusCode } } catch {}
  $msg = $err.Exception.Message
  try { if ($err.ErrorDetails -and $err.ErrorDetails.Message) { $j = $err.ErrorDetails.Message | ConvertFrom-Json; if ($j.error.message) { $msg = [string]$j.error.message } } } catch {}
  if ($code) { return ('(' + $code + ') ' + $msg) }
  return $msg
}
# エンジンを呼ぶ（JSON は UTF-8 で読み書きする）
function Invoke-Km([string]$Method, [string]$Path, $Body = $null, [switch]$NoAuth) {
  $headers = @{ 'X-KM-PC' = $KM_VERSION }
  if (-not $NoAuth) { $headers['Authorization'] = 'Bearer ' + $script:Token }
  $p = @{ Uri = ($script:Engine.TrimEnd('/') + $Path); Method = $Method; Headers = $headers; UseBasicParsing = $true; TimeoutSec = 60 }
  if ($null -ne $Body) { $p['Body'] = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Depth 6 -Compress)); $p['ContentType'] = 'application/json; charset=utf-8' }
  try { $r = Invoke-WebRequest @p } catch { throw (New-Object Exception (Get-KmError $_)) }
  $txt = [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())
  if ($txt) { return ($txt | ConvertFrom-Json) }
  return $null
}
function ConvertTo-CsvCell($v) {
  $s = if ($null -eq $v) { '' } else { [string]$v }
  if ($s -match '[",\r\n]') { return '"' + ($s -replace '"', '""') + '"' }
  return $s
}
# CSV に足す（はじめは見出しを付ける。Excel で開けるように BOM つきの UTF-8）。開いていて書けないときは false
function Add-CsvLines([string]$path, [string]$header, [string[]]$lines) {
  try {
    if (-not (Test-Path -LiteralPath $path)) { [IO.File]::WriteAllText($path, $header + "`r`n", $Utf8Bom) }
    [IO.File]::AppendAllText($path, (($lines -join "`r`n") + "`r`n"), $Utf8Bom)
    return $true
  } catch {
    Write-Log ('CSV に書けませんでした（Excel で開いていませんか）：' + $path + ' / ' + $_.Exception.Message)
    return $false
  }
}
function Get-Jst($v) {
  $jst = [TimeSpan]::FromHours(9)
  try {
    if ($v -is [DateTime]) { return ([DateTimeOffset]$v).ToOffset($jst) }
    return ([DateTimeOffset]::Parse([string]$v, [Globalization.CultureInfo]::InvariantCulture)).ToOffset($jst)
  } catch { return [DateTimeOffset]::Now.ToOffset($jst) }
}
# 同時に2つ動かさない（自動の保存と、手で押した保存）
function Enter-KmLock {
  $created = $false
  $m = [Threading.Mutex]::new($true, 'Local\KawashimaRecSave', [ref]$created)
  if (-not $created) { $m.Dispose(); return $null }
  return $m
}
function Exit-KmLock($m) { if ($m) { try { $m.ReleaseMutex() } catch {}; $m.Dispose() } }
function Get-FolderState([string]$root) {
  $st = @{ folder = $root; folderOk = $false; freeBytes = $null; totalBytes = $null }
  try {
    $drive = [IO.Path]::GetPathRoot($root)
    if ($drive -and (Test-Path -LiteralPath $drive)) {
      if (-not (Test-Path -LiteralPath $root)) { [void][IO.Directory]::CreateDirectory($root) }
      $st.folderOk = (Test-Path -LiteralPath $root)
      try { $di = New-Object IO.DriveInfo($drive); $st.freeBytes = [long]$di.AvailableFreeSpace; $st.totalBytes = [long]$di.TotalSize } catch {}
    }
  } catch {}
  return $st
}

# ───── 設定を読む ─────
function Initialize-Km {
  $cfg = Read-JsonFile $CfgPath
  if (-not $cfg) { throw '設定がありません。設定ファイル（kawashima-rec-setup.cmd）を開いて、はじめの設定をしてください' }
  if (-not (Test-Path -LiteralPath $TokPath)) { throw 'このパソコンのつなぎがありません。設定ファイルを開いて、つなぎ直してください' }
  $script:Cfg = $cfg
  $script:Engine = [string]$cfg.engine
  $script:Folder = [string]$cfg.folder
  $script:Token = Unprotect-Text ([IO.File]::ReadAllText($TokPath, [Text.Encoding]::UTF8).Trim())
  $st = Read-JsonFile $StatePath
  if (-not $st) { $st = [pscustomobject]@{ callsAfter = 0; saved = 0 } }
  $script:State = $st
}
function Save-State { Write-JsonFile $script:State $StatePath }

# ───── 録音を1つ保存する ─────
function Save-Recording($rec) {
  $dir = Join-Path $script:Folder (([string]$rec.dir) -replace '/', '\')
  [void][IO.Directory]::CreateDirectory($dir)
  $final = Join-Path $dir ([string]$rec.file)
  if (Test-Path -LiteralPath $final) {
    if (((Get-Item -LiteralPath $final).Length -eq [long]$rec.size) -and ((-not $rec.sha256) -or ((Get-Sha $final) -eq [string]$rec.sha256))) { return $final }
    $base = [IO.Path]::GetFileNameWithoutExtension($final); $ext = [IO.Path]::GetExtension($final); $n = 2
    do { $final = Join-Path $dir ('{0} ({1}){2}' -f $base, $n, $ext); $n++ } while (Test-Path -LiteralPath $final)
  }
  [void][IO.Directory]::CreateDirectory($TmpDir)
  $tmp = Join-Path $TmpDir ('rec-' + ([string]$rec.uid -replace '[^\w-]', '') + '.part')
  $url = $script:Engine.TrimEnd('/') + '/api/pc/recordings/' + [Uri]::EscapeDataString([string]$rec.uid) + '/audio'
  try { Invoke-WebRequest -Uri $url -Headers @{ Authorization = ('Bearer ' + $script:Token); 'X-KM-PC' = $KM_VERSION } -OutFile $tmp -UseBasicParsing -TimeoutSec 900 }
  catch { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force }; throw (New-Object Exception (Get-KmError $_)) }
  $size = (Get-Item -LiteralPath $tmp).Length
  $sha = Get-Sha $tmp
  if (($size -ne [long]$rec.size) -or ($rec.sha256 -and ($sha -ne [string]$rec.sha256))) {
    Remove-Item -LiteralPath $tmp -Force
    throw 'ダウンロードしたファイルの中身が違います（次にやり直します）'
  }
  [IO.File]::Move($tmp, $final)
  return $final
}

# ───── 1回分：録音・架電ログ・知らせ ─────
function Invoke-SyncOnce([switch]$Show) {
  $fs = Get-FolderState $script:Folder
  $saved = 0; $lastError = ''
  if (-not $fs.folderOk) {
    $lastError = '保存先のフォルダが見つかりません（外付け HDD がつながっていますか）'
    Write-Log ($lastError + '：' + $script:Folder)
    if ($Show) { Say ('  ［注意］' + $lastError + '：' + $script:Folder) 'Yellow' }
  } else {
    # 録音
    for ($round = 0; $round -lt 20; $round++) {
      $res = Invoke-Km 'GET' '/api/pc/pending?limit=20'
      $list = @($res.recordings)
      if ($list.Count -eq 0) { break }
      $okInRound = 0
      foreach ($rec in $list) {
        try {
          $path = Save-Recording $rec
          $rel = $path.Substring($script:Folder.TrimEnd('\').Length).TrimStart('\')
          $c = $rec.call
          $at = Get-Jst $c.at
          $ym = $at.ToString('yyyy-MM')
          $line = (@($at.ToString('yyyy/MM/dd HH:mm:ss'), $c.agentName, $c.pin, $c.co, $c.number, $c.result, $c.talkSec, $c.project, $rel) | ForEach-Object { ConvertTo-CsvCell $_ }) -join ','
          $csv = Join-Path (Join-Path $script:Folder $ym) ('録音一覧_' + $ym + '.csv')
          [void][IO.Directory]::CreateDirectory((Split-Path -Parent $csv))
          if (-not (Add-CsvLines $csv '日時,アポインター,PIN,会社名,相手の番号,結果,会話秒,案件,ファイル' @($line))) { $lastError = '録音一覧の CSV に書けません（Excel で開いていませんか）'; continue }
          [void](Invoke-Km 'POST' ('/api/pc/recordings/' + [Uri]::EscapeDataString([string]$rec.uid) + '/done') @{ sha256 = (Get-Sha $path); size = (Get-Item -LiteralPath $path).Length; path = $path })
          $saved++; $okInRound++
          if ($Show) { Say ('  保存：' + $rel) 'Green' }
        } catch {
          $lastError = [string]$_.Exception.Message
          Write-Log ('録音を保存できませんでした：' + $rec.uid + ' / ' + $lastError)
          if ($Show) { Say ('  ［注意］' + $lastError) 'Yellow' }
        }
      }
      if ($okInRound -eq 0) { break }
    }
    # 架電ログ（通話の一覧）
    try {
      for ($round = 0; $round -lt 20; $round++) {
        $res = Invoke-Km 'GET' ('/api/pc/calls?after=' + [long]$script:State.callsAfter + '&limit=300')
        $calls = @($res.calls)
        if ($calls.Count -eq 0) { $script:State.callsAfter = [long]$res.next; break }
        $groups = [ordered]@{}
        foreach ($c in $calls) {
          $at = Get-Jst $c.at
          $ym = $at.ToString('yyyy-MM')
          if (-not $groups.Contains($ym)) { $groups[$ym] = New-Object Collections.ArrayList }
          $ans = if ($null -eq $c.answered) { '' } elseif ($c.answered) { 'はい' } else { 'いいえ' }
          $dirTxt = if ($c.direction -eq 'in') { '着信' } else { '発信' }
          $rec = if ($c.recording) { 'あり' } else { '' }
          $cells = @($at.ToString('yyyy/MM/dd HH:mm:ss'), $dirTxt, $c.agentName, $c.pin, $c.number, $c.co, $c.pe, $c.project, $c.pref, $ans, $c.ringSec, $c.talkSec, $c.endLabel, $c.result, $c.memo, $rec, $c.id)
          [void]$groups[$ym].Add(@{ seq = [long]$c.seq; line = (($cells | ForEach-Object { ConvertTo-CsvCell $_ }) -join ',') })
        }
        $stop = $false
        foreach ($ym in $groups.Keys) {
          $csv = Join-Path (Join-Path $script:Folder $ym) ('架電ログ_' + $ym + '.csv')
          [void][IO.Directory]::CreateDirectory((Split-Path -Parent $csv))
          $rows = $groups[$ym]
          if (Add-CsvLines $csv '日時,向き,アポインター,PIN,相手の番号,会社名,担当者,案件,都道府県,つながった,呼出秒,会話秒,終わり方,結果,メモ,録音,通話ID' @($rows | ForEach-Object { $_.line })) {
            $mx = [long]$script:State.callsAfter
            foreach ($row in $rows) { if ([long]$row.seq -gt $mx) { $mx = [long]$row.seq } }
            $script:State.callsAfter = $mx
            Save-State
          } else { $lastError = '架電ログの CSV に書けません（Excel で開いていませんか）'; $stop = $true; break }
        }
        if ($stop -or -not $res.more) { break }
      }
    } catch {
      $lastError = [string]$_.Exception.Message
      Write-Log ('架電ログを取れませんでした：' + $lastError)
    }
  }
  $script:State.saved = [long]$script:State.saved + $saved
  Save-State
  try { [void](Invoke-Km 'POST' '/api/pc/heartbeat' @{ folder = $script:Folder; folderOk = $fs.folderOk; freeBytes = $fs.freeBytes; totalBytes = $fs.totalBytes; version = $KM_VERSION; lastError = $lastError; saved = [long]$script:State.saved }) } catch { Write-Log ('エンジンに知らせられませんでした：' + $_.Exception.Message) }
  if ($saved -gt 0) { Write-Log ('録音を ' + $saved + ' 件保存しました') }
  return $saved
}

# ───── 自動で始める（スタートアップ）・止める ─────
function Get-StartupLink { return (Join-Path ([Environment]::GetFolderPath('Startup')) '川嶋 録音の保存.lnk') }
function Install-Autostart {
  $ps = Join-Path $PSHOME 'powershell.exe'
  $ws = New-Object -ComObject WScript.Shell
  $lnk = $ws.CreateShortcut((Get-StartupLink))
  $lnk.TargetPath = $ps
  $lnk.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $ScriptPath + '" -Loop'
  $lnk.WorkingDirectory = $KmDir
  $lnk.WindowStyle = 7
  $lnk.Description = '川嶋メソッド：録音を外付け HDD に保存する'
  $lnk.Save()
}
function Stop-Running {
  try {
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine -like '*km-rec-save.ps1*-Loop*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  } catch {}
}
function Start-Background {
  Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ('"' + $ScriptPath + '"'), '-Loop') -WindowStyle Hidden
}

# ───── はじめの設定（ダブルクリックで開いたとき） ─────
function Invoke-Setup {
  Say ''
  Say '  川嶋メソッド：録音を外付け HDD に保存する（パソコンの設定）' 'Cyan'
  Say '  ─────────────────────────────────────' 'Cyan'
  [void][IO.Directory]::CreateDirectory($KmDir)
  # この設定ファイルの PowerShell の部分を、保存して使う（BOM つきの UTF-8 にすると、日本語の場所も正しく読める）
  if ($Self -and (Test-Path -LiteralPath $Self)) {
    $t = [IO.File]::ReadAllText($Self, [Text.Encoding]::UTF8)
    $i = $t.IndexOf('#' + 'KMPS#')
    if ($i -ge 0) { [IO.File]::WriteAllText($ScriptPath, $t.Substring($i), $Utf8Bom) }
  }
  $cfg = Read-JsonFile $CfgPath
  if ($cfg -and (Test-Path -LiteralPath $TokPath)) {
    Say ('  いまの設定：保存先 ' + $cfg.folder + ' ／ エンジン ' + $cfg.engine)
    Say ''
    Say '   1  いますぐ保存する'
    Say '   2  設定をやり直す（つなぎ直す・保存先を変える）'
    Say '   3  やめる（自動で保存しない・このパソコンのつなぎを解除）'
    Say '   Enter だけ：閉じる'
    $a = Read-Host '  番号'
    if ($a -eq '1') {
      Initialize-Km
      $lk = Enter-KmLock
      if (-not $lk) { Say '  自動の保存が動いています。3分以内に保存されます（いまの様子は、管理画面の「設定 → 録音の保存先」で見られます）' 'Green'; return }
      try { $n = Invoke-SyncOnce -Show; Say ('  保存した録音：' + $n + ' 件') 'Green' } finally { Exit-KmLock $lk }
      return
    }
    if ($a -eq '3') {
      try { Initialize-Km; [void](Invoke-Km 'POST' '/api/pc/unlink' @{}) } catch { Say ('  （エンジンでの解除は、管理画面の「設定 → 録音の保存先」で「解除」を押してください：' + $_.Exception.Message + '）') 'Yellow' }
      Stop-Running
      Remove-Item -LiteralPath (Get-StartupLink) -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $TokPath -Force -ErrorAction SilentlyContinue
      Say '  やめました（保存した録音・CSV は、そのまま残っています）' 'Green'
      return
    }
    if ($a -ne '2') { return }
  }
  $engine = $KM_ENGINE
  if (-not $engine -or $engine -like '*{{*') { $engine = Read-Host '  エンジンの URL（https://…）' }
  Say ('  エンジン：' + $engine)
  $code = (Read-Host '  管理画面の「🔗 パソコンをつなぐ」に出ているコード（8文字）').Trim()
  $name = Read-Host ('  このパソコンの名前（Enter だけ：' + $env:COMPUTERNAME + '）')
  if (-not $name) { $name = $env:COMPUTERNAME }
  $script:Engine = $engine
  try { $r = Invoke-Km 'POST' '/api/pc/link' @{ code = $code; name = $name } -NoAuth }
  catch { Say ('  ［エラー］つなげませんでした：' + $_.Exception.Message) 'Red'; return }
  $folder = [string]$r.folder
  if (-not $folder) { $folder = $KM_FOLDER }
  $f2 = Read-Host ('  保存先のフォルダ（Enter だけ：' + $folder + '）')
  if ($f2) { $folder = $f2.Trim().Trim('"') }
  $folder = $folder.TrimEnd('\')
  Write-JsonFile ([pscustomobject]@{ engine = $engine; folder = $folder; name = [string]$r.name; version = $KM_VERSION }) $CfgPath
  [IO.File]::WriteAllText($TokPath, (Protect-Text ([string]$r.token)), $Utf8)
  if (-not (Test-Path -LiteralPath $StatePath)) { Write-JsonFile ([pscustomobject]@{ callsAfter = 0; saved = 0 }) $StatePath }
  Say ('  ［完了］つなぎました：' + $r.name) 'Green'
  $fs = Get-FolderState $folder
  if (-not $fs.folderOk) { Say ('  ［注意］いま保存先（' + $folder + '）が見つかりません。外付け HDD をつなぐと、自動で保存を始めます') 'Yellow' }
  if ($IsWin) { Stop-Running; Start-Sleep -Milliseconds 500 }
  Initialize-Km
  $lk = Enter-KmLock
  try { $n = Invoke-SyncOnce -Show; Say ('  いま保存した録音：' + $n + ' 件') 'Green' } catch { Say ('  ［注意］' + $_.Exception.Message) 'Yellow' } finally { Exit-KmLock $lk }
  if ($IsWin) {
    try { Install-Autostart } catch { Say ('  ［注意］ログインしたときに自動で始める設定ができませんでした：' + $_.Exception.Message) 'Yellow' }
    Start-Background
    Say '  ［完了］これから、パソコンにログインしているあいだ、3分ごとに自動で保存します（パソコンを入れなおしたあとも、自動で始まります）' 'Green'
  }
  Say ('  記録：' + $LogPath)
}

# ───── 動かし方 ─────
if ($Setup) {
  try { Invoke-Setup } catch { Say ('  ［エラー］' + $_.Exception.Message) 'Red'; Write-Log ('設定：' + $_.Exception.Message) }
  return
}
if ($Once) {
  Initialize-Km
  $lk = Enter-KmLock
  if (-not $lk) { return }
  try { [void](Invoke-SyncOnce) } finally { Exit-KmLock $lk }
  return
}
if ($Loop) {
  $mtx = Enter-KmLock
  if (-not $mtx) { return }   # もう動いている
  Write-Log ('自動の保存を始めました（' + $KM_VERSION + '）')
  while ($true) {
    $wait = $KM_INTERVAL_SEC
    try { Initialize-Km; [void](Invoke-SyncOnce) }
    catch {
      Write-Log ('止まりました（次にやり直します）：' + $_.Exception.Message)
      if ($_.Exception.Message -like '(401)*') { $wait = 1800 }
    }
    Start-Sleep -Seconds $wait
  }
}
