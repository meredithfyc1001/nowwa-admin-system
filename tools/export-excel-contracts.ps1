# ============================================================
# 从桌面「合同台账登记表.xlsx」导出原始台账数据
# 用法：右键「使用 PowerShell 运行」，或在 PowerShell 中执行：
#   powershell -ExecutionPolicy Bypass -File tools\export-excel-contracts.ps1
# 输出：tools\contracts-raw.json（供 tools\import-contracts.js 导入）
# ============================================================
$ErrorActionPreference = 'Stop'

$excelPath = Join-Path $env:USERPROFILE 'Desktop\合同台账登记表.xlsx'
$outFile   = Join-Path $PSScriptRoot 'contracts-raw.json'

if (-not (Test-Path $excelPath)) {
  Write-Host "未找到桌面文件：$excelPath" -ForegroundColor Red
  exit 1
}

$xl = New-Object -ComObject Excel.Application
try {
  $xl.Visible = $false
  $xl.DisplayAlerts = $false
  $wb = $xl.Workbooks.Open($excelPath, 0, $true)   # 只读打开
  $ws = $wb.Worksheets.Item('合同台帐')
  $ur = $ws.UsedRange
  $rows = $ur.Rows.Count
  $cols = $ur.Columns.Count
  $data = $ur.Value2

  $headers = @('seqNo','code','signDate','name','type','partyA','partyB','content','startDate','endDate','amount','copies','contact','phone','status','note')
  $arr = @()
  for ($r = 4; $r -le $rows; $r++) {          # 第 3 行是表头，数据从第 4 行开始
    $o = [ordered]@{}
    foreach ($h in $headers) { $o[$h] = '' }
    for ($c = 1; $c -le $cols; $c++) {
      $v = $data.GetValue($r, $c)
      if ($null -eq $v) { $v = '' }
      $o[$headers[$c - 1]] = [string]$v
    }
    $arr += [pscustomobject]$o
  }
  $json = $arr | ConvertTo-Json -Depth 3 -Compress
  [System.IO.File]::WriteAllText($outFile, $json, (New-Object System.Text.UTF8Encoding($false)))
  $wb.Close($false)
  Write-Host "已导出 $($arr.Count) 条合同到 $outFile" -ForegroundColor Green
} finally {
  $xl.Quit()
  [System.Runtime.Interopservices.Marshal]::ReleaseComObject($xl) | Out-Null
}
