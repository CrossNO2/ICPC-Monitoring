const fs = require('node:fs');
const esbuild = require('esbuild');
fs.mkdirSync('dist', {recursive:true});
for(const name of ['main','preload','manager-preload'])esbuild.buildSync({entryPoints:[`src/${name}.ts`],outfile:`dist/${name}.js`,bundle:true,platform:'node',target:'node24',format:'cjs',external:['electron','ws','bonjour-service','yazl'],logLevel:'warning'});
fs.cpSync('ui', 'dist/ui', {recursive:true});
