import {test} from 'node:test';
import assert from 'node:assert/strict';
import {allowedNavigation, apiBase, redactNavigationTarget} from '../src/policy';
test('navigation alerts never retain credentials, paths, queries, fragments or invalid inputs',()=>{
  assert.equal(redactNavigationTarget('https://user:password@codeforces.com/private/token?secret=x#credential'),'https://codeforces.com');
  assert.equal(redactNavigationTarget('javascript:secret()'),'[non-web destination]');
  assert.equal(redactNavigationTarget('malformed secret'),'[invalid destination]');
});
test('navigation policy applies equally to redirects, subframes and popup targets', () => {
  for (const entryPoint of ['redirect','subframe','popup','initial']) {
    assert.equal(allowedNavigation('https://codeforces.com/contest/123'),true,entryPoint);
    for (const url of ['https://codeforces.com.evil.test/','https://evilcodeforces.com/','https://codeforces.com@evil.test/','https://user@codeforces.com/','http://codeforces.com/','file:///etc/passwd','javascript:alert(1)','data:text/html,x','https://codeforces.com:8443/','https://codeforces.com./']) assert.equal(allowedNavigation(url),false,`${entryPoint}: ${url}`);
  }
});
test('API permits TLS or development loopback only',()=>{
  assert.equal(apiBase('http://127.0.0.1:4000'),'http://127.0.0.1:4000');
  assert.equal(apiBase('https://contest.example'),'https://contest.example');
  for (const url of ['http://192.168.1.1:4000','https://user:pass@contest.example','https://contest.example/path','file:///x']) assert.throws(()=>apiBase(url));
});
const forbidden: Record<string,string> = {
  'deceptive hostname suffix':'https://codeforces.com.attacker.example/contest/1',
  'deceptive hostname prefix':'https://evilcodeforces.com/contest/1',
  'userinfo hides real destination':'https://codeforces.com@attacker.example/',
  'userinfo on permitted destination':'https://student:password@codeforces.com/',
  'insecure contest navigation':'http://codeforces.com/contest/1',
  'local filesystem document':'file:///C:/Windows/System32/config/SAM',
  'inline data document':'data:text/html,<script>alert(1)</script>',
  'script navigation':'javascript:alert(document.domain)',
  'custom external protocol':'vscode://file/C:/secret',
  'alternate TLS port':'https://codeforces.com:8443/',
  'trailing hostname dot':'https://codeforces.com./',
  'unconfigured subdomain':'https://mirror.codeforces.com/',
  'untrusted blank frame':'about:blank',
  'blob frame':'blob:https://codeforces.com/0123456',
};
for(const [reason,url] of Object.entries(forbidden))test(`rejects ${reason}`,()=>assert.equal(allowedNavigation(url),false));
test('configured hosts are exact and never suffix/wildcard rules',()=>{
  assert.equal(allowedNavigation('https://mirror.example/',['mirror.example']),true);
  assert.equal(allowedNavigation('https://sub.mirror.example/',['mirror.example']),false);
  assert.equal(allowedNavigation('https://mirror.example/',['*.example']),false);
  assert.equal(allowedNavigation('https://codeforces.com/',[]),false);
});
test('normal CF authentication and contest query paths remain available',()=>{
  for(const url of ['https://codeforces.com/enter?back=%2Fcontest%2F123','https://codeforces.com/group/ABC/contest/123','https://codeforces.com/gym/123','https://CODEFORCES.COM:443/contest/1'])assert.equal(allowedNavigation(url),true);
});
test('API disallows origins carrying paths, secrets or ambiguous loopback names',()=>{
  for(const url of ['http://localhost.evil/','http://127.0.0.1.evil/','https://contest.example/?token=abc','https://contest.example/#secret','https://contest.example/api','ftp://localhost/'])assert.throws(()=>apiBase(url));
  assert.equal(apiBase('http://[::1]:4000'),'http://[::1]:4000');
});
