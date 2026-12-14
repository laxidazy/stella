param([Parameter(Mandatory=$true)][string]$ImagePath)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null=[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
function Await-WinRT($Operation,[Type]$ResultType){
 $method=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {$_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'} | Select-Object -First 1
 $task=$method.MakeGenericMethod($ResultType).Invoke($null,@($Operation))
 $task.GetAwaiter().GetResult()
}
$file=Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImagePath)) ([Windows.Storage.StorageFile])
$stream=Await-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
try{
 $decoder=Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
 $bitmap=Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
 try{
  $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if($null -eq $engine){throw 'Windows OCR language is unavailable.'}
  $result=Await-WinRT ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  # Dense thumbnail pages can make full-frame OCR omit the sparse header/sidebar.
  # Read the top strip separately; coordinates stay in the original screen space.
  $headerLines=@()
  $headerPath=$ImagePath+'.header.png'
  $headerStream=$null
  $headerBitmap=$null
  try{
   Add-Type -AssemblyName System.Drawing
   $sourceImage=[Drawing.Bitmap]::new($ImagePath)
   try{
    $headerImage=$sourceImage.Clone([Drawing.Rectangle]::new(0,0,$sourceImage.Width,[int]($sourceImage.Height*.35)),$sourceImage.PixelFormat)
    try{$headerImage.Save($headerPath,[Drawing.Imaging.ImageFormat]::Png)}finally{$headerImage.Dispose()}
   }finally{$sourceImage.Dispose()}
   $headerFile=Await-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($headerPath)) ([Windows.Storage.StorageFile])
   $headerStream=Await-WinRT ($headerFile.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
   $headerDecoder=Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($headerStream)) ([Windows.Graphics.Imaging.BitmapDecoder])
   $headerBitmap=Await-WinRT ($headerDecoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
   $headerResult=Await-WinRT ($engine.RecognizeAsync($headerBitmap)) ([Windows.Media.Ocr.OcrResult])
   $headerLines=@($headerResult.Lines)
  }finally{
   if($headerBitmap){$headerBitmap.Dispose()};if($headerStream){$headerStream.Dispose()}
   if(Test-Path -LiteralPath $headerPath){Remove-Item -LiteralPath $headerPath}
  }
  $allLines=@($result.Lines)+$headerLines
  $highlightImage=[Drawing.Bitmap]::new($ImagePath)
  $blank=$true
  try{
   # Detect an unavailable black capture separately from a readable video with no text.
   for($sampleY=0;$sampleY -lt $highlightImage.Height;$sampleY+=16){
    for($sampleX=0;$sampleX -lt $highlightImage.Width;$sampleX+=16){
     $samplePixel=$highlightImage.GetPixel($sampleX,$sampleY)
     if($samplePixel.R -gt 12 -or $samplePixel.G -gt 12 -or $samplePixel.B -gt 12){$blank=$false;break}
    }
    if(-not $blank){break}
   }
   $lines=@($allLines | ForEach-Object {
    $words=@($_.Words | ForEach-Object {@{text=($_.Text -replace '[\x00-\x1F]',' ');x=$_.BoundingRect.X;y=$_.BoundingRect.Y;width=$_.BoundingRect.Width;height=$_.BoundingRect.Height}})
    $focused=$false
    if($words.Count -and $words[0].x -gt $bitmap.PixelWidth*.6){
     $sampleY=[Math]::Min($highlightImage.Height-1,[int]($words[0].y+$words[0].height/2))
     $focused=$true
     foreach($fraction in @(.86,.90,.94)){
      $pixel=$highlightImage.GetPixel([int]($highlightImage.Width*$fraction),$sampleY)
      if($pixel.R -lt 225 -or $pixel.G -lt 225 -or $pixel.B -lt 225){$focused=$false}
     }
    }
    @{text=($_.Text -replace '[\x00-\x1F]',' ');words=$words;focused=$focused}
   })
  }finally{$highlightImage.Dispose()}
  $json=@{width=$bitmap.PixelWidth;height=$bitmap.PixelHeight;lines=$lines;blank=$blank} | ConvertTo-Json -Depth 6 -Compress
  [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
 }finally{if($bitmap){$bitmap.Dispose()}}
}finally{$stream.Dispose()}
