import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
export default defineConfig({base:'./',plugins:[react(),tailwindcss(),{name:'packaged-csp',apply:'build',transformIndexHtml(html){return html.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'">`);}}],server:{port:5173,proxy:{'/api':'http://localhost:4000','/ws':{target:'ws://localhost:4000',ws:true}}}});
