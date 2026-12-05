import {copyFile, mkdir, readFile} from 'node:fs/promises';

const metadata = JSON.parse(await readFile('.openai/hosting.json', 'utf8'));
if (typeof metadata.project_id !== 'string' || !metadata.project_id.trim() || metadata.static) {
  throw new Error('Configure the Sites project ID in a Worker hosting manifest before building.');
}

await Promise.all([
  mkdir('dist/.openai', {recursive: true}),
  mkdir('dist/server', {recursive: true}),
]);
await Promise.all([
  copyFile('.openai/hosting.json', 'dist/.openai/hosting.json'),
  copyFile(new URL('./worker.mjs', import.meta.url), 'dist/server/index.js'),
]);
