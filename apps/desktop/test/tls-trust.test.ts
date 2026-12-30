import {test} from 'node:test';
import assert from 'node:assert/strict';
import {initializeSystemTrust} from '../src/tls-trust';
test('preserves existing public/extra defaults and adds deduplicated OS roots',()=>{
  const calls:string[]=[];let installed:string[]=[];
  initializeSystemTrust({getCACertificates(type){calls.push(type);return type==='default'?['public','extra','shared']:['system','shared'];},setDefaultCACertificates(value){installed=value;}});
  assert.deepEqual(calls,['default','system']);assert.deepEqual(installed,['public','extra','shared','system']);
});
test('unsupported TLS runtime fails closed without replacing trust',()=>assert.throws(()=>initializeSystemTrust({} as any),/supported ICPC Monitoring/));
test('unavailable OS root reader cannot silently replace existing trust',()=>{
  let replaced=false;
  assert.throws(()=>initializeSystemTrust({getCACertificates(type){if(type==='system')throw new Error('unavailable');return ['public'];},setDefaultCACertificates(){replaced=true;}}));assert.equal(replaced,false);
});
