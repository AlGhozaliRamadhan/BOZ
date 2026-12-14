import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

// BOZ loads its dashboard from the sidecar at http://127.0.0.1:21526, so Tauri
// treats the window as a remote origin. For remote origins the host checks the
// ACL on app commands too, not just plugin commands, and rejects anything the
// capability does not grant with "Command <name> not allowed by ACL". The
// update prompt rendered from host events while every button call was refused,
// which knocked out the only path users had to install a new build.

const CAPABILITY = 'src-tauri/capabilities/desktop-opener.json';
const TAURI_CONFIG = 'src-tauri/tauri.conf.json';

function readJson(path: string): Record<string, any> {
  return JSON.parse(readFileSync(resolve(path), 'utf8'));
}

interface AppPermission {
  identifier: string;
  commands: string[];
}

/** Parse `commands.allow` blocks out of the app permission files. */
function readAppPermissions(): AppPermission[] {
  const dir = resolve('src-tauri/permissions');
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((name) =>
    name.endsWith('.toml'),
  );
  const permissions: AppPermission[] = [];
  for (const file of files) {
    const text = readFileSync(join(dir, file), 'utf8');
    for (const block of text.split('[[permission]]').slice(1)) {
      const identifier = block.match(/identifier\s*=\s*"([^"]+)"/)?.[1];
      if (!identifier) continue;
      const list = block.match(/commands\.allow\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? '';
      permissions.push({
        identifier,
        commands: [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]),
      });
    }
  }
  return permissions;
}

/** Every command the web UI invokes, including `invoke<T>('name')`. */
function invokedCommands(): string[] {
  const root = resolve('src');
  const names = new Set<string>();
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!/\.(ts|tsx)$/.test(file)) continue;
    const text = readFileSync(join(root, file), 'utf8');
    for (const match of text.matchAll(/invoke(?:<[^>]*>)?\(\s*'([^']+)'/g)) {
      names.add(match[1]);
    }
  }
  return [...names].sort();
}

describe('desktop app command ACL', () => {
  it('grants every command the dashboard invokes on the remote origin', () => {
    const permissions = readAppPermissions();
    const capability = readJson(CAPABILITY);
    const granted = permissions
      .filter((permission) => capability.permissions.includes(permission.identifier))
      .flatMap((permission) => permission.commands);
    const invoked = invokedCommands();

    // A regex that silently stops matching would make the guarantee vacuous.
    expect(invoked).toContain('install_available_update');
    expect(invoked).toContain('snooze_update');

    const missing = invoked.filter((command) => !granted.includes(command));
    expect(missing, `not granted by ${CAPABILITY}`).toEqual([]);
  });

  it('keeps the capability that carries the grants bound to the main window', () => {
    const capability = readJson(CAPABILITY);
    const tauriConfig = readJson(TAURI_CONFIG);

    // Tauri only applies a capability bound in tauri.conf.json, so a grant in a
    // file the build never loads would read as fixed and behave as broken.
    expect(tauriConfig.app.security.capabilities).toContain(capability.identifier);
    expect(capability.windows).toContain('main');
    // The remote origin is the reason app commands need an explicit grant.
    expect(capability.remote.urls).toContain('http://127.0.0.1:21526/*');
  });
});
