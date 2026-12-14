$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing
$null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null=[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapTransform,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapBounds,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$taskAwaitMethod=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {$_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'} | Select-Object -First 1
function Await-WinRT($Operation,[Type]$ResultType){
 $task=$taskAwaitMethod.MakeGenericMethod($ResultType).Invoke($null,@($Operation))
 $task.GetAwaiter().GetResult()
}
$taskEngine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if($null -eq $taskEngine){throw 'Windows OCR language is unavailable.'}
while($null -ne ($taskLine=[Console]::In.ReadLine())){
 $taskRequest=$null;$taskStream=$null;$taskBitmap=$null
 try{
  $taskRequest=$taskLine | ConvertFrom-Json
  $taskClock=[Diagnostics.Stopwatch]::StartNew()
  $taskFile=Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync([string]$taskRequest.path)) ([Windows.Storage.StorageFile])
  $taskStream=Await-WinRT ($taskFile.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $taskDecoder=Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($taskStream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $taskWidth=[int]$taskDecoder.PixelWidth;$taskHeight=[int]$taskDecoder.PixelHeight
  # Only the lower half contains the ad disclosure and Skip button. Keep all
  # returned coordinates in full-screen space for the existing bounds checks.
  $taskOffset=[int][Math]::Floor($taskHeight*.5)
  $taskBounds=[Windows.Graphics.Imaging.BitmapBounds]::new()
  $taskBounds.X=0;$taskBounds.Y=$taskOffset;$taskBounds.Width=$taskWidth;$taskBounds.Height=$taskHeight-$taskOffset
  $taskTransform=[Windows.Graphics.Imaging.BitmapTransform]::new();$taskTransform.Bounds=$taskBounds
  $taskBitmap=Await-WinRT ($taskDecoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,[Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore,$taskTransform,[Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation,[Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
  # Check for unavailable captures before OCR; do not mistake black video for
  # an ad that was successfully skipped. Sampling avoids a full pixel scan.
  $taskImage=[Drawing.Bitmap]::new([string]$taskRequest.path);$taskBlank=$true
  try{
   for($taskY=0;$taskY -lt $taskHeight;$taskY+=32){
    for($taskX=0;$taskX -lt $taskWidth;$taskX+=32){
     $taskPixel=$taskImage.GetPixel($taskX,$taskY)
     if($taskPixel.R -gt 12 -or $taskPixel.G -gt 12 -or $taskPixel.B -gt 12){$taskBlank=$false;break}
    }
    if(-not $taskBlank){break}
   }
  }finally{$taskImage.Dispose()}
  $taskLines=@()
  if(-not $taskBlank){
   $taskResult=Await-WinRT ($taskEngine.RecognizeAsync($taskBitmap)) ([Windows.Media.Ocr.OcrResult])
   $taskLines=@($taskResult.Lines | ForEach-Object {
    $taskWords=@($_.Words | ForEach-Object {@{text=($_.Text -replace '[\x00-\x1F]',' ');x=$_.BoundingRect.X;y=$_.BoundingRect.Y+$taskOffset;width=$_.BoundingRect.Width;height=$_.BoundingRect.Height}})
    @{text=($_.Text -replace '[\x00-\x1F]',' ');words=$taskWords}
   })
  }
  $taskScreen=@{width=$taskWidth;height=$taskHeight;lines=$taskLines;blank=$taskBlank;readerMs=$taskClock.ElapsedMilliseconds}
  $taskResponse=@{id=$taskRequest.id;screen=$taskScreen}
 }catch{$taskResponse=@{id=$taskRequest.id;error=$_.Exception.Message}}
 finally{if($taskBitmap){$taskBitmap.Dispose()};if($taskStream){$taskStream.Dispose()}}
 $taskJson=$taskResponse | ConvertTo-Json -Depth 8 -Compress
 [Console]::Out.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($taskJson)))
 [Console]::Out.Flush()
}
