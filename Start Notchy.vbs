' Starts Notchy with no black console window.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
folder = fso.GetParentFolderName(WScript.ScriptFullName)
exe = folder & "\node_modules\electron\dist\electron.exe"
If Not fso.FileExists(exe) Then
  MsgBox "Notchy is not installed yet." & vbCrLf & "Open a terminal in this folder and run:  npm install", 48, "Notchy"
  WScript.Quit
End If
sh.CurrentDirectory = folder
sh.Run """" & exe & """ """ & folder & """", 0, False
