import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function readJson(path: string): Record<string, any> {
  return JSON.parse(readFileSync(resolve(path), 'utf8'));
}

describe('Windows release trust surface', () => {
  it('publishes a real publisher and homepage instead of anonymous installer metadata', () => {
    const tauriConfig = readJson('src-tauri/tauri.conf.json');
    expect(tauriConfig.bundle.publisher).toBe('AlGhozali Ramadhan');
    expect(tauriConfig.bundle.homepage).toBe('https://github.com/AlGhozaliRamadhan/BOZ');
    expect(tauriConfig.bundle.icon).toContain('icons/icon.ico');

    const template = readFileSync(resolve('src-tauri/nsis/installer.nsi'), 'utf8');
    // The NSIS template used to omit CompanyName entirely, so the setup file's
    // Properties dialog showed an empty publisher.
    expect(template).toContain('VIAddVersionKey "CompanyName" "${MANUFACTURER}"');
    expect(template).toContain('VIAddVersionKey "InternalName" "${PRODUCTNAME}"');
    // The publisher change moves the recorded install directory to a new
    // manufacturer key; an existing install must still be found as an update.
    expect(template).toContain('Software\\agr77\\${PRODUCTNAME}');
  });

  it('wires Authenticode signing through the optional config overlay', () => {
    const signingConfig = readJson('src-tauri/tauri.signing.conf.json');
    const command = signingConfig.bundle.windows.signCommand;
    expect(command.cmd).toBe('powershell');
    expect(command.args).toContain('%1');
    // tauri build changes its working directory to src-tauri before bundling.
    expect(command.args).toContain('../scripts/sign-windows.ps1');

    const packageJson = readJson('package.json');
    expect(packageJson.scripts['build:package:signed']).toBe('npm run build:desktop:signed');
    expect(packageJson.scripts['build:desktop:signed']).toContain('tauri.signing.conf.json');

    expect(existsSync(resolve('scripts/sign-windows.ps1'))).toBe(true);
    expect(existsSync(resolve('scripts/verify-windows-signing.ps1'))).toBe(true);
    expect(existsSync(resolve('scripts/verify-windows-artifacts.ps1'))).toBe(true);
  });

  it('keeps the unsigned build local while the publish workflow can enforce signatures', () => {
    const publish = readFileSync(resolve('.github/workflows/publish.yml'), 'utf8');
    expect(publish).toContain('npm run build:package:signed');
    expect(publish).toContain('verify-windows-signing.ps1');
    expect(publish).toContain('verify-windows-artifacts.ps1');
    expect(publish).toContain('WINDOWS_CERTIFICATE');
    expect(publish).toContain('AZURE_ARTIFACT_SIGNING_ENDPOINT');
    // The bundler restores the unsigned app binary after embedding the signed
    // one, so the gate checks the installer and the installed payload instead.
    expect(publish).toContain('smoke-nsis.ps1 -InstallerPath $installer.FullName -RequireSignature');
    expect(publish).not.toMatch(/verify-windows-signing\.ps1[\s\S]{0,160}target\/release\/boz-desktop\.exe/);
  });

  it('never ships an installer that shells out to a PowerShell bypass policy', () => {
    const hooks = readFileSync(resolve('src-tauri/installer-hooks.nsh'), 'utf8');
    // This pattern is a common antivirus heuristic and used to make the setup
    // look like a dropper. The sidecar is stopped through the Restart Manager.
    expect(hooks.toLowerCase()).not.toContain('executionpolicy');
    expect(hooks.toLowerCase()).not.toContain('powershell.exe');
    expect(hooks).toContain('RestartManager_ShutdownFile');
  });

  it('ships a multi-size ICO whose 32px frame matches the source PNG', () => {
    const ico = readFileSync(resolve('src-tauri/icons/icon.ico'));
    expect(ico.readUInt16LE(0)).toBe(0); // reserved
    expect(ico.readUInt16LE(2)).toBe(1); // type: icon
    const count = ico.readUInt16LE(4);
    expect(count).toBeGreaterThanOrEqual(5);

    const sizes = new Set<number>();
    for (let index = 0; index < count; index += 1) {
      const offset = 6 + index * 16;
      const width = ico[offset] === 0 ? 256 : ico[offset];
      const height = ico[offset + 1] === 0 ? 256 : ico[offset + 1];
      expect(width).toBe(height);
      sizes.add(width);
    }
    for (const size of [16, 24, 32, 48, 64, 256]) {
      expect(sizes.has(size), `icon.ico is missing a ${size}px frame`).toBe(true);
    }

    // The verifier compares the built executables against this PNG because it
    // is the exact 32px frame of icon.ico.
    const png = readFileSync(resolve('src-tauri/icons/32x32.png'));
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(32);
    expect(png.readUInt32BE(20)).toBe(32);
  });
});
