param([string]$Root='D:\MyTurnRuntime')
$ErrorActionPreference='Stop'
function Receive-Asset([string]$Url,[string]$File,[string]$Hash=''){
  if ((Test-Path -LiteralPath $File) -and (!$Hash -or (Get-FileHash -LiteralPath $File).Hash -eq $Hash)){return}
  New-Item -Force -ItemType Directory -Path (Split-Path $File) | Out-Null
  curl.exe -fLsS --retry 3 --connect-timeout 20 $Url -o "$File.partial"
  if ($LASTEXITCODE -ne 0){throw "Download failed for $File"}
  if ($Hash -and (Get-FileHash -LiteralPath "$File.partial").Hash -ne $Hash){throw "Hash mismatch for $File"}
  Move-Item -LiteralPath "$File.partial" -Destination $File -Force
}
foreach($pkg in @('KlingAIResearch/LivePortrait/9b294b3d0536135442ea73cb01e6cb3ca7029dd3','myshell-ai/OpenVoice/74a1d147b17a8c3092dd5430504bd83ef6c7eb23')){
  $org,$name,$ref=$pkg.Split('/')
  Receive-Asset "https://codeload.github.com/$org/$name/zip/$ref" "$Root\$name-$ref.zip"
  Expand-Archive -LiteralPath "$Root\$name-$ref.zip" -DestinationPath $Root -Force
}
foreach($repo in @('KwaiVGI/LivePortrait','myshell-ai/OpenVoiceV2')){
  $meta=Invoke-RestMethod "https://huggingface.co/api/models/$($repo)?blobs=true"
  foreach($f in $meta.siblings){
    $path=$f.rfilename
    if ($path -match '^(liveportrait/base_models/(appearance_feature_extractor|motion_extractor|warping_module|spade_generator)\.pth|liveportrait/retargeting_models/stitching_retargeting_module\.pth|converter/(config\.json|checkpoint\.pth))$'){
      Write-Output "Fetching $path $($f.size)"
      Receive-Asset "https://huggingface.co/$repo/resolve/$($meta.sha)/$path" "$Root\$path" $f.lfs.sha256
    }
  }
}
