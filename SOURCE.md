# Source code and third-party licenses

TILTpi SD card images, whether downloaded from this repository's [Releases](https://github.com/baronbrew/TILTpi-v3/releases) or sold preloaded on a microSD card by Baron Brew Equipment, LLC, contain software from several sources, each under its own license:

| Component | License | Where its license text is |
|---|---|---|
| TILTpi (this repository) | MIT | [LICENSE](LICENSE) |
| Raspberry Pi OS (Debian-based operating system, including the Linux kernel) | Many licenses, including GPL-2.0, GPL-3.0, LGPL, BSD and MIT | On the card: `/usr/share/doc/<package>/copyright` |
| Raspberry Pi boot firmware | Raspberry Pi's redistributable binary license (no source code) | On the card: the firmware package's folder under `/usr/share/doc/` |
| Node.js | MIT, plus the licenses of its bundled libraries | On the card, with the Node.js installation |
| npm packages used by `server/` and `web/` | Each under its own license (mostly MIT) | `node_modules/<package>/LICENSE`, listed in each `package-lock.json` |

## Getting the source code

Each image version matches the git tag of the same name in this repository (for example, image `v3.1.0` is built from tag `v3.1.0`).

- **TILTpi:** this repository at the matching tag. The image build configuration is in [`image/`](image) and [`.github/workflows/build-images.yml`](.github/workflows/build-images.yml).
- **Image build tool:** [pi-gen](https://github.com/RPi-Distro/pi-gen), using the branch named in the build workflow.
- **Linux kernel:** [github.com/raspberrypi/linux](https://github.com/raspberrypi/linux).
- **Operating system packages:** Debian source packages from [deb.debian.org](https://deb.debian.org) and [snapshot.debian.org](https://snapshot.debian.org), and Raspberry Pi source packages from [archive.raspberrypi.com](https://archive.raspberrypi.com). On a running TILTpi you can also enable the `deb-src` lines in `/etc/apt/sources.list.d/` and run `apt-get source <package>`.
- **Node.js:** [github.com/nodejs/node](https://github.com/nodejs/node) at the version installed on the image (`node --version`).

## Written offer for GPL and LGPL source code

For at least three years after Baron Brew Equipment, LLC last distributes a given version of a TILTpi image or preloaded SD card, we will give anyone who asks a complete, machine-readable copy of the corresponding source code for all software in that version that is licensed under the GNU GPL or LGPL. We will provide it by download or on a physical medium, for a charge no more than our cost of physically performing the distribution.

To request it, open an issue at [github.com/baronbrew/TILTpi-v3/issues](https://github.com/baronbrew/TILTpi-v3/issues) and include the image version printed on your card or in the image file name.

## No warranty

The open-source software on TILTpi images is provided without warranty, as described in each component's license.
