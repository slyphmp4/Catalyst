<img src="resources/icon.png" width="96" height="96" alt="Catalyst logo">

# Catalyst

[![Release](https://img.shields.io/github/v/release/slyphmp4/Catalyst?style=flat&colorA=000000&colorB=000000)](https://github.com/slyphmp4/Catalyst/releases/latest)
[![License](https://img.shields.io/badge/license-GPL--3.0-000000?style=flat&colorA=000000&colorB=000000)](LICENSE)

Manage Minecraft servers and Velocity proxies in a native Rust desktop app built with GPUI.

This branch is the native preview of the slyphmp4 fork. It builds on [the original Rust port](https://github.com/leifiyoo/catalyst/pull/86) and includes desktop fixes from [#87](https://github.com/leifiyoo/catalyst/pull/87) and [#88](https://github.com/leifiyoo/catalyst/pull/88).

## How it works

1. Create a Vanilla, Paper, Purpur, Fabric or Cardboard server, add a Velocity proxy, or import a server ZIP. Catalyst can download the right Java runtime for each Minecraft version.
2. Start the server, run commands in the live console, and install plugins from Modrinth. Manage settings, the whitelist, and the ban list without leaving the app.
3. Schedule world backups or export a server as a ZIP. Use [CatalystAnalytics](catalyst-plugin/README.md) on Paper, Purpur or Cardboard to track TPS, memory, and player activity, or share your server through ngrok.

## Fork features

- Press **Ctrl+K** to find servers, run actions and switch pages. Arrow keys move the selection, Enter runs the command and Escape closes the palette.
- Choose **Fabric** for stable, latest or pinned Loader versions. Server settings can switch versions and restore the previous launcher. Custom startup scripts are preserved.
- Choose **Cardboard · Fabric + Plugins** to manage separate Mods and Plugins catalogs. Minecraft 26.2, 26.3 and 26.4 use [slyphmp4/Cardboard](https://github.com/slyphmp4/Cardboard/releases). Older versions through 26.1.x appear when a compatible stable official release and Fabric API are available. Stop the server before changing components. Component rollback leaves the world in place.
- Choose **Velocity · Proxy** for a loopback proxy. Snapshots are optional. Stop both servers before linking a Paper or Purpur backend in **Network**. Share the proxy address. Unlinking restores the previous forwarding settings.
- Modrinth checks server support and the selected loader, shows a preview of the files and dependencies, and protects managed components. Automatic version selection for updates keeps the current release channel or moves to a more stable one.
- The console keeps bounded history per process. Memory is sampled independently of command feedback. TPS estimates from Minecraft tick times are labelled separately from direct TPS reports.

## Try a Windows preview

Open **Native checks** on the pull request. After a successful run, download the **Catalyst-Windows-x64-test** artifact and extract it. The portable preview is unsigned. Start it in PowerShell with a fresh data folder.

```powershell
.\catalyst.exe --data-dir .\Catalyst-Test
```

To test an existing world in isolation, import an exported server ZIP. A copy of the registry alone still points to the original server folders. Keep a separate backup before opening a live profile.

## Install

For the latest published build, run `Catalyst-Setup-<version>.exe` from [GitHub Releases](https://github.com/slyphmp4/Catalyst/releases/latest). Automatic updates are enabled by default and install only while Catalyst is closed. To check now, open **Settings → About → Check for updates**.

Upgrading from Catalyst 1.x? Close the old app first. Catalyst reads its existing servers, backups, and settings in place from `%APPDATA%\Catalyst` and still supports server export ZIPs.

## Development

Install [Rust](https://rustup.rs/) and Visual Studio Build Tools with **Desktop development with C++**, the Windows SDK, and CMake. The repository pins Rust 1.100.1. The desktop build uses Cargo. The optional analytics plugin runs on the game server JVM.

```shell
cargo run --locked -- --data-dir scratch-catalyst-data
cargo fmt --all -- --check
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
```

The scratch folder keeps development separate from your live servers and settings.

### Build the installer

Install [Bach Installer 0.11.5](https://github.com/usebach/bach-installer/releases/tag/v0.11.5), then run:

```powershell
cargo build --locked --release
New-Item -ItemType Directory -Force dist/native | Out-Null
Copy-Item target/release/catalyst.exe, build/catalyst.bach-managed dist/native/
bach build --strict
```

The [Release workflow](.github/workflows/bach-release.yml) publishes the installer and `latest.json` together. Use `dry_run` to build both without publishing.

## Community

[Get help](SUPPORT.md) · [Contribute](CONTRIBUTING.md) · [Report a vulnerability](SECURITY.md)

## License

[GNU General Public License v3.0](LICENSE)
