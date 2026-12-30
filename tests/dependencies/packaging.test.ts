import { it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

it('supports builder tar file APIs and upstream node-gyp 13 with patched tar',async()=>{
  const rootRequire=createRequire(import.meta.url);
  const builderRequire=createRequire(rootRequire.resolve('app-builder-lib/package.json'));
  const rebuildRequire=createRequire(rootRequire.resolve('@electron/rebuild'));
  const gypPath=rebuildRequire.resolve('node-gyp/package.json');
  const gypRequire=createRequire(gypPath);
  const builderTar=builderRequire('tar');
  expect(builderRequire('tar/package.json').version).toBe('8.2.3');
  expect(rebuildRequire('node-gyp/package.json').version).toBe('13.2.0');
  expect(gypRequire('tar/package.json').version).toBe('8.2.3');
  // @electron/rebuild loads node-gyp's API to run rebuild, not just its CLI binary.
  const loaded=await import(pathToFileURL(rebuildRequire.resolve('node-gyp')).href);
  const gyp=(loaded.default??loaded)();expect(typeof gyp.commands.install).toBe('function');expect(typeof gyp.commands.rebuild).toBe('function');
  const directory=await mkdtemp(join(tmpdir(),'icpc-packaging-'));
  try {
    const source=join(directory,'source'),output=join(directory,'output'),streamOutput=join(directory,'stream-output');
    await mkdir(join(source,'fixture','include','node'),{recursive:true});await mkdir(output);await mkdir(streamOutput);
    await writeFile(join(source,'fixture','include','node','node.h'),'/* local packaging compatibility fixture */\n');
    const archive=join(directory,'fixture.tar.gz');
    // Exact builder call forms: create(options, files), extract({file,cwd,strip}).
    await builderTar.create({file:archive,cwd:source,gzip:true,portable:true},['fixture']);
    await builderTar.extract({file:archive,cwd:output,strip:1});
    expect(await readFile(join(output,'include','node','node.h'),'utf8')).toContain('compatibility fixture');
    // Node-gyp 13's adopted input API replaces the incompatible v7 Node writable stream form.
    const {createReadStream}=await import('node:fs');let included=0;
    await gypRequire('tar').extract({input:createReadStream(archive),cwd:streamOutput,strip:1,filter:(path:string)=>{if(path.endsWith('.h')){included++;return true;}return false;}});
    expect(included).toBe(1);expect(await readFile(join(streamOutput,'include','node','node.h'),'utf8')).toContain('compatibility fixture');
  } finally {await rm(directory,{recursive:true,force:true});}
});
