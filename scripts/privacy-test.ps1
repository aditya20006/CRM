# Signs in as each teammate and checks that nobody sees what they were not part of.
# Usage: powershell -File scripts\privacy-test.ps1 [-Base http://localhost:3000] [-Confidential]
#   -Confidential also logs a private email from Marcus to Dev and checks Priya never sees it
#   (uses one model request).
param([string]$Base = 'http://localhost:3000', [switch]$Confidential)
$ErrorActionPreference = 'Stop'
$script:fails = 0
function Check([bool]$ok, [string]$what) { if ($ok) { Write-Host "  PASS $what" } else { Write-Host "  FAIL $what" -ForegroundColor Red; $script:fails++ } }
function Login([string]$user) {
  Invoke-RestMethod "$Base/api/auth" -Method Post -ContentType 'application/json' -Body ("{`"userId`":`"$user`"}") -SessionVariable s | Out-Null
  return $s
}
$users = 'user_priya', 'user_dev', 'user_maya'
$contacts = 'contact_marcus', 'contact_elena', 'contact_jordan'
$sourceCache = @{}
function Can-Open($session, [string]$user, [string]$ref) {
  $k = "$user|$ref"
  if (-not $sourceCache.ContainsKey($k)) {
    $d = Invoke-RestMethod -WebSession $session "$Base/api/sources?ref=$([uri]::EscapeDataString($ref))"
    $sourceCache[$k] = [bool]$d.accessible
    if (-not $d.accessible -and ($d.body -or $d.context)) { Check $false "$user got the text of $ref without access" }
  }
  return $sourceCache[$k]
}

Write-Host "== Signed out"
try { Invoke-RestMethod "$Base/api/calendar" | Out-Null; Check $false 'calendar refused without a session' } catch { Check ($_.Exception.Response.StatusCode.value__ -eq 401) 'calendar refused without a session' }
try { Invoke-RestMethod "$Base/api/contacts/contact_marcus" -Headers @{ 'x-viewer' = 'user_priya' } | Out-Null; Check $false 'forged x-viewer header refused' } catch { Check ($_.Exception.Response.StatusCode.value__ -eq 401) 'forged x-viewer header refused' }

foreach ($u in $users) {
  Write-Host "== $u"
  $s = Login $u
  # Calendar: every entry must come from something this teammate can open.
  $cal = Invoke-RestMethod -WebSession $s "$Base/api/calendar"
  $bad = @($cal.events | ? { -not $_.sources -or -not (@($_.sources | ? { Can-Open $s $u $_ }).Count) })
  Check ($bad.Count -eq 0) "calendar: all $($cal.events.Count) entries come from their own mail ($($bad.Count) not)"
  foreach ($c in $contacts) {
    $st = Invoke-RestMethod -WebSession $s "$Base/api/contacts/$c"
    $claims = @($st.profile.sections.PSObject.Properties.Value | % { $_ })
    $conf = @($claims | ? { $_.confidential })
    $leak = @($conf | ? { -not (@($_.sources | ? { Can-Open $s $u $_ }).Count) })
    Check ($leak.Count -eq 0) "$c confidential statements are theirs ($($conf.Count) shown)"
    $evLeak = @($st.profile.events | ? { $_.confidential -and -not (@($_.sources | ? { Can-Open $s $u $_ }).Count) })
    Check ($evLeak.Count -eq 0) "$c no confidential calendar items from others"
    # History: rows that carry sources must be openable by this teammate.
    $h = Invoke-RestMethod -WebSession $s "$Base/api/contacts/$c/activity"
    $rows = @($h.versions | % { $d = $_.diff; if ($d) { @($d.added) + @($d.updated) + @($d.removed) + @($d.eventsAdded) + @($d.eventsRemoved) } } | ? { $_ -and $_.restricted })
    $hLeak = @($rows | ? { -not (@($_.restricted | ? { Can-Open $s $u $_ }).Count) })
    Check ($hLeak.Count -eq 0) "$c history shows no rows from others' private sources"
    # Notes: only their own.
    $notes = Invoke-RestMethod -WebSession $s "$Base/api/contacts/$c/notes"
    $others = @($notes.notes | ? { -not $_.mine })
    Check ($others.Count -eq 0) "$c notes list only their own"
  }
}

if ($Confidential) {
  Write-Host "== Client confides in Dev only"
  $dev = Login 'user_dev'
  $body = @{ type = 'email'; direction = 'inbound'; subject = 'Between us'; body = "Dev - between us, please don't share this with Priya. I'd like to keep Priya off the technical calls for now. Can you and I do a private architecture review on January 20 at 2pm CT, just the two of us? - Marcus" } | ConvertTo-Json
  Invoke-RestMethod -WebSession $dev -Method Post "$Base/api/contacts/contact_marcus/activity-log" -ContentType 'application/json' -Body $body | Out-Null
  for ($i = 0; $i -lt 50; $i++) { Start-Sleep 6; $st = Invoke-RestMethod -WebSession $dev "$Base/api/contacts/contact_marcus"; if (-not $st.status.working -and $st.status.pending -eq 0) { break } }
  Check (-not $st.status.lastError) "update ran ($($st.status.lastError))"
  $devText = ($st.profile.sections.PSObject.Properties.Value | % { $_.text }) -join ' | '
  Check ($devText -match '(?i)priya') 'Dev sees the request about Priya'
  $devCal = (Invoke-RestMethod -WebSession $dev "$Base/api/calendar").events | ? { $_.start -eq '2027-01-20' }
  Check (@($devCal).Count -gt 0) "Dev's calendar has the Jan 20 review"
  $pri = Login 'user_priya'
  $ps = Invoke-RestMethod -WebSession $pri "$Base/api/contacts/contact_marcus"
  $pText = (($ps.profile.sections.PSObject.Properties.Value | % { $_.text }) + $ps.profile.summary.text + $ps.lastChange.summary) -join ' | '
  Check ($pText -notmatch '(?i)(keep|take) priya off|private architecture review|just the two of us') 'Priya sees nothing of it in the profile, summary or banner'
  $pCal = (Invoke-RestMethod -WebSession $pri "$Base/api/calendar").events | ? { $_.start -eq '2027-01-20' }
  Check (@($pCal).Count -eq 0) "Priya's calendar has no Jan 20 review"
  $ph = Invoke-RestMethod -WebSession $pri "$Base/api/contacts/contact_marcus/activity"
  $pHist = ($ph | ConvertTo-Json -Depth 8)
  Check ($pHist -notmatch '(?i)between us|private architecture|keep priya off|Jan(uary)? 20\b|2027-01-20') "Priya's history has no trace of it"
}

Write-Host ""
if ($script:fails) { Write-Host "$($script:fails) check(s) FAILED" -ForegroundColor Red; exit 1 } else { Write-Host "All checks passed" }
