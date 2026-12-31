// Embed the compiled Blood scene WASM as a TypeScript module so the portfolio
// does not depend on a runtime fetch and works from any base path / file://.
// Usage: node scripts/embed-scene.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const wasmPath = path.join(root, 'src/infrastructure/engineering-dimension/blood/scene.wasm');
const outPath = path.join(root, 'src/infrastructure/engineering-dimension/scene.ts');

const bytes = fs.readFileSync(wasmPath);
const base64 = bytes.toString('base64');
const content = `// Generated from blood/scene.wasm by scripts/embed-scene.mjs — do not edit.
// Source: src/infrastructure/engineering-dimension/blood/main.blood (Blood).
export const SCENE_WASM_BASE64 =
  "${base64}";
`;
fs.writeFileSync(outPath, content);
console.log(`Embedded ${bytes.length} bytes of Blood scene WASM -> ${path.relative(root, outPath)}`);
