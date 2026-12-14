// Inspect Git's index, including staged edits, without printing matching values.
const { execFileSync } = require('node:child_process');
const git = (...args) => execFileSync('git', args, { maxBuffer: 16 * 1024 * 1024 });
process.chdir(require('node:path').resolve(__dirname, '..'));
const entries = git('ls-files', '--stage', '-z').toString().split('\0').filter(Boolean);
if (!entries.length) throw Error('Stage the public source files before running the privacy check.');
const checks = {
  'cloud credential or URL secret':
    /(?:\b(?:A(?:KI|SI)A[A-Z0-9]{16}|glpat-[\w-]{18,}|Bearer\s+[a-zA-Z0-9._-]{18,})|[?&](?:api[_-]?key|access_token|token|password|ticket)=[a-zA-Z0-9._-]{12,})/i,
  'hidden control character': /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/,
  'source map or embedded data':
    /sourceMappingURL\s*=\s*data:|data:[^,\r\n]{0,80};base64,[a-z0-9+/=]{128,}/i,
  'network address':
    /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])|\b(?:[a-f\d]{2}[:-]){5}[a-f\d]{2}\b|(?:[a-f\d]{2}_){5}[a-f\d]{2}|\[(?:[a-f\d]*:){2,}[a-f\d]*\]/i,
  'email address': /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i,
  'local user path': /(?:[a-z]:[\\/]+users[\\/]+|(?<![\w.])\/(?:home|Users)\/)[^/\s]+/i,
  'private key or credential':
    /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|(?<![a-z0-9])(?:sk-|AQ\.|AIza|gh[pousr]_|github_pat_|xox[baprs]-)[\w.-]{18,}|eyJ[\w-]{12,}\.[\w-]+\.[\w-]+|:\/\/[^/\s:'"]+:[^/\s'"]+@/i,
  'literal secret':
    /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|authorization)\s*['"]?\s*[:=]\s*['"][A-Za-z0-9_./+=-]{12,}['"]/i,
  'account or device identifier': /\b[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\b/i,
};
const paths =
  /^(?:\.env\.example|\.gitignore|\.gitattributes|README\.md|SECURITY\.md|package\.json|docs\/[\w-]+\.md|scripts\/[\w-]+\.cjs|tests\/[\w.-]+\.test\.cjs|(?:src|native)\/[\w.-]+\.(?:cjs|js|py|html|css|ps1|cs)|src\/(?:[\w-]+-requirements|XBOX-NOTICES)\.txt)$/;
// Only these visually reviewed demo captures may bypass text scanning.
// Check pixels and metadata before approving any replacement.
const previews = new Map([
  ['docs/dashboard.jpg', 'd9a6463ca9e954642e34962771ab9078e2b17fe89687b027314c181cca473282'],
  ['docs/controls.jpg', '40571d5e6ec1083e9575a3bb0597056edf4792b93e709e2a10f57ec9600a4303'],
]);
const hashes = entries.map((e) => e.split(' ')[1]);
const blobs = execFileSync('git', ['cat-file', '--batch'], {
  input: hashes.join('\n') + '\n',
  maxBuffer: 16 * 1024 * 1024,
});
let pos = 0,
  issues = 0;
for (const entry of entries) {
  const [meta, file] = entry.split('\t');
  const boundary = blobs.indexOf(10, pos),
    size = Number(blobs.toString('ascii', pos, boundary).split(' ')[2]);
  if (!Number.isInteger(size)) throw Error('Cannot inspect staged blob.');
  const content = blobs.toString('utf8', boundary + 1, boundary + 1 + size);
  pos = boundary + 2 + size;
  function report(reason) {
    issues++;
    console.error(file + ' — ' + reason);
  }
  if (previews.has(file)) {
    const bytes = blobs.subarray(boundary + 1, boundary + 1 + size);
    const digest = require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    if (!meta.startsWith('100644 ') || digest !== previews.get(file))
      report('Unreviewed dashboard capture');
    continue;
  }
  if (!paths.test(file) || !/^100(644|755) [a-f0-9]+ 0$/.test(meta) || /[\0\ufffd]/.test(content))
    report('Unexpected path, binary or encoding');
  if (
    file === '.env.example' &&
    content
      .split(/\r?\n/)
      .some(
        (line) =>
          line.trim() &&
          !line.startsWith('#') &&
          !/^STELLA_(?:ADB=adb|ALWAYS_ON=1|PI=0|REMOTE_BIND=localhost|(?:PERSIST_DIAGNOSTICS|AD_DIAGNOSTICS)=0|(?:TOP_TV|BOTTOM_TV|YOUTUBE_PROFILE|XBOX_CLIENT_ID|TOP_RECEIVER|BOTTOM_RECEIVER|SCHOOL_HOST)=)$/.test(
            line,
          ),
      )
  )
    report('Unexpected configuration value');
  for (const [label, re] of Object.entries(checks))
    if (re.test(content) || re.test(file)) report(label);
}
console.log(
  entries.length +
    ' staged files checked, ' +
    issues +
    ' findings. Review the diff manually before publishing.',
);
if (issues) process.exitCode = 1;
