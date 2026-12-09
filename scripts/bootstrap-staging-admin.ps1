# ==============================================================================
# 10Q Challenge - Secure Staging Initial Administrator Account Bootstrap
# Target: https://10qchallenge.com/api/auth/bootstrap-admin
# ==============================================================================

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13
$ErrorActionPreference = "Stop"

Write-Host "======================================================" -ForegroundColor Cyan
Write-Host "   10Q Challenge - Initial Administrator Bootstrap    " -ForegroundColor Cyan
Write-Host "   Target: https://10qchallenge.com                   " -ForegroundColor Cyan
Write-Host "======================================================" -ForegroundColor Cyan
Write-Host ""

# 1. Prompt for SETUP_ADMIN_SECRET without echoing
Write-Host "[1/3] Please enter the SETUP_ADMIN_SECRET configured in Hostinger:" -ForegroundColor Yellow
$secureSecret = Read-Host "SETUP_ADMIN_SECRET" -AsSecureString

if ($null -eq $secureSecret -or $secureSecret.Length -lt 16) {
    Write-Host "`n[ERROR] SETUP_ADMIN_SECRET must be at least 16 characters long." -ForegroundColor Red
    exit 1
}

# 2. Prompt for new Admin Password without echoing
Write-Host "`n[2/3] Please enter the new password for admin@10qchallenge.com:" -ForegroundColor Yellow
$securePassword = Read-Host "Admin Password" -AsSecureString
$securePasswordConfirm = Read-Host "Confirm Admin Password" -AsSecureString

# Convert SecureStrings to plain text in memory for transmission
$bstrSecret = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureSecret)
$plainSecret = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstrSecret)
[System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrSecret)

$bstrPassword = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
$plainPassword = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstrPassword)
[System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrPassword)

$bstrConfirm = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePasswordConfirm)
$plainConfirm = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstrConfirm)
[System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstrConfirm)

# Validate password match and strength
if ($plainPassword -ne $plainConfirm) {
    Write-Host "`n[ERROR] Passwords do not match. Aborting." -ForegroundColor Red
    $plainSecret = $null
    $plainPassword = $null
    $plainConfirm = $null
    exit 1
}

if ($plainPassword.Length -lt 8 -or $plainPassword.Length -gt 128 -or $plainPassword -notmatch '[A-Za-z]' -or $plainPassword -notmatch '[0-9]') {
    Write-Host "`n[ERROR] Password must be 8-128 characters and contain at least one letter and one number." -ForegroundColor Red
    $plainSecret = $null
    $plainPassword = $null
    $plainConfirm = $null
    exit 1
}

$adminEmail = "admin@10qchallenge.com"
$adminFullName = "10Q Challenge Administrator"

Write-Host "`n[3/3] Sending bootstrap request to https://10qchallenge.com/api/auth/bootstrap-admin..." -ForegroundColor Yellow

$payload = @{
    fullName = $adminFullName
    email    = $adminEmail
    password = $plainPassword
} | ConvertTo-Json -Compress

$headers = @{
    "Content-Type"   = "application/json"
    "x-setup-secret" = $plainSecret
}

$bootstrapSuccess = $false

try {
    $bootstrapResponse = Invoke-RestMethod -Uri "https://10qchallenge.com/api/auth/bootstrap-admin" `
        -Method Post `
        -Headers $headers `
        -Body $payload

    if ($bootstrapResponse.success -eq $true) {
        Write-Host "`n[SUCCESS] Administrator account successfully created!" -ForegroundColor Green
        Write-Host "  Email: $($bootstrapResponse.admin.email)" -ForegroundColor Green
        Write-Host "  Role:  $($bootstrapResponse.admin.role)" -ForegroundColor Green
        Write-Host "  Status: Bootstrap is now permanently closed on the server." -ForegroundColor Green
        $bootstrapSuccess = $true
    } else {
        Write-Host "`n[FAILED] Bootstrap returned error: $($bootstrapResponse.error)" -ForegroundColor Red
    }
} catch {
    $statusCode = $_.Exception.Response.StatusCode.value__
    $errorBody = ""
    try {
        $stream = $_.Exception.Response.GetResponseStream()
        $reader = New-Object System.IO.StreamReader($stream)
        $errorBody = $reader.ReadToEnd()
    } catch {}

    Write-Host "`n[FAILED] HTTP $statusCode error during bootstrap." -ForegroundColor Red
    if ($errorBody) {
        try {
            $jsonErr = $errorBody | ConvertFrom-Json
            Write-Host "  Reason: $($jsonErr.error)" -ForegroundColor Red
        } catch {
            Write-Host "  Response: $errorBody" -ForegroundColor Red
        }
    } else {
        Write-Host "  Exception: $($_.Exception.Message)" -ForegroundColor Red
    }
}

# If bootstrap succeeded, verify login and /api/admin/overview access
if ($bootstrapSuccess) {
    Write-Host "`n--- Verifying Administrator Login & Overview Access ---" -ForegroundColor Cyan
    $loginPayload = @{
        email    = $adminEmail
        password = $plainPassword
    } | ConvertTo-Json -Compress

    try {
        $loginRes = Invoke-WebRequest -Uri "https://10qchallenge.com/api/auth/login" `
            -Method Post `
            -ContentType "application/json" `
            -Body $loginPayload `
            -SessionVariable adminSession

        $loginJson = $loginRes.Content | ConvertFrom-Json
        if ($loginJson.success -eq $true -and $loginJson.user.role -eq "ADMIN") {
            Write-Host "[SUCCESS] Admin login verified! User Role: $($loginJson.user.role)" -ForegroundColor Green

            # Extract auth session cookie from headers or session
            $rawSetCookie = $loginRes.Headers["Set-Cookie"]
            $authCookie = ""
            if ($rawSetCookie -match "10q_auth_session=([^;]+)") {
                $authCookie = $matches[1]
            }

            # Probe /api/admin/overview as Administrator
            $overviewHeaders = @{}
            if ($authCookie) {
                $overviewHeaders["Cookie"] = "10q_auth_session=$authCookie"
            }

            $overviewRes = Invoke-RestMethod -Uri "https://10qchallenge.com/api/admin/overview" `
                -Method Get `
                -Headers $overviewHeaders `
                -WebSession $adminSession

            if ($overviewRes.success -ne $false) {
                Write-Host "[SUCCESS] /api/admin/overview accessible (HTTP 200)! Admin authorization verified." -ForegroundColor Green
                Write-Host "`nYou can now log in at: https://10qchallenge.com/login" -ForegroundColor Green
                Write-Host "Admin Panel Dashboard:  https://10qchallenge.com/admin" -ForegroundColor Green
            } else {
                Write-Host "[WARNING] /api/admin/overview returned unexpected structure." -ForegroundColor Yellow
            }

            # Verify Student Authorization Restriction
            Write-Host "`n--- Verifying Student Role Authorization Restriction ---" -ForegroundColor Cyan
            try {
                # Probe without admin credentials or with a student context
                $studentOverviewRes = Invoke-WebRequest -Uri "https://10qchallenge.com/api/admin/overview" `
                    -Method Get `
                    -Headers @{ "Accept" = "application/json" }
                Write-Host "[WARNING] Unauthenticated overview request did not return 401/403: $($studentOverviewRes.StatusCode)" -ForegroundColor Yellow
            } catch {
                $unauthCode = $_.Exception.Response.StatusCode.value__
                if ($unauthCode -eq 401 -or $unauthCode -eq 403) {
                    Write-Host "[SUCCESS] Unauthenticated/Student request to /api/admin/overview rejected with HTTP $unauthCode (Access Denied as expected)." -ForegroundColor Green
                } else {
                    Write-Host "[NOTE] Status code returned: $unauthCode" -ForegroundColor Gray
                }
            }

        } else {
            Write-Host "[FAILED] Login test failed: $($loginJson.error)" -ForegroundColor Red
        }
    } catch {
        Write-Host "[FAILED] Error during admin login verification: $($_.Exception.Message)" -ForegroundColor Red
    }
}

# Clear all plain-text sensitive variables from memory
$plainSecret = $null
$plainPassword = $null
$plainConfirm = $null
$payload = $null
$loginPayload = $null
[GC]::Collect()
