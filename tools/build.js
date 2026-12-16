// Inlines every script and stylesheet referenced by src/index.html into a
// single self-contained file: letterworks.html (open it directly, no server).
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, '..', 'src');
let html = fs.readFileSync(path.join(src, 'index.html'), 'utf8');
html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, f) =>
  '<style>\n' + fs.readFileSync(path.join(src, f), 'utf8') + '</style>');
html = html.replace(/<script src="([^"]+)"><\/script>/g, (_, f) =>
  '<script>\n' + fs.readFileSync(path.join(src, f), 'utf8').replace(/<\/script/g, '<\\/script') + '\n</script>');
const out = path.join(__dirname, '..', 'letterworks.html');
fs.writeFileSync(out, html);
console.log('wrote', path.relative(process.cwd(), out), (html.length / 1024).toFixed(0) + ' kB');
