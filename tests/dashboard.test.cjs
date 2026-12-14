const test = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os');
test('The server initializes from a blank state and serves the dashboard', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stella-smoke-'));
  try {
    const script = String.raw`
 const http=require('node:http'),assert=require('node:assert/strict');
 const child=require('node:child_process');
 child.spawn=child.execFile=global.fetch=()=>{throw Error('Unexpected external operation')};
 let server;
 http.Server.prototype.listen=function(port,host){assert.equal(host,'localhost');server=this;return this;};
 require('./src/server.cjs');
 assert.ok(server);
 const req={url:'/',method:'GET',headers:{host:'localhost:8765'}};
 const headers={};
 for(const origin of ['cross-site','same-site']){
   let rejected=false;
   server.emit('request',{url:'/api/stella/memory',method:'GET',headers:{...req.headers,'sec-fetch-site':origin}},{setHeader(){},writeHead(code){assert.equal(code,403);},end(){rejected=true}});
   assert.ok(rejected);
 }
 const res={setHeader(k,v){headers[k]=v},writeHead(status){assert.equal(status,200)},end(html){assert.match(String(html),/Command Center/i);assert.equal(headers['X-Frame-Options'],'DENY');assert.equal(headers['Cache-Control'],'no-store');process.exit(0)}};
 server.emit('request',req,res);
 setTimeout(()=>process.exit(1),1000);
 `;
    const endpoint = (n) => [192, 0, 2, n].join('.') + ':5555';
    require('node:child_process').execFileSync(process.execPath, ['-e', script], {
      cwd: path.resolve(__dirname, '..'),
      timeout: 6500,
      env: {
        HOME: dir,
        USERPROFILE: dir,
        SystemRoot: process.env.SystemRoot || '',
        STELLA_STATE_DIR: dir,
        STELLA_TOP_TV: endpoint(1),
        STELLA_BOTTOM_TV: endpoint(2),
        STELLA_ALWAYS_ON: '0',
      },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
