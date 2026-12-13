# Windows code signing and SmartScreen

BOZ ships a per-user NSIS installer. Windows decides how scary that download
looks from two separate systems:

- **Authenticode** decides whether the file has a valid signature and who the
  publisher is. An unsigned file shows **Unknown publisher**.
- **SmartScreen / Defender reputation** decides whether a signed or unsigned
  file is trusted enough to run quietly. Reputation is built from downloads and
  telemetry, not from the signature alone.

The updater `.sig` files on the Release page are Tauri minisign signatures.
They protect in-app updates from tampering, but Windows does not treat them as
an Authenticode publisher signature.

## Why the installer looked suspicious

The v2.9.2-1 installer and the `boz-desktop.exe` inside it were both
`NotSigned`. The installer also had an empty `CompanyName`, and older releases
embedded a blank white icon. An unsigned, anonymous-looking, newly uploaded
`.exe` is exactly the shape SmartScreen warns about, even when Defender finds no
malware.

The release pipeline now:

- embeds the BOZ icon and real `CompanyName` / `Homepage` metadata;
- stops the bundled Node.js sidecar through the Windows Restart Manager instead
  of starting a hidden PowerShell with an execution-policy bypass (an antivirus
  heuristic);
- supports Authenticode signing for the application exe, the installer, the
  uninstaller, and the NSIS plugin DLLs;
- refuses to publish an unsigned artifact when signing is required.

What it cannot do without a certificate is make Windows show a publisher name.
That part needs one identity decision and one set of repository secrets.

## Options for a real certificate

| Option | Cost | Best for | Notes |
| --- | --- | --- | --- |
| [SignPath Foundation](https://signpath.org/) | Free for eligible open-source projects | BOZ today | BOZ is public and ISC-licensed, which fits the foundation's model. Apply with the repository; SignPath hosts the signing step and integrates with GitHub Actions. Approval is manual. |
| [Azure Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/) (formerly Trusted Signing) | From about $10/month | A long-lived, automated identity in an eligible country | Microsoft-managed certificates. Identity validation is done in the Azure portal and can take 1–30 business days. Check the country list before choosing this: Public Trust individual validation is limited to the US and Canada, and organization validation is limited to the countries Microsoft lists (Indonesia is not currently among them). |
| Commercial OV/EV certificate | Roughly $200–$600/year | A company that already has a legal entity and procurement | Since June 2023 the CA/Browser Forum requires code-signing private keys in an HSM or hardware token. Exportable PFX files are increasingly restricted. |
| Self-signed certificate | Free | Local testing only | Windows does not trust it. It changes nothing for users. |

An EV certificate is **not** an instant SmartScreen bypass anymore. A brand-new
certificate, OV or EV, still has to build publisher reputation. Signing is what
lets that reputation attach to a stable publisher identity instead of starting
over for every file hash.

Only distribution through a channel Windows already trusts (for example the
Microsoft Store) avoids the download-reputation problem entirely. That is a
much larger packaging change than signing the NSIS installer.

## Repository wiring

The normal local build stays unsigned:

```powershell
npm run build:package
```

The signed build layers `src-tauri/tauri.signing.conf.json` on top of
`src-tauri/tauri.conf.json` and lets Tauri call `scripts/sign-windows.ps1` for
every binary it produces. Tauri also checks existing PE files with `signtool`,
so the signed build needs `signtool.exe` from the Windows 10/11 SDK on the build
machine. GitHub's `windows-latest` and `windows-11-arm` runners include it.

```powershell
npm run build:package:signed
```

The script skips files under `src-tauri/resources/**` on purpose. Those are
third-party binaries (the pinned Node.js runtime, the Next.js server, and the
sharp/libvips libraries); re-signing them with the BOZ identity would
misrepresent them. Windows still runs the signed installer that contains them.

With no certificate configured, the script warns and exits successfully, so
local builds and pull requests do not fail. `REQUIRE_AUTHENTICODE_SIGNING=true`
(or `-RequireSignature`) turns a missing certificate into a hard failure.

### PFX certificate

A PFX is the simplest CI path when the certificate authority still issues one.
Store the certificate as base64 in GitHub Actions so no binary secret is
committed:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes('C:\path\boz-codesign.pfx')) |
  Set-Clipboard
```

Repository secrets:

| Secret | Required | Meaning |
| --- | --- | --- |
| `WINDOWS_CERTIFICATE` | Yes for PFX | Base64-encoded `.pfx`. |
| `WINDOWS_CERTIFICATE_PASSWORD` | Usually | PFX password. |
| `WINDOWS_TIMESTAMP_URL` | No | RFC 3161 timestamp server; defaults to `http://timestamp.digicert.com`. |

To sign locally without putting the PFX in a secret:

```powershell
$env:WINDOWS_CERTIFICATE_PATH = 'C:\path\boz-codesign.pfx'
$env:WINDOWS_CERTIFICATE_PASSWORD = '...'
$env:REQUIRE_AUTHENTICODE_SIGNING = 'true'
npm run build:package:signed
```

### Azure Artifact Signing

Create the Artifact Signing account, identity validation, and certificate
profile in Azure, then create an app registration that can use the profile. The
pipeline uses [`artifact-signing-cli`](https://github.com/Levminer/artifact-signing-cli)
and installs it on the runner when these secrets exist.

Repository secrets:

| Secret | Meaning |
| --- | --- |
| `AZURE_ARTIFACT_SIGNING_ENDPOINT` | Regional endpoint, for example `https://wus2.codesigning.azure.net`. |
| `AZURE_ARTIFACT_SIGNING_ACCOUNT` | Artifact Signing account name. |
| `AZURE_ARTIFACT_SIGNING_CERTIFICATE_PROFILE` | Certificate profile name. |
| `AZURE_TENANT_ID` | Microsoft Entra tenant. |
| `AZURE_CLIENT_ID` | App registration client ID. |
| `AZURE_CLIENT_SECRET` | App registration client secret. |

Repository variable:

| Variable | Value |
| --- | --- |
| `REQUIRE_AUTHENTICODE_SIGNING` | `true` once the secrets are in place. A publish run then fails instead of silently uploading unsigned installers. |

The publish workflow detects which backend is configured, builds with the signed
overlay, and verifies the result before staging. `npm audit` and the updater
signature checks are unaffected.

### SignPath Foundation

SignPath runs the signing step itself, so its GitHub integration does not need a
PFX in this repository. If you use it, point the release workflow at the
SignPath GitHub Action after the bundle step and keep the same verification
gate. SignPath's certificate is issued to the SignPath Foundation on behalf of
the project; the publisher name users see is the Foundation's validated
identity, not a personal certificate.

Application notes for the form: the repository is public and ISC-licensed,
releases are built by `.github/workflows/publish.yml`, and the artifacts to sign
are the NSIS `*-setup.exe` plus the `boz-desktop.exe` it contains. BOZ is a
desktop market-analysis app that bundles a pinned Node.js sidecar; it does not
install a service or request administrator rights.

## Verification

The publish workflow runs two independent gates:

- `scripts/verify-windows-artifacts.ps1` checks that the installer and the
  application exe embed the BOZ icon, that `CompanyName` is not empty, and that
  the version metadata matches `package.json`.
- `scripts/verify-windows-signing.ps1` checks that the Authenticode status is
  `Valid`, that the signature is timestamped, and (when configured) that the
  publisher matches. It fails the release when signing is enabled.
- `scripts/smoke-nsis.ps1 -RequireSignature` verifies the installed
  `boz-desktop.exe` and the uninstaller NSIS generated, then launches the app.
  Tauri restores the original unsigned binary in `target/release` after
  embedding the signed copy in the installer, so that pre-bundle copy is not a
  shipping artifact and is not used for the signature gate.

To inspect a downloaded release yourself:

```powershell
Get-AuthenticodeSignature .\boz-vX.Y.Z-windows-x64-setup.exe |
  Format-List Status, StatusMessage, SignerCertificate, TimeStamperCertificate

(Get-Item .\boz-vX.Y.Z-windows-x64-setup.exe).VersionInfo |
  Format-List ProductName, CompanyName, FileDescription, FileVersion
```

In Explorer, **Properties → Digital Signatures** shows the same result. Compare
the SHA-256 hash with `SHA256SUMS.txt` on the Release page:

```powershell
Get-FileHash .\boz-vX.Y.Z-windows-x64-setup.exe -Algorithm SHA256
```

## SmartScreen and antivirus submissions

Signing does not erase a new file's reputation. Things that still help:

- Publish every release from the same GitHub repository and the same publisher
  identity, so downloads accumulate against one publisher.
- Submit false positives to [Microsoft WDSI](https://www.microsoft.com/en-us/wdsi/filesubmission)
  and to the antivirus vendor that flagged the file. Include the SHA-256 hash,
  the installer URL, and a short explanation that BOZ is an open-source
  desktop app that bundles a Node.js sidecar.
- Keep the installer free of dropper-like behavior. The Restart Manager change
  exists for that reason: the old hook started a hidden PowerShell process with
  an execution-policy bypass during installation.
- Do not rename or repackage the installer between builds. A new hash starts its
  download reputation from zero.

There is no consumer-facing "whitelist my installer" form for SmartScreen.
Microsoft's public submission paths are for malware/false-positive reports and
for developer program participants; they are not a reputation shortcut.

## Operational rules

- Never commit a PFX, its password, or an Azure client secret. Use GitHub
  encrypted secrets and rotate them if they leak.
- Always timestamp. A timestamp keeps an existing signature valid after the
  certificate expires; `verify-windows-signing.ps1` treats a missing timestamp
  as a failure.
- Keep the private key on an HSM or hardware token when the certificate
  authority requires it. Do not export it to a runner you do not control.
- Sign the release artifacts, not the bundled Node.js runtime or other
  vendored binaries that already carry their own vendor signature. The signed
  copy of `boz-desktop.exe` is the one embedded in the installer.
- Keep `REQUIRE_AUTHENTICODE_SIGNING=true` after the first signed release. The
  release job should fail loudly rather than quietly publish an unsigned
  installer.
