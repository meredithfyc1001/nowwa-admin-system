' Nowwa WMS - watchdog: keeps the service running.
' Every N seconds it invokes start-hidden.vbs (which skips if already up).
' Interval can be overridden by data\watchdog.interval (seconds, default 300).
' ASCII only (wscript reads this file as ANSI).
Option Explicit

Dim fso, ws, dir, launcher, intervalFile, interval, f, raw

Set fso = CreateObject("Scripting.FileSystemObject")
Set ws = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
launcher = dir & "\start-hidden.vbs"
intervalFile = dir & "\data\watchdog.interval"
interval = 300

If fso.FileExists(intervalFile) Then
  On Error Resume Next
  Set f = fso.OpenTextFile(intervalFile, 1)
  raw = Trim(f.ReadAll)
  f.Close
  If IsNumeric(raw) Then
    If CLng(raw) >= 5 Then interval = CLng(raw)
  End If
  Err.Clear
  On Error GoTo 0
End If

If Not fso.FileExists(launcher) Then WScript.Quit 1

' avoid duplicate watchdogs (count wscript processes running this script)
Dim svc, procs, pr, n
n = 0
On Error Resume Next
Set svc = GetObject("winmgmts:\\.\root\cimv2")
Set procs = svc.ExecQuery("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name='wscript.exe'")
For Each pr In procs
  If InStr(1, pr.CommandLine, "watchdog.vbs", 1) > 0 Then n = n + 1
Next
Err.Clear
On Error GoTo 0
If n > 1 Then WScript.Quit 0

' first check is offset by 30s so it will not race with the logon launcher
WScript.Sleep 30000

Do
  On Error Resume Next
  ws.Run "wscript.exe """ & launcher & """", 0, True
  Err.Clear
  On Error GoTo 0
  WScript.Sleep interval * 1000
Loop
