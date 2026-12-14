$ErrorActionPreference='Stop'
$root=$null; $rootRsa=$null; $leaf=$null; $identity=$null
$leafRsa=[System.Security.Cryptography.RSACng]::new(2048)
try {
 $inputData=[Console]::In.ReadToEnd().Trim()
 if($inputData) {
  $flags=[System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::EphemeralKeySet -bor [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable
  $root=[System.Security.Cryptography.X509Certificates.X509Certificate2]::new([Convert]::FromBase64String($inputData),'',$flags)
 } else {
  $rootRsa=[System.Security.Cryptography.RSACng]::new(2048)
  $name='CN=Command Center Local CA '+[Guid]::NewGuid().ToString('N').Substring(0,8)
  $caRequest=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new($name,$rootRsa,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
  $caRequest.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($true,$true,0,$true))
  $caUsage=[System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyCertSign -bor [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::CrlSign
  $caRequest.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($caUsage,$true))
  $caRequest.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509SubjectKeyIdentifierExtension]::new($caRequest.PublicKey,$false))
  $caEku=[System.Security.Cryptography.OidCollection]::new()
  $null=$caEku.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
  $caRequest.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($caEku,$true))
  $root=$caRequest.CreateSelfSigned([DateTimeOffset]::Now.AddMinutes(-10),[DateTimeOffset]::Now.AddYears(5))
 }
 if(-not $root.HasPrivateKey -or $root.NotAfter -lt [DateTime]::Now.AddDays(91)){throw 'The local authority needs renewal.'}
 $request=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Command Center',$leafRsa,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
 $san=[System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
 $san.AddDnsName('localhost'); $san.AddDnsName([System.Net.Dns]::GetHostName()); $san.AddIpAddress([System.Net.IPAddress]::Loopback)
 foreach($adapter in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
  foreach($address in $adapter.GetIPProperties().UnicastAddresses) {
   $ip=$address.Address
   if($ip.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -and $ip.ToString() -match '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)') {$san.AddIpAddress($ip)}
  }
 }
 $request.CertificateExtensions.Add($san.Build())
 $request.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false,$false,0,$true))
 $keyUsage=[System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature -bor [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyEncipherment
 $request.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($keyUsage,$true))
 $usage=[System.Security.Cryptography.OidCollection]::new(); $null=$usage.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
 $request.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($usage,$true))
 $serial=[byte[]]::new(16); $random=[System.Security.Cryptography.RandomNumberGenerator]::Create()
 try {$random.GetBytes($serial)} finally {$random.Dispose()}
 $serial[0]=$serial[0] -band 0x7f; $serial[0]=$serial[0] -bor 1
 $leaf=$request.Create($root,[DateTimeOffset]::Now.AddMinutes(-5),[DateTimeOffset]::Now.AddDays(90),$serial)
 $identity=[System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::CopyWithPrivateKey($leaf,$leafRsa)
 # Captured by the Node process: private material is never written as plaintext or installed in a trust store.
 $result=@{rootPfx=[Convert]::ToBase64String($root.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx,''));leafPfx=[Convert]::ToBase64String($identity.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx,''));rootDer=[Convert]::ToBase64String($root.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert))}
 [Console]::Out.Write(($result|ConvertTo-Json -Compress))
} finally {
 if($identity){$identity.Dispose()}; if($leaf){$leaf.Dispose()}; if($root){$root.Dispose()}; if($rootRsa){$rootRsa.Dispose()}; $leafRsa.Dispose()
}
