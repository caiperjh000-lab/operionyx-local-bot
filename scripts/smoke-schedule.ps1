# 주간 자동 smoke 등록 도구.
#
#   .\smoke-schedule.ps1            매주 월요일 오전 9시에 smoke를 돌리는 작업 등록(또는 갱신)
#   .\smoke-schedule.ps1 status     등록 상태와 마지막 실행 결과를 보여줌
#   .\smoke-schedule.ps1 uninstall  등록을 지움
#
# smoke 자체는 임시 폴더에서 도는 독립 시험이라, 운영 중인 봇을 끄거나 디스코드를 건드리지 않는다.
param(
  [ValidateSet('install', 'status', 'uninstall')]
  [string]$Action = 'install'
)

$ErrorActionPreference = 'Stop'
$BotDir = [System.IO.Path]::GetDirectoryName($PSScriptRoot)
$TaskName = 'OperionyxWeeklySmoke'

function Get-NodeExe {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $fallback = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  if (Test-Path -LiteralPath $fallback) { return $fallback }
  throw 'Node.js(node.exe)를 찾을 수 없습니다. Node.js를 설치한 뒤 다시 하세요.'
}

function Show-Status {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if (-not $task) {
    Write-Host '주간 smoke: 등록 안 됨'
    return
  }
  $info = $task | Get-ScheduledTaskInfo
  Write-Host "주간 smoke: 등록됨 (매주 월요일 오전 9시)"
  Write-Host "마지막 실행: $($info.LastRunTime) / 결과: $($info.LastTaskResult)"
  Write-Host "다음 실행: $($info.NextRunTime)"
}

switch ($Action) {
  'install' {
    $node = Get-NodeExe
    # powershell 중개 없이 node.exe를 작업 실행 파일로 직접 띄운다.
    $smoke = Join-Path $BotDir 'scripts\smoke.mjs'
    # 로컬 변수는 $Action(스크립트 매개변수)과 다른 이름으로 낸다. PowerShell은 변수 이름에 대소문자를 가리지 않아, $action으로 쓰면 매개변수 값을 덮어써 작업 등록이 깨진다.
    $taskAction = New-ScheduledTaskAction -Execute $node -Argument ('"{0}"' -f $smoke) -WorkingDirectory $BotDir
    $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday -At 9:00am
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
      Set-ScheduledTask -TaskName $TaskName -Action $taskAction -Trigger $trigger -Settings $settings | Out-Null
      Write-Host '주간 smoke 작업을 갱신했습니다 (매주 월요일 오전 9시).' -ForegroundColor Green
    } else {
      Register-ScheduledTask -TaskName $TaskName -Action $taskAction -Trigger $trigger -Principal $principal -Settings $settings -Description '봇이 켜지는지 매주 자동 확인하는 smoke 시험' | Out-Null
      Write-Host '주간 smoke 작업을 등록했습니다 (매주 월요일 오전 9시).' -ForegroundColor Green
    }
  }
  'status' { Show-Status }
  'uninstall' {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
      Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
      Write-Host '주간 smoke 등록을 지웠습니다.'
    } else {
      Write-Host '주간 smoke: 등록 안 됨'
    }
  }
}
