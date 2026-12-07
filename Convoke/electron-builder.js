// electron-builder configuration (found automatically; package.json has no "build" key).
//
// The desktop avatar character sprites in public/pet/ are CC BY-NC-SA fan art. Packaged builds leave them
// out unless CONVOKE_AVATAR_ART=characters is set for a non-commercial build; without them every avatar
// uses the first-party built-in pictures from public/teammate-pfp.js. See src/pet.js and the README.
export const NONCOMMERCIAL_ART = ['public/pet/**'];

export function buildConfig(env = process.env) {
  const characters = env.CONVOKE_AVATAR_ART === 'characters';
  return {
    appId: 'com.convoke.workspace',
    productName: 'Convoke',
    directories: { output: 'dist' },
    files: [
      'desktop/**',
      'src/**',
      'public/**',
      ...(characters ? [] : NONCOMMERCIAL_ART.map(pattern => `!${pattern}`)),
      'plugins/**',
      'package.json',
    ],
    win: { icon: 'public/favicon.ico', target: 'nsis' },
    nsis: { oneClick: false, allowToChangeInstallationDirectory: true },
    mac: { target: ['dmg', 'zip'], category: 'public.app-category.productivity' },
    asarUnpack: ['src/**', 'public/*.js', 'plugins/**', 'node_modules/**'],
  };
}

export default () => buildConfig();
