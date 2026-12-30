import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
await build({absWorkingDir:root,entryPoints:['apps/server/src/host-entry.ts'],outfile:'apps/server/dist/host/server.cjs',bundle:true,platform:'node',target:'node24',format:'cjs',external:['electron'],sourcemap:false});
