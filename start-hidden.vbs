' Nowwa WMS - hidden launcher (hardened).
' - Skips if service already responds on 8090
' - Finds node.exe automatically (no hard-coded path dependency)
' - Captures server output to data\server.log
' - Writes launch result to data\start.log
' ASCII only (wscript reads this file as ANSI).
Option Explicit

Dim ws, fso, dir, startLog, serverLog, runner, nodePath, cmd, i, ok

Set fso = CreateObject("Scripting.FileSystemObject")
Set ws = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
startLog = dir & "\data\start.log"
serverLog = dir & "\data\server.log"

Sub Say(msg)
  On Error Resume Next
  Dim f
  If Not fso.FolderExists(dir & "\data") Then fso.CreateFolder(dir & "\data")
  Set f = fso.OpenTextFile(startLog, 8, True)
  f.WriteLine Now & "  " & msg
  f.Close
  On Error GoTo 0
End Sub

Function ServiceUp()
  Dim p
  ServiceUp = False
  On Error Resume Next
  Set p = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  If Err.Number <> 0 Then
    Err.Clear
    Set p = CreateObject("MSXML2.ServerXMLHTTP")
  End If
  If Err.Number <> 0 Then
    Err.Clear
    Set p = CreateObject("MSXML2.XMLHTTP")
  End If
  If Err.Number = 0 Then
    p.setTimeouts 1500, 1500, 2000, 2000
    p.open "GET", "http://127.0.0.1:8090/", False
    p.send
    If Err.Number = 0 Then
      If p.status = 200 Then ServiceUp = True
    End If
  End If
  Err.Clear
  On Error GoTo 0
End Function

Say "launcher start"

If ServiceUp() Then
  Say "service already running on 8090 - skip"
  WScript.Quit 0
End If

' locate node.exe
nodePath = ""
Dim cand
cand = Array( _
  "C:\Program Files\nodejs\node.exe", _
  "C:\Program Files (x86)\nodejs\node.exe", _
  ws.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\nodejs\node.exe", _
  ws.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe" )
For i = 0 To UBound(cand)
  If fso.FileExists(cand(i)) Then
    nodePath = cand(i)
    Exit For
  End If
Next

If nodePath = "" Then
  Say "ERROR: node.exe not found in standard locations"
  WScript.Quit 1
End If
Say "node: " & nodePath

' build a tiny ASCII runner (avoids quoting issues, captures output)
If Not fso.FolderExists(dir & "\data") Then fso.CreateFolder(dir & "\data")
runner = dir & "\data\_runner.bat"
Dim rf
Set rf = fso.CreateTextFile(runner, True)
rf.WriteLine "@echo off"
rf.WriteLine "cd /d ""%~dp0.."""
rf.WriteLine """" & nodePath & """ server.js >> ""data\server.log"" 2>&1"
rf.Close

ws.CurrentDirectory = dir
On Error Resume Next
ws.Run """" & runner & """", 0, False
ok = (Err.Number = 0)
If Not ok Then Say "ERROR: ws.Run failed - " & Err.Description
Err.Clear
On Error GoTo 0
If Not ok Then WScript.Quit 1

' verify it actually came up (max ~20s)
Dim t, up
up = False
For t = 1 To 10
  WScript.Sleep 2000
  If ServiceUp() Then
    up = True
    Exit For
  End If
Next

If up Then
  Say "service started OK (verified on 8090)"
  WScript.Quit 0
Else
  Say "ERROR: server did not respond within 20s - see data\server.log"
  WScript.Quit 2
End If
