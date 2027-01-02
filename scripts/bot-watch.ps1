# 디스코드 봇 감시 도구. 5분마다 봇이 켜져 있는지 확인하고, 죽어 있으면 다시 켠다.
#
#   .\bot-watch.ps1              감시 작업 등록 (또는 갱신) — 5분마다 확인
#   .\bot-watch.ps1 status       감시 등록 상태와 봇 현재 상태
#   .\bot-watch.ps1 uninstall    감시 등록을 지움
#   .\bot-watch.ps1 check        작업 스케줄러가 부르는 내부 명령입니다. 직접 쓸 일은 없습니다
#
# 봇을 일시적으로 끄려면 uninstall을 먼저 하세요 — 그래야 5분 안에 다시 켜지지 않습니다.
# (관리 도구(manage.bat / windows-bot.ps1 stop)로 끄면 감시 등록이 함께 지워지니, uninstall을 먼저 할 필요가 없습니다.)
# 감시는 별도 Windows 작업 스케줄러 작업(OperionyxBotWatch)으로 돈다. 이 파일은 인터넷에서 아무것도 받지 않는다.
param(
  [ValidateSet('install', 'status', 'uninstall', 'check')]
  [string]$WatchAction = 'install'
)

$ErrorActionPreference = 'Stop'
$WatchSelf = $PSCommandPath
$WatchTask = 'OperionyxBotWatch'

# 관리 도구의 함수(Get-BotProcess, Invoke-Run, Test-EnvReady 등)와 $BotDir·$BotJs를 가져다 쓴다
. (Join-Path $PSScriptRoot 'windows-bot.ps1') lib

function Show-WatchState {
  $task = Get-ScheduledTask -TaskName $WatchTask -ErrorAction SilentlyContinue
  if (-not $task) {
    Write-Host '봇 감시: 등록 안 됨'
  } else {
    $info = $task | Get-ScheduledTaskInfo
    Write-Host '봇 감시: 등록됨 (5분마다 봇이 켜져 있는지 확인)'
    Write-Host "마지막 실행: $($info.LastRunTime) / 결과: $($info.LastTaskResult)"
    Write-Host "다음 실행: $($info.NextRunTime)"
  }
  $procs = @(Get-BotProcess)
  if ($procs.Count -eq 0) {
    Write-Host '봇: 꺼져 있음' -ForegroundColor Yellow
  } else {
    foreach ($p in $procs) {
      Write-Host ("봇: 켜져 있음 (PID {0}, {1}부터)" -f $p.ProcessId, $p.CreationDate) -ForegroundColor Green
    }
  }
}

switch ($WatchAction) {
  'install' {
    $null = Get-NodeExe
    # check를 창 없이 5분마다 돌린다. 봇이 살아 있는 동안 check는 기다리는 채로 있고,
    # 봇이 죽으면 다음 확인에 다시 켠다. 작업은 한 번에 하나만 돈다 (IgnoreNew).
    $taskAction = New-ScheduledTaskAction -Execute 'powershell.exe' `
      -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" check' -f $WatchSelf) `
      -WorkingDirectory $BotDir
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
      -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration ([TimeSpan]::MaxValue)
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
      -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
    if (Get-ScheduledTask -TaskName $WatchTask -ErrorAction SilentlyContinue) {
      Set-ScheduledTask -TaskName $WatchTask -Action $taskAction -Trigger $trigger -Settings $settings | Out-Null
      Write-Host '봇 감시 작업을 갱신했습니다 (5분마다 확인, 죽으면 재시작).' -ForegroundColor Green
    } else {
      Register-ScheduledTask -TaskName $WatchTask -Action $taskAction -Trigger $trigger `
        -Principal $principal -Settings $settings -Description '봇이 죽으면 5분 안에 다시 켜우는 감시' | Out-Null
      Write-Host '봇 감시 작업을 등록했습니다 (5분마다 확인, 죽으면 재시작).' -ForegroundColor Green
    }
    # 지금 꺼져 있으면 5분까지 기다리지 않고 바로 한 번 확인한다 (켜져 있으면 바로 끝남)
    Start-ScheduledTask -TaskName $WatchTask
    Write-Host '봇을 일시적으로 끄려면 .\bot-watch.ps1 uninstall을 먼저 하세요. (관리 도구로 끄면 감시 등록도 함께 지워집니다.)'
  }
  'status' { Show-WatchState }
  'uninstall' {
    if (Get-ScheduledTask -TaskName $WatchTask -ErrorAction SilentlyContinue) {
      Unregister-ScheduledTask -TaskName $WatchTask -Confirm:$false
      Write-Host '봇 감시 등록을 지웠습니다. 이제 봇을 끄면 다시 켜지지 않습니다.'
    } else {
      Write-Host '봇 감시: 등록 안 됨'
    }
  }
  'check' {
    if (@(Get-BotProcess).Count -gt 0) { return }  # 이미 켜져 있음 — 건드리지 않음
    if (-not (Test-EnvReady)) { return }           # 준비가 안 됐으면 재시작하지 않음
    Invoke-Run                                     # 봇이 끝날 때까지 기다린다 (작업 인스턴스는 이 채로 있음)
  }
}
