# 탁구장 인원 세기 - PC 부팅 시 자동 실행 등록 (관리자 PowerShell에서 실행)
#   powershell -ExecutionPolicy Bypass -File install_task.ps1
# 해제: powershell -ExecutionPolicy Bypass -File install_task.ps1 -Remove
param([switch]$Remove)
$ErrorActionPreference = "Stop"
$Name = "PingPongPeopleCounter"
$Dir = $PSScriptRoot

if ($Remove) {
    Unregister-ScheduledTask -TaskName $Name -Confirm:$false -ErrorAction SilentlyContinue
    Remove-NetFirewallRule -DisplayName $Name -ErrorAction SilentlyContinue
    Write-Host "자동 실행을 해제했습니다."
    exit
}

$Python = Join-Path $Dir ".venv\Scripts\python.exe"
if (-not (Test-Path $Python)) { throw "먼저 setup.bat 을 실행하세요 ($Python 없음)" }

$Action = New-ScheduledTaskAction -Execute $Python -Argument "person_counter.py --quiet" -WorkingDirectory $Dir
# 로그인하지 않아도 부팅 1분 뒤 시작 (네트워크가 잡힐 시간)
$Trigger = New-ScheduledTaskTrigger -AtStartup
$Trigger.Delay = "PT1M"
$Principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$Settings = New-ScheduledTaskSettingsSet `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -StartWhenAvailable -MultipleInstances IgnoreNew `
    -Priority 7
# ExecutionTimeLimit 0 : 기본값(3일 후 강제 종료) 해제
# Priority 7 : 보통보다 낮은 우선순위 → 다른 작업 방해 최소화

Register-ScheduledTask -TaskName $Name -Action $Action -Trigger $Trigger `
    -Principal $Principal -Settings $Settings -Force | Out-Null

# 휴대폰 페이지(8080) : 같은 공유기(로컬 서브넷)에서만 접속 허용. 인터넷에는 열지 않음.
$Port = 8080
$cfg = Join-Path $Dir "config.json"
if (Test-Path $cfg) {
    $c = Get-Content $cfg -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($null -ne $c.web_port) { $Port = [int]$c.web_port }
}
Remove-NetFirewallRule -DisplayName $Name -ErrorAction SilentlyContinue
if ($Port -gt 0) {
    New-NetFirewallRule -DisplayName $Name -Direction Inbound -Protocol TCP -LocalPort $Port `
        -RemoteAddress LocalSubnet -Action Allow -Profile Any | Out-Null
}

Start-ScheduledTask -TaskName $Name
Write-Host "등록 완료. 지금 바로 시작했고, 이후 부팅할 때마다 자동으로 실행됩니다."
Write-Host "상태 확인: logs\person_counter.log, 휴대폰: http://<이 PC의 IP>:$Port/"
