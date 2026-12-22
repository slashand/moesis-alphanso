import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const application = new URL('../', import.meta.url);
mkdirSync(fileURLToPath(new URL('media/', application)), { recursive: true });
copyFileSync(new URL('../../assets/brand/moesis/icon.png', application), new URL('media/moesis-icon.png', application));
// The Marketplace refuses an icon above 1024 pixels a side, so it gets one of 256 made from the original.
copyFileSync(new URL('../../assets/brand/moesis/marketplace-icon.png', application), new URL('media/marketplace-icon.png', application));
for (const name of ['icons.js', 'guide.js', 'guide.css', 'suite.js', 'suite.css', 'project-workspace.js', 'project-workspace.css', 'project-scene.js', 'project-work.js', 'project-work.css', 'project-composer.js', 'project-composer.css', 'project-turn.js', 'project-results.js', 'project-path.js', 'project-atlas.js', 'project-atlas.css', 'project-live.js', 'project-live.css', 'atlas-analysis.js', 'atlas-plots.js', 'atlas-space.js', 'sidebar.js', 'sidebar.css', 'engineering.js', 'engineering-shared.js', 'engineering-agents.js', 'engineering-providers.js', 'engineering-skills.js', 'engineering-wiki.js', 'project-builder.js', 'project-builder.css', 'project-map.js', 'project-map.css', 'engineering.css', 'read-text.ps1'])
  copyFileSync(new URL(`../../packages/ui/${name}`, application), new URL(`media/${name}`, application));
for (const product of ['moesis', 'alphanso']) {
  for (const [source, target] of [['logo.png', `${product}-logo.png`], ['favicon.ico', `${product}-favicon.ico`]]) {
    copyFileSync(new URL(`../../assets/brand/${product}/${source}`, application), new URL(`media/${target}`, application));
  }
}
// The project pictures use D3 (ISC, notice copied alongside).
mkdirSync(fileURLToPath(new URL('media/vendor/', application)), { recursive: true });
for (const name of ['d3.min.js', 'd3.LICENSE.txt'])
  copyFileSync(new URL(`../../packages/ui/vendor/${name}`, application), new URL(`media/vendor/${name}`, application));
// Three.js supplies the 3D scene. Carry its notice with the two modules.
const three = new URL('node_modules/three/', application);
for (const [source, target] of [['build/three.module.js', 'three.module.js'], ['build/three.core.js', 'three.core.js'], ['LICENSE', 'three.LICENSE.txt']])
  copyFileSync(new URL(source, three), new URL(`media/vendor/${target}`, application));
