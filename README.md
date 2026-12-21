![Catalyst banner](.github/assets/banner.png)

# Catalyst

[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows-111827.svg)](#installation)
[![Electron 33](https://img.shields.io/badge/Electron-33-47848F.svg?logo=electron&logoColor=white)](https://www.electronjs.org/)

Catalyst is a desktop manager for Minecraft servers. It helps you create, run, configure, back up, and monitor multiple servers from one Windows app.

## Highlights

- Manage Vanilla, Paper, Purpur, Fabric, Cardboard and Velocity servers
- Download and select the right Java runtime for each Minecraft version
- Use a built-in live console for server output and commands
- Search and install server mods and plugins from Modrinth
- Track TPS, memory, player activity, and events with CatalystAnalytics
- Schedule backups for worlds and server files
- Edit server settings, whitelist, and ban list from the UI
- Share a server through the built-in ngrok integration

## Cardboard — Fabric + Plugins

Select **Cardboard** when creating a server. Catalyst pairs a stable Fabric Loader and Fabric API with a [fork release](https://github.com/slyphmp4/Cardboard/releases) for Minecraft 26.2, 26.3 or 26.4. For 26.1.x and earlier it checks the [official Cardboard project](https://modrinth.com/mod/cardboard/versions). Games without a matching stable release are hidden.

Open **Content** to switch between **Mods** (`mods/`) and **Plugins** (`plugins/`). Stop the server to change installed files. Review the dependency plan and any conflicts before confirming. Paper, Spigot and Bukkit metadata cannot guarantee that every plugin feature works on Cardboard.

Use **Settings → Cardboard** to update the protected components for the current Minecraft version. Back up the server first. **Roll back** restores the previous component set locally. It leaves worlds, configuration and user content in place. Restore a full backup if you also need to undo changes made to the world by a running server.

## Installation

Download the latest Windows installer from [GitHub Releases](../../releases).

| Platform | Status | Format |
| --- | --- | --- |
| Windows | Supported | `.exe` installer |
| Linux | Planned | Not available yet |

## Development

### Requirements

- [Node.js](https://nodejs.org/) 20 or newer
- npm, included with Node.js
- Windows for packaged desktop builds

### Setup

```bash
npm install
npm run dev
```

The dev command starts the Electron app and the renderer dev server.

If `npm run dev` fails with `Error: spawn EPERM`, your terminal, antivirus, or sandbox may be blocking Node from starting the esbuild/Electron child process. Run the same command from a normal trusted terminal and allow Node/Electron when Windows or your antivirus asks.

### Build

```bash
npm run build:win
```

For an unpacked local build:

```bash
npm run build:unpack
```

### Checks

```bash
npm run typecheck
npm run test:unit
npm run coverage
```

## CatalystAnalytics

The desktop app ships with `resources/plugins/CatalystAnalytics.jar`. When analytics are enabled for a Paper, Purpur or Cardboard server, Catalyst copies the plugin into the server's `plugins/` directory and keeps it installed on future starts.

The plugin exposes a local REST API for dashboard data such as TPS, memory usage, joins, leaves, play time, chat counts, commands, kills, deaths, and approximate player location. Plugin details live in [catalyst-plugin/README.md](catalyst-plugin/README.md).

## Tech Stack

| Area | Tools |
| --- | --- |
| Desktop | Electron 33, electron-vite |
| UI | React 19, Tailwind CSS, shadcn/ui |
| Language | TypeScript |
| Charts and visuals | Recharts, Three.js |
| Testing | Vitest, Testing Library |

## License

Catalyst is licensed under the [GNU General Public License v3.0](LICENSE).
