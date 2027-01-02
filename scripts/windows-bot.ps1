# 윈도우에서 디스코드 봇을 켜고 끄는 도구. 봇 폴더의 manage.bat으로 부릅니다 (더블클릭하면 메뉴).
#
#   setup      설치·설정 도우미: 필요한 프로그램 확인 → 패키지 설치 → 설정 → Claude 로그인 → 켜기
#   update     새 버전 받기 (받은 뒤 봇을 다시 켭니다)
#   install    PC에 로그인하면 창 없이 자동으로 켜지게 등록하고, 지금 켭니다
#   uninstall  자동 시작 등록과 봇 감시를 지웁니다 (켜져 있으면 끕니다)
#   start      창 없이 켭니다
#   stop       끄고 봇 감시 등록도 지웁니다 (봇이 실행 중인 Claude 작업도 함께 끝냅니다)
#   restart    껐다 켭니다. .env를 바꾼 뒤에 씁니다
#   status     켜져 있는지, 자동 시작이 등록돼 있는지 보여줍니다
#   log        최근 로그를 보여줍니다
#   test       기능 시험 (설정 점검, 가짜 Claude 흐름 시험, 실제 Claude 시험)
#   backup     백업 만들기 (설정(.env)·상태·기억·작업 폴더 → backups/ 또는 BACKUP_DIR)
#   backup verify <파일> | list | prune   백업 검사 · 목록 · 보관 정리 (tools/backup.mjs)
#   restore <파일> [--force] [--start]   백업에서 복원 (봇을 끄고 복원, 켜져 있었다면 다시 켬)
#   foreground 지금 창에서 켭니다 (창을 닫으면 봇도 꺼집니다)
#   run        작업 스케줄러가 쓰는 내부 명령입니다. 직접 쓸 일은 없습니다
#   lib        설치 도우미가 이 파일의 함수만 가져다 쓸 때 쓰는 내부 명령입니다 (아무것도 실행하지 않음)
#
# 관리자 권한은 필요 없습니다. 지금 로그인한 사용자 계정으로만 돕니다.
# 이 파일은 인터넷에서 아무것도 받지 않습니다. 받아서 설치하는 일(setup, update)은 windows-setup.ps1이 합니다.
param(
  [ValidateSet('menu', 'setup', 'update', 'install', 'uninstall', 'start', 'stop', 'restart', 'status', 'log', 'test', 'backup', 'restore', 'foreground', 'run', 'lib')]
  [string]$Action = 'menu',
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ExtraArgs = @()
)

$ErrorActionPreference = 'Stop'
$BotDir = [System.IO.Path]::GetDirectoryName($PSScriptRoot)
$BotJs = Join-Path $BotDir 'bot.js'
$LogDir = Join-Path $BotDir 'logs'
$OutLog = Join-Path $LogDir 'bot.log'
$ErrLog = Join-Path $LogDir 'bot.err.log'
$TaskName = 'ClaudeDiscordBot'
$Self = $PSCommandPath

function Get-NodeExe {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $fallback = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  if (Test-Path -LiteralPath $fallback) { return $fallback }
  throw 'Node.js(node.exe)를 찾을 수 없습니다. Node.js를 설치한 뒤 다시 하세요.'
}

# 이 폴더의 봇(node bot.js)이 돌고 있는 프로세스를 찾는다.
# 봇 폴더에서 'node bot.js'(npm start)로 켠 봇은 명령줄에 폴더가 없다. 봇이 켜질 때 적어 두는 번호(bot.pid)로 알아본다.
# 번호가 맞을 때만 이 봇으로 친다: 이름이 같은 다른 프로그램의 bot.js를 이 봇으로 잘못 알고 끄지 않게.
# 관리자 권한으로 켠 봇은 명령줄이 보이지 않는다(빈 값). 그때는 번호가 맞고, 켜진 때가 번호를 적은 때와 비슷하면 이 봇으로 친다.
function Get-BotProcess {
  $escaped = [regex]::Escape($BotJs)
  $known = ''
  $written = $null
  $pidFile = Join-Path $BotDir 'bot.pid'
  if (Test-Path -LiteralPath $pidFile) {
    $known = "$(Get-Content -LiteralPath $pidFile -TotalCount 1)".Trim()
    $written = (Get-Item -LiteralPath $pidFile -Force).LastWriteTime
  }
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object {
    $cl = $_.CommandLine
    $mine = $known -and "$($_.ProcessId)" -eq $known
    if (-not $cl) { return $mine -and $_.CreationDate -and [math]::Abs(($written - $_.CreationDate).TotalMinutes) -lt 2 }
    # 봇을 켜 주는 실행기(run-logged.cjs)도 명령줄에 봇의 경로가 있지만 봇이 아니다. 봇이 끝나면 함께 끝난다.
    $cl -notmatch 'run-logged\.cjs' -and ($cl -match $escaped -or ($mine -and $cl -match '(^|[\s"\\/])bot(\.js)?"?\s*$'))
  }
}

# 자동 시작 등록을 찾는다. 등록은 PC에 하나뿐이라, 다른 폴더의 봇이 등록한 것이면 내 것으로 치지 않는다.
function Get-AnyBotTask {
  Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
}

function Test-MyTask($Task) {
  foreach ($a in @($Task.Actions)) {
    if ($a.Arguments -and $a.Arguments.IndexOf($Self, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
  }
  return $false
}

function Get-BotTask {
  $task = Get-AnyBotTask
  if ($task -and (Test-MyTask $task)) { return $task }
  return $null
}

function Test-EnvReady {
  $envFile = Join-Path $BotDir '.env'
  if (-not (Test-Path -LiteralPath $envFile)) {
    Write-Host '.env가 없습니다. manage.bat 메뉴의 "8. 설치·설정 도우미"를 먼저 하세요 (설정만 하려면 봇 폴더에서 npm run setup).' -ForegroundColor Yellow
    return $false
  }
  if (-not (Test-Path -LiteralPath (Join-Path $BotDir 'node_modules\discord.js'))) {
    Write-Host '패키지가 설치돼 있지 않습니다. manage.bat 메뉴의 "8. 설치·설정 도우미"를 하거나, 봇 폴더에서 npm install 을 하세요.' -ForegroundColor Yellow
    return $false
  }
  return $true
}

function Write-BotState {
  $procs = @(Get-BotProcess)
  if ($procs.Count -eq 0) {
    Write-Host '봇: 꺼져 있음' -ForegroundColor Yellow
  } else {
    foreach ($p in $procs) {
      $since = $p.CreationDate
      Write-Host ("봇: 켜져 있음 (PID {0}, {1}부터)" -f $p.ProcessId, $since) -ForegroundColor Green
    }
    if ($procs.Count -gt 1) {
      Write-Host '⚠ 봇이 두 개 이상 켜져 있습니다. 같은 메시지에 두 번 답할 수 있으니 stop 후 다시 켜세요.' -ForegroundColor Red
    }
  }
  $task = Get-AnyBotTask
  if (-not $task) {
    Write-Host '자동 시작: 등록 안 됨'
  } elseif (Test-MyTask $task) {
    Write-Host '자동 시작: 등록됨 (로그인하면 창 없이 켜짐)'
  } else {
    Write-Host '자동 시작: 다른 폴더의 봇이 등록돼 있음 (이 폴더의 봇은 등록 안 됨)'
  }
}

function Show-Log([int]$Lines = 30) {
  foreach ($f in @($OutLog, $ErrLog)) {
    Write-Host ''
    Write-Host "── $(Split-Path -Leaf $f) (마지막 $($Lines)줄) ──"
    if (Test-Path -LiteralPath $f) {
      Get-Content -LiteralPath $f -Tail $Lines -Encoding UTF8
    } else {
      Write-Host '(아직 없음)'
    }
  }
}

# 작업 스케줄러가 부르는 본체: 로그를 남기며 봇을 켜고, 봇이 끝날 때까지 기다린다.
function Invoke-Run {
  if (@(Get-BotProcess).Count -gt 0) { return }  # 이미 켜져 있으면 하나 더 켜지 않음
  # 봇을 켜고 로그 파일에 남기는 일은 run-logged.cjs가 한다.
  # (PowerShell의 Start-Process는 폴더 이름에 [ ] 가 있으면 로그 파일을 만들지 못한다.)
  # 봇의 경로($BotJs)를 그대로 넘긴다: Get-BotProcess가 명령줄에서 이 경로를 찾아 이 폴더의 봇을 알아본다.
  # 넘기지 않으면 링크(정션)로 연 폴더에서 경로가 달라져, 켜 놓고도 "꺼져 있음"으로 보이고 봇이 두 개 켜진다.
  & (Get-NodeExe) (Join-Path $BotDir 'scripts\run-logged.cjs') $BotJs
}

function Start-Bot {
  if (@(Get-BotProcess).Count -gt 0) {
    Write-Host '봇이 이미 켜져 있습니다.'
    Write-BotState
    return
  }
  if (-not (Test-EnvReady)) { return }
  if (Get-BotTask) {
    Start-ScheduledTask -TaskName $TaskName
  } else {
    Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @(
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ('"{0}"' -f $Self), 'run'
    )
  }
  # 디스코드에 접속하는 데 몇 초 걸린다.
  # 로그는 봇이 뜬 뒤에만 본다: 뜨기 전에는 앞에 켰을 때의 로그("로그인: ...")가 그대로 남아 있어서,
  # 그것을 보고 기다리기를 그만두면 느린 PC에서는 봇이 뜨기도 전에 "켜지지 않았습니다"라고 하게 된다.
  $seen = $false
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 1
    if (@(Get-BotProcess).Count -gt 0) {
      $seen = $true
      if ((Test-Path -LiteralPath $OutLog) -and (Select-String -LiteralPath $OutLog -Pattern '로그인:' -Quiet -Encoding UTF8)) { break }
    } elseif ($seen -or $i -ge 9) {
      # 떴다가 바로 꺼졌거나, 10초가 지나도 뜨지 않았다
      break
    }
  }
  if (@(Get-BotProcess).Count -gt 0) {
    Write-Host '봇을 켰습니다. 창 없이 돌고 있습니다.' -ForegroundColor Green
  } else {
    Write-Host '봇이 켜지지 않았습니다. 아래 로그를 확인하세요.' -ForegroundColor Red
  }
  Show-Log 10
}

function Stop-Bot {
  $procs = @(Get-BotProcess)
  if (Get-BotTask) { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue }
  if ($procs.Count -eq 0) {
    Write-Host '봇이 꺼져 있습니다.'
    return
  }
  foreach ($p in $procs) {
    # /T: 봇이 실행 중인 Claude 작업까지 함께 끝낸다
    & taskkill.exe /PID $p.ProcessId /T /F | Out-Null
  }
  Start-Sleep -Seconds 1
  if (@(Get-BotProcess).Count -eq 0) {
    Write-Host '봇을 껐습니다.'
  } else {
    Write-Host '봇이 아직 꺼지지 않았습니다. 잠시 뒤 다시 해 보세요.' -ForegroundColor Red
    if (@(Get-BotProcess | Where-Object { -not $_.CommandLine }).Count -gt 0) {
      Write-Host '관리자 권한으로 켠 봇입니다. manage.bat을 마우스 오른쪽 단추로 눌러 "관리자 권한으로 실행"한 뒤 끄고, 다음부터는 그냥 더블클릭해서 켜세요.'
    }
  }
}

# 봇 감시 작업(OperionyxBotWatch)을 지운다. 감시가 남아 있으면 5분 안에 봇을 다시 켜 버린다.
# 봇을 끄거나 자동 시작을 해제할 때 함께 불러, 일시 중지가 정말 일시 중지가 되게 한다.
# 이 폴더의 감시만 지운다 — 작업은 PC에 하나뿐이라, 다른 폴더가 등록한 감시면 손대지 않는다 (Test-MyTask 관례).
function Remove-BotWatch {
  $task = Get-ScheduledTask -TaskName 'OperionyxBotWatch' -ErrorAction SilentlyContinue
  if (-not $task) { return }
  $watchPs = Join-Path $PSScriptRoot 'bot-watch.ps1'
  foreach ($a in @($task.Actions)) {
    if ($a.Arguments -and $a.Arguments.IndexOf($watchPs, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
      Unregister-ScheduledTask -TaskName 'OperionyxBotWatch' -Confirm:$false
      Write-Host '봇 감시 등록을 지웠습니다. 이제 봇을 끄면 5분 안에 다시 켜지지 않습니다.'
      return
    }
  }
}

function Install-BotTask {
  if (-not (Test-EnvReady)) { return }
  $null = Get-NodeExe
  $old = Get-AnyBotTask
  if ($old -and -not (Test-MyTask $old)) {
    # 자동 시작은 한 폴더만 등록된다. 전에 등록한 폴더의 봇은 끄고 이 폴더로 바꾼다.
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Write-Host '전에 다른 폴더의 봇이 등록돼 있었습니다. 이 폴더의 봇으로 바꿔 등록합니다.' -ForegroundColor Yellow
  }
  $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  $arg = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" run' -f $Self
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg -WorkingDirectory $BotDir
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
  # 네트워크가 잡힐 때까지 조금 기다렸다가 켠다
  $trigger.Delay = 'PT30S'
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Principal $principal -Description 'Claude 디스코드 봇 (로그인하면 창 없이 켜짐)' -Force | Out-Null
  Write-Host "자동 시작을 등록했습니다. 이제 $user 계정으로 로그인하면 봇이 창 없이 켜집니다." -ForegroundColor Green

  $procs = @(Get-BotProcess)
  if ($procs.Count -gt 0) {
    Write-Host ''
    Write-Host '지금 다른 창에서 켠 봇이 있어서 새로 켜지는 않았습니다.' -ForegroundColor Yellow
    Write-Host '그 창에서 Ctrl+C로 끈 뒤 이 도구에서 "켜기"를 고르거나, 다음 로그인부터 자동으로 켜집니다.'
    return
  }
  Start-Bot
}

function Uninstall-BotTask {
  # 감시를 먼저 지운다 — 자동 시작이 등록돼 있지 않아도, 감시가 남아 있으면 5분 안에 봇을 다시 켠다.
  Remove-BotWatch
  if (-not (Get-BotTask)) {
    Write-Host '자동 시작이 등록돼 있지 않습니다.'
    return
  }
  Stop-Bot
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host '자동 시작 등록을 지웠습니다. 앞으로는 manage.bat에서 "켜기"를 골라 켜세요.'
}

function Invoke-Foreground {
  if (@(Get-BotProcess).Count -gt 0) {
    Write-Host '봇이 이미 켜져 있습니다 (자동 시작 또는 다른 창).' -ForegroundColor Yellow
    Write-Host '두 개를 켜면 같은 메시지에 두 번 답하므로, 여기서는 켜지 않습니다.'
    Write-Host '끄려면 manage.bat에서 "끄기"를 고르세요.'
    return
  }
  if (-not (Test-EnvReady)) { return }
  Set-Location -LiteralPath $BotDir
  & (Get-NodeExe) $BotJs
}

function Invoke-SelfTest {
  Write-Host ''
  Write-Host '==== 기능 시험 ===='
  Write-Host '  1. 설정 점검 (무료, 몇 초): .env, 디스코드 토큰과 권한, Claude 로그인, 작업 폴더'
  Write-Host '  2. 흐름 시험 (무료, 1분 안쪽): 가짜 Claude로 오너, 리뷰어, 중재자의 모든 경우'
  Write-Host '  3. 실제 Claude 시험 (사용량 듦, 몇 분): 임시 폴더에서 오너, !검토, 중재자, 테스트 실행'
  Write-Host '  4. 전부'
  Write-Host '  0. 돌아가기'
  $modes = @{ '1' = 'check'; '2' = 'flow'; '3' = 'real'; '4' = 'all' }
  $c = Read-Host '번호'
  if ($null -eq $c) { return }
  $m = $modes[$c.Trim()]
  if (-not $m) { return }
  if ($m -eq 'real' -or $m -eq 'all') {
    $yes = Read-Host '실제 Claude 시험은 Claude 사용량이 듭니다 (실행 5~8회). 계속할까요? [y/N]'
    if ($null -eq $yes -or $yes.Trim() -notmatch '^[yY]') { return }
  }
  Push-Location -LiteralPath $BotDir
  try {
    & (Get-NodeExe) (Join-Path $BotDir 'tools\selftest.mjs') $m
  } finally {
    Pop-Location
  }
}

# 설치·설정 도우미와 업데이트는 windows-setup.ps1이 한다 (그 파일만 인터넷에서 받아 설치한다).
# 끝난 값은 $script:HelperCode 에 남긴다 (0: 끝까지 함 · 1: 중간에 멈춤 · 3: 물어볼 수 없어서 설정을 못 함).
function Invoke-Helper([string]$Mode) {
  $script:HelperCode = 1
  try {
    & (Join-Path $PSScriptRoot 'windows-setup.ps1') -Mode $Mode
    $script:HelperCode = $LASTEXITCODE
  } catch {
    Write-Host "[오류] $($_.Exception.Message)" -ForegroundColor Red
  }
}

# 함수 안에서 & $node 출력을 그대로 화면에 보내기 위해, 끝난 값은 return이 아니라 $script:ActionCode에 남긴다.
function Invoke-BackupCommand([string[]]$BackupArgs) {
  $script:ActionCode = 1
  try { $node = Get-NodeExe } catch { Write-Host "[오류] $($_.Exception.Message)" -ForegroundColor Red; return }
  $tool = Join-Path $BotDir 'tools\backup.mjs'
  if (-not (Test-Path -LiteralPath $tool)) {
    Write-Host '백업 도구(tools\backup.mjs)가 없습니다. manage.bat의 9번(업데이트)으로 새 버전을 받으세요.' -ForegroundColor Red
    return
  }
  $list = @($tool)
  if (@($BackupArgs).Count -eq 0) { $list += 'create' }
  elseif (@('create', 'verify', 'list', 'prune', '-h', '--help', 'help') -contains $BackupArgs[0]) { $list += $BackupArgs }
  else { $list += 'create'; $list += $BackupArgs }
  $list += @('--bot-dir', $BotDir)
  Push-Location -LiteralPath $BotDir
  try { & $node @list } finally { Pop-Location }
  $script:ActionCode = $LASTEXITCODE
}

function Invoke-RestoreCommand([string[]]$RestoreArgs) {
  $script:ActionCode = 1
  try { $node = Get-NodeExe } catch { Write-Host "[오류] $($_.Exception.Message)" -ForegroundColor Red; return }
  $tool = Join-Path $BotDir 'tools\backup.mjs'
  if (-not (Test-Path -LiteralPath $tool)) {
    Write-Host '백업 도구(tools\backup.mjs)가 없습니다. manage.bat의 9번(업데이트)으로 새 버전을 받으세요.' -ForegroundColor Red
    return
  }
  $start = $false
  $pass = New-Object System.Collections.Generic.List[string]
  foreach ($a in @($RestoreArgs)) {
    if ($a -eq '--start') { $start = $true } else { $pass.Add($a) }
  }
  if ($pass.Count -eq 0) {
    Write-Host '쓰는 법: manage.bat restore <백업.tar.gz> [--force] [--working-dir 경로] [--memory-dir 경로] [--state-dir 경로] [--start]' -ForegroundColor Yellow
    $script:ActionCode = 2
    return
  }
  $list = @($tool, 'restore') + $pass.ToArray() + @('--bot-dir', $BotDir)
  $wasRunning = (@(Get-BotProcess).Count -gt 0)
  if ($wasRunning) {
    Write-Host '복원하기 전에 봇을 끕니다.'
    Stop-Bot
  }
  Push-Location -LiteralPath $BotDir
  try { & $node @list } finally { Pop-Location }
  $code = $LASTEXITCODE
  if ($code -ne 0) {
    if ($wasRunning) {
      Write-Host '복원하지 못했습니다. 꺼 두었던 봇을 다시 켭니다.' -ForegroundColor Yellow
      Start-Bot
    }
    $script:ActionCode = $code
    return
  }
  if ($wasRunning -or $start) {
    if ($env:CLAUDE_BOT_NO_START -eq '1') {
      Write-Host 'CLAUDE_BOT_NO_START=1 이라 봇을 다시 켜지 않습니다 (manage.bat에서 켜기를 고르세요).'
      $script:ActionCode = 0
      return
    }
    Start-Bot
    if (@(Get-BotProcess).Count -eq 0) {
      Write-Host '복원은 했지만 봇을 다시 켜지 못했습니다. 위의 로그를 확인하세요.' -ForegroundColor Red
      return
    }
  } else {
    Write-Host '봇은 꺼져 있습니다. manage.bat에서 "켜기"를 고르거나 manage.bat start 로 켜세요.'
  }
  $script:ActionCode = 0
}

function Show-Menu {
  for (;;) {
    Write-Host ''
    Write-Host '==== Claude 디스코드 봇 관리 ===='
    Write-BotState
    $ready = (Test-Path -LiteralPath (Join-Path $BotDir '.env')) -and (Test-Path -LiteralPath (Join-Path $BotDir 'node_modules\discord.js'))
    if (-not $ready) { Write-Host '아직 설치가 끝나지 않았습니다. 8번(설치·설정 도우미)부터 하세요.' -ForegroundColor Yellow }
    Write-Host ''
    Write-Host '  1. 켜기'
    Write-Host '  2. 끄기'
    Write-Host '  3. 다시 켜기 (.env를 바꾼 뒤)'
    Write-Host '  4. 로그 보기'
    Write-Host '  5. PC 켜면 자동 시작 등록'
    Write-Host '  6. 자동 시작 해제'
    Write-Host '  7. 기능 시험 (중재자 포함)'
    Write-Host '  8. 설치·설정 도우미 (처음 설치, 설정 바꾸기)'
    Write-Host '  9. 업데이트 (새 버전 받기)'
    Write-Host '  b. 백업 만들기 (설정·기억·작업 폴더)'
    Write-Host '  r. 백업에서 복원 (봇을 끄고 복원)'
    Write-Host '  0. 나가기'
    $c = Read-Host '번호'
    if ($null -eq $c) { return }  # 입력이 끝났으면(창이 닫히는 중 등) 나감
    switch ($c.Trim()) {
      '1' { Start-Bot }
      '2' { Stop-Bot; Remove-BotWatch }
      '3' { Stop-Bot; Start-Bot }
      '4' { Show-Log 30 }
      '5' { Install-BotTask }
      '6' { Uninstall-BotTask }
      '7' { Invoke-SelfTest }
      '8' { Invoke-Helper 'setup' }
      '9' { Invoke-Helper 'update' }
      'b' { Invoke-BackupCommand @() }
      'r' {
        $p = Read-Host '백업 파일 경로'
        if ($null -ne $p) {
          $p = "$p".Trim().Trim('"').Trim("'")
          if ($p) { Invoke-RestoreCommand @($p) }
        }
      }
      '0' { return }
      default { Write-Host '0~9 중에서 골라 주세요.' }
    }
  }
}

switch ($Action) {
  'menu' { Show-Menu }
  'setup' { Invoke-Helper 'setup'; exit $script:HelperCode }
  'update' { Invoke-Helper 'update'; exit $script:HelperCode }
  'install' { Install-BotTask }
  'uninstall' { Uninstall-BotTask }
  'start' { Start-Bot }
  'stop' { Stop-Bot; Remove-BotWatch }
  'restart' { Stop-Bot; Start-Bot }
  'status' { Write-BotState; Show-Log 10 }
  'log' { Show-Log 50 }
  'test' { Invoke-SelfTest }
  'backup' { Invoke-BackupCommand $ExtraArgs; exit $script:ActionCode }
  'restore' { Invoke-RestoreCommand $ExtraArgs; exit $script:ActionCode }
  'foreground' { Invoke-Foreground }
  'run' { Invoke-Run }
}
