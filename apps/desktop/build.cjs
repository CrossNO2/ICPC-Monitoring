const fs = require('node:fs');
fs.mkdirSync('dist', {recursive:true});
fs.cpSync('dist/apps/desktop/src', 'dist', {recursive:true});
// The trusted renderer is intentionally static and has no Node.js access.
fs.cpSync('ui', 'dist/ui', {recursive:true});
