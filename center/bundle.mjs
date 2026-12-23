import { cpSync } from 'node:fs';

cpSync('../web/dist/assets', 'dist/assets', { recursive: true });
cpSync('../web/dist/index.html', 'dist/dashboard.html');
cpSync('../web/dist/nexusops.svg', 'dist/nexusops.svg');
