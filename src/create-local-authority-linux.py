"""Generate/renew the same local CA bundle used by the Windows adapter."""
import base64, datetime, ipaddress, json, sys
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID

def generate(previous, addresses):
    now = datetime.datetime.now(datetime.timezone.utc)
    if previous:
        root_key, root, _ = pkcs12.load_key_and_certificates(base64.b64decode(previous), b"")
        if root_key is None or root is None:
            raise ValueError("Missing CA identity")
    else:
        root_key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Stella Local CA")])
        root = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(root_key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now-datetime.timedelta(minutes=5)).not_valid_after(now+datetime.timedelta(days=3650))
            .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
            .add_extension(x509.KeyUsage(False, False, False, False, False, True, True, False, False), critical=True).sign(root_key, hashes.SHA256()))
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    names = [x509.DNSName("localhost")] + [x509.IPAddress(ipaddress.ip_address(ip)) for ip in set(addresses)]
    leaf = (x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Stella")])).issuer_name(root.subject).public_key(key.public_key())
        .serial_number(x509.random_serial_number()).not_valid_before(now-datetime.timedelta(minutes=5)).not_valid_after(now+datetime.timedelta(days=90))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(x509.SubjectAlternativeName(names), critical=False).sign(root_key, hashes.SHA256()))
    encode = lambda data: base64.b64encode(data).decode()
    return dict(rootDer=encode(root.public_bytes(serialization.Encoding.DER)),rootPfx=encode(pkcs12.serialize_key_and_certificates(b"Stella CA",root_key,root,None,serialization.NoEncryption())),leafPfx=encode(pkcs12.serialize_key_and_certificates(b"Stella",key,leaf,[root],serialization.NoEncryption())))
if __name__ == "__main__":
    request = json.load(sys.stdin)
    print(json.dumps(generate(request.get("rootPfx", ""), request["ips"])))
