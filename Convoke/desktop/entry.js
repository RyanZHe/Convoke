if (process.argv.includes('--convoke-runtime')) await import('./runtime.js');
else if (process.argv.includes('--smoke-runtime')) await import('./runtime-smoke.js');
else await import('./main.js');
