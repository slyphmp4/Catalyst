# GitHub Actions workflows

**Native checks** runs formatting, tests and Clippy on Windows and Ubuntu. The Linux desktop check drives GPUI under X11 with temporary profiles, verifies saved Velocity settings and routing, and uploads the window captures as `native-ui`. Live checks exercise Java installation, Vanilla initialization, Fabric, Velocity, Modrinth and Cardboard provisioning. CI never accepts the Minecraft EULA.

The Windows preview job runs the optimized executable and checks the Bach installer and update metadata. Pull requests retain the tested portable executable for seven days as `Catalyst-Windows-x64-test`. This workflow does not publish releases.

**Release** builds the Windows executable, installer, and update feed. Run it from Actions, or use `gh workflow run bach-release.yml -f bump=patch`. Use `-f dry_run=true` to build the installer without publishing a release or pushing a version change.
