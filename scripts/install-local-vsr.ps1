# Optional research model for the Windows development launcher.
# Derived from Auto-AVSR LRS3, noncommercial research only.
# https://huggingface.co/eschmechel/auto-avsr-lrs3-vsr-int8-onnx
Set-Location (Join-Path $PSScriptRoot '..')
$ErrorActionPreference='Stop'
$folder='build\local-vsr'
New-Item -ItemType Directory -Force -Path $folder | Out-Null
$files=@{'tokens.json'='97f0f20cfebadaf51f7cdb9e7a26835fa0fbd6a956701434e899a4f9934d979c';'lipread_ctc.int8.onnx'='da02d72ee472eb3d7d50f7dd309bfe81973acb4cac8bb770dd86aa97872f195b'}
foreach($file in @('tokens.json','lipread_ctc.int8.onnx')){
  $path=Join-Path $folder $file
  if ((Test-Path -LiteralPath $path) -and ((Get-FileHash -Algorithm SHA256 $path).Hash -eq $files[$file])) {continue}
  curl.exe --silent --show-error --fail --location --max-time 220 --output $path "https://huggingface.co/eschmechel/auto-avsr-lrs3-vsr-int8-onnx/resolve/main/$file"
  if ($LASTEXITCODE -ne 0) {throw "Download failed $file"}
  if ((Get-FileHash -Algorithm SHA256 $path).Hash -ne $files[$file]) {throw "Checksum mismatch"}
  Write-Output "Verified $file"
}
