# The default run uses synthetic focus samples only. -Live sends real keys.
[CmdletBinding()]
param([switch]$Live)
$ErrorActionPreference = 'Stop'

function Assert-InvoiceFocus($state, $sample, $selected) {
    if ($sample.foreground -ne $state.window -or $sample.owner -ne $state.pid -or
        !$sample.child -or !$sample.visible -or !$sample.safe -or $sample.input -or
        !$sample.focus -or !$state.cell -or $selected -cne $state.cell) {
        throw 'Window, cell or input changed'
    }
    if ($sample.kind -ceq 'EXCEL7' -and $sample.focus -eq $state.grid -and
        (!$state.editor -or $state.phase -eq 'commit')) { return }
    if ($sample.kind -ceq 'EXCEL<' -and $state.phase -in 'editing','commit' -and
        (!$state.editor -or $state.editor -eq $sample.focus)) {
        $state.editor = $sample.focus
        return
    }
    throw 'Unexpected Excel focus'
}

function Assert-InvoiceStop($state, $sample, $patch, $selected = 'B14') {
    $changed = $sample.Clone()
    foreach ($key in $patch.Keys) { $changed[$key] = $patch[$key] }
    try { Assert-InvoiceFocus $state $changed $selected }
    catch {
        if ($_.Exception.Message -in 'Window, cell or input changed','Unexpected Excel focus') { return }
        throw
    }
    throw "Accepted unsafe focus for $selected $($patch.Keys)"
}

$state = @{ window = 14; pid = 7; grid = 21; cell = 'B14'; phase = 'grid'; editor = 0 }
$sample = @{
    foreground = 14; owner = 7; focus = 21; kind = 'EXCEL7'; child = $true
    visible = $true; safe = $true; input = $false
}
Assert-InvoiceFocus $state $sample 'B14'
Assert-InvoiceStop $state $sample @{ kind = 'EXCEL<'; focus = 22 }
$state.phase = 'editing'
Assert-InvoiceFocus $state $sample 'B14'
$sample.focus = 22
$sample.kind = 'EXCEL<'
Assert-InvoiceFocus $state $sample 'B14'
Assert-InvoiceStop $state $sample @{} 'B15'
foreach ($patch in @(
    @{ kind = 'Edit' }, @{ owner = 8 }, @{ child = $false }, @{ visible = $false },
    @{ input = $true }, @{ foreground = 15 }, @{ safe = $false }, @{ focus = 23 },
    @{ kind = 'EXCEL7'; focus = 21 }
)) { Assert-InvoiceStop $state $sample $patch }
$state.phase = 'commit'
Assert-InvoiceFocus $state $sample 'B14'
$sample.kind = 'EXCEL7'
$sample.focus = 21
Assert-InvoiceFocus $state $sample 'B14'
'PASS grid, editor, commit and 11 unsafe transitions'
if (!$Live) { return }

if ($env:OS -ne 'Windows_NT') { throw 'Live mode requires Windows and desktop Excel' }
Add-Type -Path (Join-Path $PSScriptRoot 'windows-excel-focus.cs')
$data = [ordered]@{
    B14 = 'Workflow design'; C14 = 2; D14 = 120
    B15 = 'Windows integration'; C15 = 3; D15 = 150
    B16 = 'Invoice review'; C16 = 1; D16 = 110
}

function Assert-InvoiceBook {
    if ($app.Hwnd -ne $window.ToInt64() -or [ExcelFocus]::Owner($window) -ne $excelId -or
        $app.Workbooks.Count -ne 1 -or $app.ActiveWorkbook -ne $book -or $book.Path -or
        $book.Windows.Count -ne 1 -or $book.Sheets.Count -ne 1 -or
        $app.ActiveSheet -ne $sheet -or !$app.Ready) { throw 'Lost the test workbook' }
}

function Read-InvoiceFocus {
    # Excel can reject COM calls during an edit. Keep the selection that started it.
    $sample = [ExcelFocus]::Read($window, $excelId, $grid, $state.tick)
    Assert-InvoiceFocus $state $sample $selected
    $state.tick = $sample.tick
    return $sample
}

function Assert-InvoiceReply($expected) {
    $reply = $worker.StandardOutput.ReadLineAsync()
    if (!$reply.Wait(5000) -or $reply.Result -cne $expected) { throw 'Input worker failed' }
}

function Send-InvoiceKey($phase) {
    $null = Read-InvoiceFocus
    $worker.StandardInput.WriteLine('next')
    Assert-InvoiceReply 'ok'
    $state.phase = $phase
    $state.tick = -1
    $null = Read-InvoiceFocus
}

function Assert-InvoiceValue($address) {
    $cell = $sheet.Range($address)
    $value = $cell.Value2
    if ($cell.HasFormula -or $value -cne $data[$address] -or
        ($data[$address] -is [int] -and $value -isnot [double])) {
        throw "Incorrect entry in $address"
    }
}

$worker = New-Object System.Diagnostics.Process
$worker.StartInfo.FileName = (Get-Command node.exe).Source
$worker.StartInfo.Arguments = '"' + (Join-Path $PSScriptRoot 'windows-excel-keys.ts') + '" -Live'
$worker.StartInfo.UseShellExecute = $false
$worker.StartInfo.CreateNoWindow = $true
$worker.StartInfo.RedirectStandardInput = $true
$worker.StartInfo.RedirectStandardOutput = $true
$sawEditor = $false
$owned = $false
$book = $null
$state = $null
$started = $false
try {
    $started = $worker.Start()
    if (!$started) { throw 'Could not start the input worker' }
    $worker.StandardInput.AutoFlush = $true
    Assert-InvoiceReply 'ready'
    $existing = foreach ($process in [Diagnostics.Process]::GetProcessesByName('EXCEL')) {
        $process.Id
        $process.Dispose()
    }
    $app = New-Object -ComObject Excel.Application
    $excelId = [ExcelFocus]::Owner([IntPtr]$app.Hwnd)
    if (!$excelId -or $excelId -in $existing -or $app.Workbooks.Count -ne 0) {
        throw 'Expected an empty, new Excel instance'
    }
    $owned = $true
    $book = $app.Workbooks.Add(-4167) # xlWBATWorksheet
    $sheet = $book.Worksheets.Item(1)
    $window = [IntPtr]$app.Hwnd
    Assert-InvoiceBook
    $sheet.Name = 'Invoice'
    $sheet.Range('B13').Value2 = 'Service'
    $sheet.Range('C13').Value2 = 'Hours'
    $sheet.Range('D13').Value2 = 'Rate'
    $sheet.Range('E13').Value2 = 'Amount'
    foreach ($row in 14..16) { $sheet.Range("E$row").Formula = "=C$row*D$row" }
    $sheet.Range('D17').Value2 = 'Total'
    $sheet.Range('E17').Formula = '=SUM(E14:E16)'
    $app.Visible = $true
    $null = $book.Activate()
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ([ExcelFocus]::GetForegroundWindow() -ne $window) {
        if ($timer.ElapsedMilliseconds -gt 10000) { throw 'Excel did not receive focus' }
        Start-Sleep -Milliseconds 50
    }
    $opening = [ExcelFocus]::Read($window, $excelId, [IntPtr]::Zero, -1)
    $grid = [IntPtr]$opening.focus
    $state = @{
        window = $window.ToInt64(); pid = $excelId; grid = $opening.focus
        tick = $opening.tick; phase = 'grid'; editor = 0; cell = 'B14'
    }
    foreach ($address in $data.Keys) {
        Assert-InvoiceBook
        $target = $sheet.Range($address)
        if ($null -ne $target.Value2 -or [ExcelFocus]::GetForegroundWindow() -ne $window) {
            throw 'Unsafe selection'
        }
        $null = $target.Select()
        $selected = $app.Selection.Address($false, $false)
        if ($app.Selection.Count -ne 1 -or $app.ActiveCell.Address($false, $false) -cne $address) {
            throw 'Wrong active cell'
        }
        Assert-InvoiceBook
        $state.cell = $address
        $state.phase = 'grid'
        $state.editor = 0
        foreach ($character in ([string]$data[$address]).ToCharArray()) { Send-InvoiceKey 'editing' }
        if ($state.editor) { $sawEditor = $true }
        Send-InvoiceKey 'commit'
        $timer.Restart()
        do {
            if ($timer.ElapsedMilliseconds -gt 2000) { throw "Commit timed out in $address" }
            $sample = Read-InvoiceFocus
            if ($sample.focus -eq $state.grid -and $app.Ready -and $null -ne $target.Value2) { break }
            Start-Sleep -Milliseconds 10
        } while ($true)
        Assert-InvoiceBook
        Assert-InvoiceValue $address
    }
    if (!$sawEditor) { throw 'Excel never moved focus to the cell editor' }
    $sheet.Calculate()
    foreach ($address in $data.Keys) { Assert-InvoiceValue $address }
    $totals = @{ E14 = 240; E15 = 450; E16 = 110; E17 = 800 }
    foreach ($address in $totals.Keys) {
        $cell = $sheet.Range($address)
        if (!$cell.HasFormula -or $cell.Value2 -isnot [double] -or $cell.Value2 -ne $totals[$address]) {
            throw "Incorrect formula result in $address"
        }
    }
    Assert-InvoiceBook
    $null = Read-InvoiceFocus
    'PASS nine Excel entries, three amounts and total 800'
} finally {
    try {
        try {
            if ($started) {
                try {
                    $worker.StandardInput.Close()
                } finally {
                    if (!$worker.WaitForExit(1000)) {
                        $worker.Kill()
                        $worker.WaitForExit()
                    }
                }
            }
        } finally {
            $worker.Dispose()
        }
    } finally {
        if ($owned) {
            try {
                if ($book) {
                    Assert-InvoiceBook
                    if ($app.Visible -and (!$state -or (Read-InvoiceFocus).focus -ne $state.grid)) {
                        throw 'Cannot confirm safe cleanup'
                    }
                    $book.Close($false)
                }
                if ($app.Workbooks.Count -ne 0 -or [ExcelFocus]::Owner([IntPtr]$app.Hwnd) -ne $excelId) {
                    throw 'Cannot confirm Excel ownership'
                }
                $app.Quit()
            } catch {
                Write-Warning 'Excel was left open because cleanup could affect user data.'
            }
        }
    }
}
