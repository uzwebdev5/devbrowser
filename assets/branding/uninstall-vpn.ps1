$ErrorActionPreference = 'SilentlyContinue'
Get-VpnConnection | Where-Object { $_.Name -cmatch '^DevBrowser - [a-z0-9]{8,32}$' } | ForEach-Object { & "$env:SystemRoot\System32\rasdial.exe" $_.Name /disconnect | Out-Null; Remove-VpnConnection -Name $_.Name -Force }
