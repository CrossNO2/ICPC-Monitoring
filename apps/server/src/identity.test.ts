import { it, expect } from 'vitest';
import { mkdtemp, rm, access, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { provisionIdentity } from './identity';
const exec=promisify(execFile);
it.skipIf(process.platform!=='win32')('provisions with Git GNU whoami first on PATH and preserves owner-only ACLs',async()=>{
  const root=await mkdtemp(join(tmpdir(),'icpc-path-shadow-'));
  const originalPath=process.env.PATH;
  const gitBin=join(process.env.ProgramFiles||'C:\\Program Files','Git','usr','bin');
  const systemDirectory=join(process.env.SystemRoot||'C:\\Windows','System32');
  try {
    await access(join(gitBin,'whoami.exe'));
    process.env.PATH=`${gitBin};${originalPath??''}`;
    await expect(exec('whoami.exe',['/user','/fo','csv','/nh'],{windowsHide:true})).rejects.toThrow();
    const directory=join(root,'identity');
    const identity=await provisionIdentity(directory,'PATH regression test');
    expect(identity.publicDeployment.displayName).toBe('PATH regression test');
    expect(JSON.parse(await readFile(join(directory,'identity.json'),'utf8')).serverCertificate).toBe(identity.serverCertificate);
    const {stdout}=await exec(join(systemDirectory,'icacls.exe'),[directory],{windowsHide:true});
    expect(stdout).not.toContain('(I)');
    expect(stdout).toContain('(OI)(CI)(F)');
  }finally{process.env.PATH=originalPath;await rm(root,{recursive:true,force:true});}
},30000);
